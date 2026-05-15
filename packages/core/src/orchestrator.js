import path from "node:path";
import { readFile } from "node:fs/promises";
import { AGENT_TYPES, TASK_STATUS } from "../../shared/src/schema.js";
import { loadConfig } from "./config.js";
import { loadRules, renderRulesForPrompt } from "./rules.js";
import { StateStore } from "./state.js";
import { collectProjectSnapshot } from "./project-snapshot.js";
import { createModelProvider } from "./model-provider.js";
import { executeModelActions, runCommand } from "./tools.js";
import { createTaskId, nowIso } from "./utils.js";
import { writeTaskReport } from "./report.js";
import {
  appendProjectTaskMemory,
  appendTaskLongTermMemory,
  appendTaskShortTermMemory,
  applyModelMemoryUpdates,
  initProjectMemory,
  initTaskMemory,
  readTaskMemory,
  writeTaskContextSummary
} from "./memory.js";

export async function runTask(root, goal, options = {}) {
  const config = await loadConfig(root);
  if (options.maxRounds) {
    config.execution.maxRounds = Number(options.maxRounds);
  }
  if (options.provider) {
    config.models.provider = options.provider;
  }

  const store = new StateStore(root);
  const rules = await loadRules(root);
  const provider = createModelProvider(config);
  const projectMemory = await initProjectMemory(root, config);
  options.memoryRoot = root;

  let task = {
    id: options.taskId || createTaskId(goal),
    title: goal.slice(0, 80),
    goal,
    status: TASK_STATUS.CREATED,
    maxRounds: Number(config.execution?.maxRounds || 3),
    currentRound: 0,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    provider: provider.name,
    projectId: projectMemory.id,
    project: {
      id: projectMemory.id,
      name: projectMemory.name,
      rootPath: projectMemory.rootPath,
      memoryDir: projectMemory.memoryDir,
      longTermMemoryPath: projectMemory.longTermMemoryPath
    },
    plan: [],
    acceptanceCriteria: [],
    agentRuns: [],
    actions: [],
    verificationResults: [],
    summaries: [],
    events: []
  };

  task = await store.upsertTask(task);
  task.memoryPaths = await initTaskMemory(root, task, projectMemory);
  task = await store.upsertTask(task);
  await emitTaskEvent({ task, store, options, type: "task.created", message: "Task created." });
  await emitTaskEvent({
    task,
    store,
    options,
    type: "memory.initialized",
    message: "Project and task memory initialized.",
    data: {
      projectId: task.projectId,
      projectMemoryPath: task.project.longTermMemoryPath,
      taskMemoryDir: task.memoryPaths.dir
    }
  });
  if (typeof options.onTaskCreated === "function") {
    options.onTaskCreated(task);
  }

  try {
    for (let round = 1; round <= task.maxRounds; round += 1) {
      task.currentRound = round;
      await emitTaskEvent({ task, store, options, type: "round.started", message: `Round ${round} started.`, data: { round } });

      task.status = TASK_STATUS.PLANNING;
      task = await store.upsertTask(task);
      await emitTaskEvent({ task, store, options, type: "status.changed", message: "Planning task.", data: { status: task.status } });
      const plannerOutput = await runAgent({
        task,
        agent: AGENT_TYPES.PLANNER,
        provider,
        config,
        rules,
        root,
        projectMemory,
        snapshot: null
      });
      task.agentRuns.push(plannerOutput.run);
      task.plan = plannerOutput.output.plan || task.plan;
      task.acceptanceCriteria = plannerOutput.output.acceptanceCriteria || task.acceptanceCriteria;
      task = await store.upsertTask(task);
      await emitTaskEvent({
        task,
        store,
        options,
        type: "agent.completed",
        message: "Planner completed.",
        data: { agent: AGENT_TYPES.PLANNER, summary: plannerOutput.output.summary }
      });

      task.status = TASK_STATUS.EXPLORING;
      task = await store.upsertTask(task);
      await emitTaskEvent({ task, store, options, type: "status.changed", message: "Exploring project.", data: { status: task.status } });
      const snapshot = await collectProjectSnapshot(root);
      const explorerOutput = await runAgent({
        task,
        agent: AGENT_TYPES.EXPLORER,
        provider,
        config,
        rules,
        root,
        projectMemory,
        snapshot
      });
      task.agentRuns.push(explorerOutput.run);
      task = await store.upsertTask(task);
      await emitTaskEvent({
        task,
        store,
        options,
        type: "agent.completed",
        message: "Explorer completed.",
        data: { agent: AGENT_TYPES.EXPLORER, summary: explorerOutput.output.summary }
      });

      task.status = round === 1 ? TASK_STATUS.IMPLEMENTING : TASK_STATUS.REPAIRING;
      task = await store.upsertTask(task);
      await emitTaskEvent({ task, store, options, type: "status.changed", message: "Applying implementation step.", data: { status: task.status } });
      const implementerOutput = await runAgent({
        task,
        agent: AGENT_TYPES.IMPLEMENTER,
        provider,
        config,
        rules,
        root,
        projectMemory,
        snapshot
      });
      const actions = injectTaskId(implementerOutput.output.actions || [], task.id);
      const actionResults = await executeModelActions(root, actions, config);
      task.agentRuns.push(implementerOutput.run);
      task.actions.push(...actionResults);
      task = await store.upsertTask(task);
      await emitTaskEvent({
        task,
        store,
        options,
        type: "agent.completed",
        message: "Implementer completed.",
        data: { agent: AGENT_TYPES.IMPLEMENTER, summary: implementerOutput.output.summary, actions: actionResults }
      });

      task.status = TASK_STATUS.REVIEWING;
      task = await store.upsertTask(task);
      await emitTaskEvent({ task, store, options, type: "status.changed", message: "Reviewing changes.", data: { status: task.status } });
      const reviewerOutput = await runAgent({
        task,
        agent: AGENT_TYPES.REVIEWER,
        provider,
        config,
        rules,
        root,
        projectMemory,
        snapshot
      });
      task.agentRuns.push(reviewerOutput.run);
      task = await store.upsertTask(task);
      await emitTaskEvent({
        task,
        store,
        options,
        type: "agent.completed",
        message: "Reviewer completed.",
        data: { agent: AGENT_TYPES.REVIEWER, summary: reviewerOutput.output.summary }
      });

      task.status = TASK_STATUS.VERIFYING;
      task = await store.upsertTask(task);
      await emitTaskEvent({ task, store, options, type: "status.changed", message: "Running verification.", data: { status: task.status } });
      const verificationResults = options.noVerify
        ? []
        : await runVerification(root, config, plannerOutput.output.verificationCommands);
      for (const result of verificationResults) {
        await emitTaskEvent({
          task,
          store,
          options,
          type: "verification.completed",
          message: `${result.exitCode === 0 && !result.timedOut ? "Passed" : "Failed"}: ${result.command}`,
          data: {
            command: result.command,
            exitCode: result.exitCode,
            timedOut: result.timedOut,
            durationMs: result.durationMs
          }
        });
      }
      task.verificationResults.push(...verificationResults);
      const testerOutput = await runAgent({
        task,
        agent: AGENT_TYPES.TESTER,
        provider,
        config,
        rules,
        root,
        projectMemory,
        snapshot,
        verificationResults
      });
      task.agentRuns.push(testerOutput.run);
      task = await store.upsertTask(task);
      await emitTaskEvent({
        task,
        store,
        options,
        type: "agent.completed",
        message: "Tester completed.",
        data: { agent: AGENT_TYPES.TESTER, summary: testerOutput.output.summary }
      });

      const passed = options.noVerify || verificationResults.every((result) => result.exitCode === 0 && !result.timedOut);
      const hasBlockingFindings = Boolean(reviewerOutput.output.findings?.some((finding) => finding.severity === "blocker"));

      if (passed && !hasBlockingFindings) {
        task.status = TASK_STATUS.COMPLETED;
        task = await store.upsertTask(task);
        await emitTaskEvent({ task, store, options, type: "task.completed", message: "Task completed.", data: { status: task.status } });
        break;
      }

      task.summaries.push({
        round,
        status: "needs_repair",
        verificationFailures: verificationResults
          .filter((result) => result.exitCode !== 0 || result.timedOut)
          .map((result) => ({
            command: result.command,
            exitCode: result.exitCode,
            timedOut: result.timedOut
          }))
      });

      if (round === task.maxRounds) {
        task.status = TASK_STATUS.FAILED;
        await emitTaskEvent({ task, store, options, type: "task.failed", message: "Task failed after max rounds.", data: { status: task.status } });
      } else {
        await emitTaskEvent({ task, store, options, type: "round.needs_repair", message: "Verification failed; next round will repair.", data: { round } });
      }
      task = await store.upsertTask(task);
    }
  } catch (error) {
    task.status = TASK_STATUS.FAILED;
    task.error = error.message;
    task = await store.upsertTask(task);
    await emitTaskEvent({
      task,
      store,
      options,
      type: "task.error",
      message: error.message,
      data: { status: task.status }
    });
  }

  task.reportPath = await writeTaskReport(root, task);
  task = await store.upsertTask(task);
  await emitTaskEvent({ task, store, options, type: "report.written", message: "Task report written.", data: { reportPath: task.reportPath } });
  await appendTaskLongTermMemory(root, task, [
    `- Final status: ${task.status}`,
    `- Report: ${task.reportPath || "not generated"}`,
    `- Agent runs: ${task.agentRuns.length}`,
    `- Verification commands: ${task.verificationResults.length}`
  ].join("\n"));
  await appendProjectTaskMemory(root, projectMemory, task);
  await writeTaskContextSummary(root, task);
  return task;
}

export async function listTasks(root) {
  const store = new StateStore(root);
  return store.listTasks();
}

export async function getTask(root, taskId) {
  const store = new StateStore(root);
  return store.getTask(taskId);
}

async function runAgent({ task, agent, provider, config, rules, root, projectMemory, snapshot, verificationResults }) {
  const startedAt = Date.now();
  const taskMemoryFiles = await readTaskMemory(root, task.memoryPaths);
  const projectMemoryContent = await readFile(projectMemory.absoluteLongTermPath, "utf8").catch(() => projectMemory.content);
  const output = await provider.generate({
    agent,
    goal: task.goal,
    rulesText: renderRulesForPrompt(rules),
    snapshot: snapshot || {},
    taskMemory: summarizeTask(task),
    memoryContext: {
      project: {
        id: projectMemory.id,
        name: projectMemory.name,
        rootPath: projectMemory.rootPath,
        longTermMemoryPath: projectMemory.longTermMemoryPath,
        content: projectMemoryContent
      },
      taskFiles: taskMemoryFiles
    },
    verificationResults
  });
  const memoryUpdatesApplied = await applyModelMemoryUpdates(root, task, projectMemory, output);

  return {
    output,
    run: {
      id: `${task.id}-${agent}-${task.agentRuns.length + 1}`,
      agent,
      status: "completed",
      startedAt: nowIso(),
      durationMs: Date.now() - startedAt,
      memoryUpdatesApplied,
      output
    }
  };
}

async function runVerification(root, config, plannerCommands = []) {
  const commands = uniqueCommands([
    ...(plannerCommands || []),
    ...(config.verification?.required || [])
  ]);

  const results = [];
  for (const command of commands) {
    results.push(await runCommand(command, {
      cwd: root,
      timeoutSeconds: config.execution?.commandTimeoutSeconds
    }));
  }
  return results;
}

function uniqueCommands(commands) {
  return [...new Set(commands.filter(Boolean).map(String))];
}

function injectTaskId(actions, taskId) {
  return actions.map((action) => {
    const next = { ...action };
    if (typeof next.path === "string") {
      next.path = next.path.replaceAll("${TASK_ID}", taskId);
    }
    if (typeof next.content === "string") {
      next.content = next.content.replaceAll("${TASK_ID}", taskId);
    }
    return next;
  });
}

function summarizeTask(task) {
  return {
    id: task.id,
    status: task.status,
    currentRound: task.currentRound,
    plan: task.plan,
    actions: task.actions.map((action) => ({
      type: action.type,
      status: action.status,
      path: action.path,
      command: action.command,
      reason: action.reason
    })),
    verificationResults: task.verificationResults.map((result) => ({
      command: result.command,
      exitCode: result.exitCode,
      timedOut: result.timedOut
    }))
  };
}

async function emitTaskEvent({ task, store, options, type, message, data = {} }) {
  const event = {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    taskId: task.id,
    type,
    message,
    data,
    createdAt: nowIso()
  };

  task.events = [...(task.events || []), event];
  await store.upsertTask(task);
  if (options.memoryRoot && task.memoryPaths) {
    await appendTaskShortTermMemory(options.memoryRoot, task, `- [${type}] ${message}`);
    await writeTaskContextSummary(options.memoryRoot, task);
  }

  if (typeof options.onEvent === "function") {
    options.onEvent(event, task);
  }
}

export function resolveReportPath(root, task) {
  if (!task?.reportPath) {
    return null;
  }
  return path.join(root, task.reportPath);
}
