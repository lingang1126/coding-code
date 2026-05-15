import path from "node:path";
import { writeFile } from "node:fs/promises";
import { ensureDir } from "./utils.js";

export async function writeTaskReport(root, task) {
  const reportDir = path.join(root, ".ai-dev", "artifacts", task.id);
  await ensureDir(reportDir);
  const reportPath = path.join(reportDir, "task-report.md");
  const relativeReportPath = path.relative(root, reportPath);

  const content = [
    `# Task Report: ${task.title}`,
    "",
    `- Task ID: ${task.id}`,
    `- Project ID: ${task.projectId || "unknown"}`,
    `- Status: ${task.status}`,
    `- Rounds: ${task.currentRound}/${task.maxRounds}`,
    `- Created: ${task.createdAt}`,
    `- Updated: ${task.updatedAt}`,
    `- Project Memory: ${task.project?.longTermMemoryPath || "not initialized"}`,
    `- Task Memory: ${task.memoryPaths?.dir || "not initialized"}`,
    "",
    "## Goal",
    "",
    task.goal,
    "",
    "## Plan",
    "",
    ...(task.plan || []).map((item) => `- ${formatPlanItem(item)}`),
    "",
    "## Agent Runs",
    "",
    ...task.agentRuns.map((run) => [
      `### ${run.agent}`,
      "",
      run.output?.summary || "No summary.",
      ""
    ].join("\n")),
    "## Actions",
    "",
    ...formatActions(task.actions),
    "",
    "## Verification",
    "",
    ...formatVerification(task.verificationResults),
    "",
    "## Residual Risk",
    "",
    ...formatResidualRisk(task)
  ].join("\n");

  await writeFile(reportPath, content, "utf8");
  return relativeReportPath;
}

function formatPlanItem(item) {
  if (typeof item === "string") {
    return item;
  }
  if (item && typeof item === "object") {
    const prefix = item.step ? `${item.step}. ` : "";
    const owner = item.agent ? `[${item.agent}] ` : "";
    return `${prefix}${owner}${item.description || item.title || JSON.stringify(item)}`;
  }
  return String(item);
}

function formatActions(actions = []) {
  if (!actions.length) {
    return ["No model actions were applied."];
  }
  return actions.map((action) => {
    const target = action.path || action.command || action.type;
    return `- ${action.status}: ${action.type} ${target}${action.reason ? ` (${action.reason})` : ""}`;
  });
}

function formatVerification(results = []) {
  if (!results.length) {
    return ["No verification commands configured."];
  }
  return results.map((result) => {
    const status = result.exitCode === 0 && !result.timedOut ? "pass" : "fail";
    return `- ${status}: \`${result.command}\` (${result.durationMs}ms)`;
  });
}

function formatResidualRisk(task) {
  const reviewer = task.agentRuns.find((run) => run.agent === "reviewer");
  const risks = reviewer?.output?.residualRisk || [];
  if (!risks.length) {
    return ["No residual risk recorded."];
  }
  return risks.map((risk) => `- ${risk}`);
}
