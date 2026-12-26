export function extractKeepBlock(existingMd) {
  if (!existingMd) return "";
  const match = existingMd.match(/<!-- handoff:keep -->([\s\S]*?)<!-- \/handoff:keep -->/);
  return match ? match[1].trim() : "";
}

export function buildHandoffMarkdown({ owner, repo, branch, activeTask, greenSummary, runInfo, logTail, existingMd }) {
  const kept = extractKeepBlock(existingMd);
  const keepSection = kept
    ? `<!-- handoff:keep -->\n${kept}\n<!-- /handoff:keep -->`
    : "<!-- handoff:keep -->\n- Invariants: preserve existing contracts and tests\n<!-- /handoff:keep -->";

  const runLine = runInfo
    ? `run #${runInfo.id} (${runInfo.conclusion || runInfo.status}) — ${runInfo.html_url || ""}`
    : "no failed run data";

  return [
    `# HANDOFF — ${owner}/${repo}`,
    "",
    `- **Branch:** ${branch || "main"}`,
    `- **Green:** ${greenSummary || "see CI history"}`,
    `- **Active task:** ${activeTask || "triage latest CI failure"}`,
    `- **CI run:** ${runLine}`,
    "",
    keepSection,
    "",
    "## Failure log tail",
    "```text",
    (logTail || "(empty)").slice(-4000),
    "```",
    ""
  ].join("\n");
}

export async function fetchLatestFailedRun(octokit, owner, repo, branch = "main") {
  const runs = await octokit.rest.actions.listWorkflowRunsForRepo({
    owner,
    repo,
    branch,
    status: "failure",
    per_page: 1
  });
  const run = runs.data.workflow_runs?.[0];
  if (!run) return null;

  let logTail = "";
  try {
    const jobs = await octokit.rest.actions.listJobsForWorkflowRun({
      owner,
      repo,
      run_id: run.id,
      per_page: 50
    });
    const failedSteps = [];
    for (const job of jobs.data.jobs || []) {
      if (job.conclusion === "failure") {
        const steps = (job.steps || []).filter((s) => s.conclusion === "failure").map((s) => s.name);
        failedSteps.push(`job=${job.name} steps=[${steps.join(", ")}]`);
      }
    }
    logTail = failedSteps.join("\n");
  } catch (err) {
    logTail = `jobs lookup failed: ${err.message}`;
  }

  return {
    id: run.id,
    status: run.status,
    conclusion: run.conclusion,
    html_url: run.html_url,
    logTail
  };
}
