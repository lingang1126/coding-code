import path from "node:path";
import { appendFile, realpath, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { ensureDir, nowIso, readTextIfExists, stableHash, truncate, writeJson } from "./utils.js";

export async function initProjectMemory(root, config) {
  const canonicalRoot = await realpath(root);
  const projectId = stableHash(canonicalRoot, 16);
  const projectDir = path.join(root, ".ai-dev", "memory", "projects", projectId);
  const projectName = config.project?.name || path.basename(root);
  const profilePath = path.join(projectDir, "profile.json");
  const longTermPath = path.join(projectDir, "long-term-memory.md");

  await ensureDir(projectDir);

  const profile = {
    id: projectId,
    name: projectName,
    type: config.project?.type || "generic",
    rootPath: canonicalRoot,
    createdOrSeenAt: nowIso(),
    memoryDir: path.relative(root, projectDir),
    longTermMemoryPath: path.relative(root, longTermPath)
  };

  if (!existsSync(profilePath)) {
    await writeJson(profilePath, profile);
  }

  if (!existsSync(longTermPath)) {
    await writeFile(longTermPath, [
      `# Project Long-Term Memory: ${projectName}`,
      "",
      `- Project ID: ${projectId}`,
      `- Root Path: ${canonicalRoot}`,
      `- Created: ${profile.createdOrSeenAt}`,
      "",
      "## Stable Facts",
      "",
      "- No stable project facts recorded yet.",
      "",
      "## Task History",
      ""
    ].join("\n"), "utf8");
  }

  const content = await readTextIfExists(longTermPath, "");
  return {
    ...profile,
    content,
    absoluteDir: projectDir,
    absoluteLongTermPath: longTermPath
  };
}

export async function initTaskMemory(root, task, projectMemory) {
  const taskDir = path.join(root, ".ai-dev", "artifacts", task.id);
  const memoryDir = path.join(taskDir, "memory");
  const shortTermPath = path.join(memoryDir, "short-term-memory.md");
  const longTermPath = path.join(memoryDir, "long-term-memory.md");
  const contextSummaryPath = path.join(memoryDir, "context-summary.md");
  const projectSnapshotPath = path.join(memoryDir, "project-memory-snapshot.md");

  await ensureDir(memoryDir);

  if (!existsSync(shortTermPath)) {
    await writeFile(shortTermPath, [
      `# Task Short-Term Memory: ${task.title}`,
      "",
      `- Task ID: ${task.id}`,
      `- Goal: ${task.goal}`,
      `- Project ID: ${task.projectId}`,
      `- Created: ${task.createdAt}`,
      "",
      "## Current Working Context",
      "",
      "- Task created.",
      ""
    ].join("\n"), "utf8");
  }

  if (!existsSync(longTermPath)) {
    await writeFile(longTermPath, [
      `# Task Long-Term Memory: ${task.title}`,
      "",
      `- Task ID: ${task.id}`,
      `- Goal: ${task.goal}`,
      `- Project ID: ${task.projectId}`,
      "",
      "## Decisions",
      "",
      "- No task decisions recorded yet.",
      "",
      "## Stable Findings",
      "",
      "- No stable task findings recorded yet.",
      ""
    ].join("\n"), "utf8");
  }

  if (!existsSync(contextSummaryPath)) {
    await writeFile(contextSummaryPath, renderTaskContextSummary(task), "utf8");
  }

  if (!existsSync(projectSnapshotPath)) {
    await writeFile(projectSnapshotPath, [
      `# Project Memory Snapshot for ${task.id}`,
      "",
      projectMemory.content || "No project memory content.",
      ""
    ].join("\n"), "utf8");
  }

  return {
    dir: path.relative(root, memoryDir),
    shortTermPath: path.relative(root, shortTermPath),
    longTermPath: path.relative(root, longTermPath),
    contextSummaryPath: path.relative(root, contextSummaryPath),
    projectSnapshotPath: path.relative(root, projectSnapshotPath)
  };
}

export async function readTaskMemory(root, memoryPaths) {
  if (!memoryPaths) {
    return {};
  }

  return {
    shortTerm: await readTextIfExists(path.join(root, memoryPaths.shortTermPath), ""),
    longTerm: await readTextIfExists(path.join(root, memoryPaths.longTermPath), ""),
    contextSummary: await readTextIfExists(path.join(root, memoryPaths.contextSummaryPath), ""),
    projectSnapshot: await readTextIfExists(path.join(root, memoryPaths.projectSnapshotPath), "")
  };
}

export async function appendTaskShortTermMemory(root, task, entry) {
  if (!task.memoryPaths?.shortTermPath) {
    return;
  }
  await appendFile(path.join(root, task.memoryPaths.shortTermPath), [
    `\n## ${nowIso()}`,
    "",
    entry,
    ""
  ].join("\n"), "utf8");
}

export async function appendTaskLongTermMemory(root, task, entry) {
  if (!task.memoryPaths?.longTermPath) {
    return;
  }
  await appendFile(path.join(root, task.memoryPaths.longTermPath), [
    `\n## ${nowIso()}`,
    "",
    entry,
    ""
  ].join("\n"), "utf8");
}

export async function writeTaskContextSummary(root, task) {
  if (!task.memoryPaths?.contextSummaryPath) {
    return;
  }
  await writeFile(path.join(root, task.memoryPaths.contextSummaryPath), renderTaskContextSummary(task), "utf8");
}

export async function appendProjectTaskMemory(root, projectMemory, task) {
  if (!projectMemory?.absoluteLongTermPath) {
    return;
  }

  const verification = task.verificationResults?.length
    ? task.verificationResults.map((result) => {
        const status = result.exitCode === 0 && !result.timedOut ? "pass" : "fail";
        return `  - ${status}: ${result.command}`;
      }).join("\n")
    : "  - No verification configured.";

  const actions = task.actions?.length
    ? task.actions.map((action) => `  - ${action.status}: ${action.type} ${action.path || action.command || ""}`.trim()).join("\n")
    : "  - No actions recorded.";

  await appendFile(projectMemory.absoluteLongTermPath, [
    `\n### ${nowIso()} - ${task.id}`,
    "",
    `- Goal: ${task.goal}`,
    `- Status: ${task.status}`,
    `- Report: ${task.reportPath || "not generated"}`,
    "- Actions:",
    actions,
    "- Verification:",
    verification,
    ""
  ].join("\n"), "utf8");
}

export async function applyModelMemoryUpdates(root, task, projectMemory, output) {
  const updates = output?.memoryUpdates;
  if (!updates) {
    return [];
  }

  const applied = [];
  if (updates.taskShortTerm) {
    await appendTaskShortTermMemory(root, task, truncate(updates.taskShortTerm, 6000));
    applied.push("taskShortTerm");
  }
  if (updates.taskLongTerm) {
    await appendTaskLongTermMemory(root, task, truncate(updates.taskLongTerm, 6000));
    applied.push("taskLongTerm");
  }
  if (updates.contextSummary && task.memoryPaths?.contextSummaryPath) {
    await writeFile(path.join(root, task.memoryPaths.contextSummaryPath), truncate(updates.contextSummary, 12000), "utf8");
    applied.push("contextSummary");
  }
  if (updates.projectLongTerm && projectMemory?.absoluteLongTermPath) {
    await appendFile(projectMemory.absoluteLongTermPath, [
      `\n## AI Memory Update - ${nowIso()}`,
      "",
      truncate(updates.projectLongTerm, 6000),
      ""
    ].join("\n"), "utf8");
    applied.push("projectLongTerm");
  }
  return applied;
}

export function renderTaskContextSummary(task) {
  const lines = [
    `# Context Summary: ${task.title}`,
    "",
    `- Task ID: ${task.id}`,
    `- Project ID: ${task.projectId || "unknown"}`,
    `- Goal: ${task.goal}`,
    `- Status: ${task.status}`,
    `- Round: ${task.currentRound}/${task.maxRounds}`,
    `- Updated: ${task.updatedAt || nowIso()}`,
    "",
    "## Plan",
    "",
    ...(task.plan?.length ? task.plan.map((item) => `- ${item}`) : ["- No plan yet."]),
    "",
    "## Actions",
    "",
    ...(task.actions?.length
      ? task.actions.map((action) => `- ${action.status}: ${action.type} ${action.path || action.command || ""}`.trim())
      : ["- No actions yet."]),
    "",
    "## Verification",
    "",
    ...(task.verificationResults?.length
      ? task.verificationResults.map((result) => {
          const status = result.exitCode === 0 && !result.timedOut ? "pass" : "fail";
          return `- ${status}: ${result.command}`;
        })
      : ["- No verification results yet."]),
    "",
    "## Open Issues",
    "",
    ...(task.summaries?.length
      ? task.summaries.map((summary) => `- Round ${summary.round}: ${summary.status}`)
      : ["- No open issues recorded."]),
    ""
  ];

  if (task.error) {
    lines.push("## Error", "", `- ${task.error}`, "");
  }

  return lines.join("\n");
}
