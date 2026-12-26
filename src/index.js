import { Octokit } from "@octokit/rest";
import { buildHandoffMarkdown, fetchLatestFailedRun } from "./handoff.js";

const HTML_UI = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>GitHub Scaffold Agent</title>
<style>
  body { font-family: -apple-system, monospace; background: #0d1117; color: #c9d1d9; padding: 16px; margin: 0; }
  h2 { color: #58a6ff; margin-bottom: 8px; }
  input, textarea, button { width: 100%; box-sizing: border-box; background: #161b22; color: #c9d1d9; border: 1px solid #30363d; border-radius: 6px; padding: 10px; margin-bottom: 12px; font-family: inherit; font-size: 14px; }
  button { background: #238636; color: #fff; font-weight: bold; cursor: pointer; border: none; padding: 14px; }
  button:active { background: #2ea043; }
  #log { background: #010409; padding: 12px; border-radius: 6px; white-space: pre-wrap; font-size: 12px; border: 1px solid #30363d; min-height: 80px; }
</style>
</head>
<body>
  <h2>⚡ Scaffold Agent</h2>
  <label>Repository:</label>
  <input id="repo" value="p4-teensy-audio" placeholder="repo-name" />
  <label>Commit Message:</label>
  <input id="msg" value="feat: batch module port" placeholder="commit message" />
  <label>Files Payload (JSON array):</label>
  <textarea id="payload" rows="12" placeholder='[{"path": "include/test.h", "content": "..."}]'></textarea>
  <button id="btn" onclick="sendCommit()">🚀 Push Atomic Bundle</button>
  <h3>Log:</h3>
  <div id="log">Ready.</div>

<script>
async function sendCommit() {
  const log = document.getElementById("log");
  const repo = document.getElementById("repo").value.trim();
  const message = document.getElementById("msg").value.trim();
  const payloadStr = document.getElementById("payload").value.trim();
  log.textContent = "Processing bundle...";
  try {
    const files = JSON.parse(payloadStr);
    const res = await fetch("/api/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo, message, files })
    });
    const data = await res.json();
    log.textContent = JSON.stringify(data, null, 2);
  } catch (err) {
    log.textContent = "Error: " + err.message;
  }
}
</script>
</body>
</html>`;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

async function commitFiles(octokit, owner, repo, branch, message, files) {
  const targetBranch = branch || "main";
  const refData = await octokit.rest.git.getRef({ owner, repo, ref: `heads/${targetBranch}` });
  const latestCommitSha = refData.data.object.sha;

  const commitData = await octokit.rest.git.getCommit({ owner, repo, commit_sha: latestCommitSha });
  const baseTreeSha = commitData.data.tree.sha;

  const treeItems = [];
  for (const file of files) {
    const blobData = await octokit.rest.git.createBlob({
      owner,
      repo,
      content: file.content,
      encoding: "utf-8"
    });
    treeItems.push({
      path: file.path,
      mode: "100644",
      type: "blob",
      sha: blobData.data.sha
    });
  }

  const newTree = await octokit.rest.git.createTree({
    owner,
    repo,
    base_tree: baseTreeSha,
    tree: treeItems
  });

  const newCommit = await octokit.rest.git.createCommit({
    owner,
    repo,
    message: message || "chore: batch update via scaffold agent",
    tree: newTree.data.sha,
    parents: [latestCommitSha]
  });

  await octokit.rest.git.updateRef({
    owner,
    repo,
    ref: `heads/${targetBranch}`,
    sha: newCommit.data.sha
  });

  return {
    commit: newCommit.data.sha,
    files_pushed: files.length,
    url: `https://github.com/${owner}/${repo}/commit/${newCommit.data.sha}`
  };
}

async function readExistingFile(octokit, owner, repo, path, ref) {
  try {
    const res = await octokit.rest.repos.getContent({ owner, repo, path, ref });
    if (!res.data || Array.isArray(res.data) || res.data.type !== "file" || !res.data.content) {
      return "";
    }
    const binary = atob(res.data.content.replace(/\n/g, ""));
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch (err) {
    if (err?.status === 404) return "";
    throw err;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response(HTML_UI, { headers: { "Content-Type": "text/html;charset=utf-8" } });
    }

    if (request.method === "POST" && url.pathname === "/api/commit") {
      try {
        const { repo, message, files, branch } = await request.json();
        if (!repo || !files || !Array.isArray(files) || files.length === 0) {
          return jsonResponse({ error: "Invalid payload: repo and files array required" }, 400);
        }

        const octokit = new Octokit({ auth: env.GITHUB_TOKEN });
        const owner = env.GITHUB_OWNER || "kniajevich";
        const result = await commitFiles(octokit, owner, repo, branch, message, files);

        return jsonResponse({ success: true, ...result });
      } catch (err) {
        return jsonResponse({ error: err.message }, 500);
      }
    }

    if (request.method === "POST" && url.pathname === "/api/handoff") {
      try {
        const body = await request.json();
        const {
          repo,
          branch = "main",
          path = "HANDOFF.md",
          activeTask = "",
          greenSummary = "",
          logTail = "",
          commit = false,
          message
        } = body || {};

        if (!repo) {
          return jsonResponse({ error: "Invalid payload: repo is required" }, 400);
        }

        const octokit = new Octokit({ auth: env.GITHUB_TOKEN });
        const owner = env.GITHUB_OWNER || "kniajevich";

        const existingMd = await readExistingFile(octokit, owner, repo, path, branch);
        const runInfo = logTail
          ? null
          : await fetchLatestFailedRun(octokit, owner, repo, branch);

        const markdown = buildHandoffMarkdown({
          owner,
          repo,
          branch,
          activeTask,
          greenSummary,
          runInfo,
          logTail: logTail || runInfo?.logTail || "",
          existingMd
        });

        const files = [{ path, content: markdown }];

        if (!commit) {
          return jsonResponse({
            success: true,
            dry_run: true,
            commit: false,
            path,
            failed_run: runInfo,
            markdown,
            suggested_files: files
          });
        }

        const commitResult = await commitFiles(
          octokit,
          owner,
          repo,
          branch,
          message || `chore: update ${path} via scaffold agent`,
          files
        );

        return jsonResponse({
          success: true,
          dry_run: false,
          commit: true,
          path,
          failed_run: runInfo,
          ...commitResult
        });
      } catch (err) {
        return jsonResponse({ error: err.message }, 500);
      }
    }

    return new Response("Not Found", { status: 404 });
  }
};
