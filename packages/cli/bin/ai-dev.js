#!/usr/bin/env node
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { stdin as input, stdout as output } from "node:process";
import { getTask, listTasks, resolveReportPath, runTask } from "../../core/src/orchestrator.js";
import { startWebServer } from "../../core/src/server.js";
import { handleSemanticInput } from "../../core/src/assistant.js";
import { loadConfig, loadLocalConfig, maskConfigSecrets, saveLocalConfig } from "../../core/src/config.js";
import { resolveModelRuntime } from "../../core/src/model-provider.js";

const root = process.cwd();

async function main() {
  const [command, ...args] = process.argv.slice(2);

  try {
    if (!command || command === "help" || command === "--help" || command === "-h") {
      printHelp();
      return;
    }

    if (command === "init") {
      await initProject(root);
      console.log("Initialized .ai-dev prototype config.");
      return;
    }

    if (command === "run") {
      const { positional, flags } = parseArgs(args);
      const goal = positional.join(" ").trim();
      if (!goal) {
        throw new Error('Usage: npm run ai -- run "your development goal"');
      }
      const task = await runTask(root, goal, {
        maxRounds: flags["max-rounds"],
        provider: flags.provider,
        noVerify: Boolean(flags["no-verify"])
      });
      printTaskSummary(task);
      return;
    }

    if (command === "workbench" || command === "dev" || command === "serve") {
      const { flags } = parseArgs(args);
      await startWorkbench(root, {
        port: flags.port,
        host: flags.host
      });
      return;
    }

    if (command === "tasks" || command === "list") {
      const tasks = await listTasks(root);
      if (!tasks.length) {
        console.log("No tasks found.");
        return;
      }
      for (const task of tasks) {
        console.log(`${task.id}  ${task.status}  ${task.title}`);
      }
      return;
    }

    if (command === "status") {
      const taskId = args[0];
      if (!taskId) {
        throw new Error("Usage: npm run ai -- status <task-id>");
      }
      const task = await getTask(root, taskId);
      if (!task) {
        throw new Error(`Task not found: ${taskId}`);
      }
      printTaskDetails(task);
      return;
    }

    if (command === "report") {
      const taskId = args[0];
      if (!taskId) {
        throw new Error("Usage: npm run ai -- report <task-id>");
      }
      const task = await getTask(root, taskId);
      if (!task) {
        throw new Error(`Task not found: ${taskId}`);
      }
      const reportPath = resolveReportPath(root, task);
      if (!reportPath || !existsSync(reportPath)) {
        throw new Error(`Report not found for task: ${taskId}`);
      }
      console.log(reportPath);
      return;
    }

    throw new Error(`Unknown command: ${command}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

function parseArgs(args) {
  const positional = [];
  const flags = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }

    const [rawName, inlineValue] = arg.slice(2).split("=", 2);
    if (inlineValue !== undefined) {
      flags[rawName] = inlineValue;
      continue;
    }

    const next = args[index + 1];
    if (next && !next.startsWith("--")) {
      flags[rawName] = next;
      index += 1;
    } else {
      flags[rawName] = true;
    }
  }

  return { positional, flags };
}

async function initProject(projectRoot) {
  const aiDir = path.join(projectRoot, ".ai-dev");
  const ruleDir = path.join(aiDir, "rules");
  const agentDir = path.join(aiDir, "agents");
  const workflowDir = path.join(aiDir, "workflows");

  await mkdir(ruleDir, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  await mkdir(workflowDir, { recursive: true });

  await writeIfMissing(path.join(aiDir, "config.yaml"), [
    "project:",
    `  name: ${path.basename(projectRoot)}`,
    "  type: generic",
    "",
    "models:",
    "  provider: openai",
    "  model: gpt-5.2-codex",
    "  reasoningEffort: medium",
    "",
    "execution:",
    "  maxRounds: 3",
    "  commandTimeoutSeconds: 120",
    "  allowModelProjectWrites: false",
    "  allowShellActions: false",
    "",
    "verification:",
    "  required: []",
    ""
  ].join("\n"));

  await writeIfMissing(path.join(ruleDir, "global.md"), "# Global Rules\n\n- Keep changes small and verified.\n");
  await writeIfMissing(path.join(agentDir, "planner.md"), "# Planner Agent\n\nCreate a plan and acceptance criteria.\n");
}

async function startWorkbench(projectRoot, options = {}) {
  const activeRuns = new Map();
  const web = await startWebServer(projectRoot, {
    port: options.port,
    host: options.host,
    onEvent: (event) => {
      if (event.taskId) {
        console.log(`\n[${event.type}] ${event.taskId}: ${event.message}`);
      } else {
        console.log(`\n[${event.type}] ${event.message}`);
      }
      promptSoon(shell);
    }
  });

  console.log([
    `AI Dev Workbench running: ${web.url}`,
    "Shell commands: help, run <goal>, tasks, status <task-id>, report <task-id>, url, exit",
    ""
  ].join("\n"));

  const shell = readline.createInterface({ input, output });

  shell.on("SIGINT", () => {
    shell.close();
  });

  while (true) {
    const line = await shell.question("ai-dev> ");
    const shouldContinue = await handleWorkbenchCommand(projectRoot, line, activeRuns, web.url);
    if (!shouldContinue) {
      break;
    }
  }

  shell.close();
  await new Promise((resolve) => web.server.close(resolve));
}

async function handleWorkbenchCommand(projectRoot, line, activeRuns, url) {
  const trimmed = line.trim();
  if (!trimmed) {
    return true;
  }

  if (trimmed === "exit" || trimmed === "quit") {
    return false;
  }

  if (trimmed === "help") {
    console.log([
      "Commands:",
      "  run <goal>              Start a task in the background",
      "  run --mock <goal>       Start a task with mock provider",
      "  chat <message>          Discuss the project without starting a task",
      "  config                  Show model runtime config",
      "  config set <key> <val>  Set provider/model/baseUrl/apiKey/reasoningEffort",
      "  tasks                   List tasks",
      "  status <task-id>        Show task detail",
      "  report <task-id>        Print report path",
      "  url                     Print workbench URL",
      "  exit                    Stop shell and web server",
      "",
      "Natural language:",
      "  输入 `开始实现 ...` 会创建任务",
      "  输入 `讨论 ...` 或普通问题会进入项目讨论"
    ].join("\n"));
    return true;
  }

  if (trimmed === "url") {
    console.log(url);
    return true;
  }

  if (trimmed === "config") {
    const config = await loadConfig(projectRoot);
    console.log(JSON.stringify({
      runtime: resolveModelRuntime(config),
      config: maskConfigSecrets(config)
    }, null, 2));
    return true;
  }

  if (trimmed.startsWith("config set ")) {
    const [, , rawKey, ...valueParts] = trimmed.split(/\s+/);
    const value = valueParts.join(" ").trim();
    if (!rawKey || !value) {
      console.log("Usage: config set <provider|model|baseUrl|apiKey|reasoningEffort> <value>");
      return true;
    }
    const allowed = new Set(["provider", "model", "baseUrl", "apiKey", "reasoningEffort"]);
    if (!allowed.has(rawKey)) {
      console.log("Allowed keys: provider, model, baseUrl, apiKey, reasoningEffort");
      return true;
    }
    const local = await loadLocalConfig(projectRoot);
    local.models = local.models || {};
    local.models[rawKey] = value;
    await saveLocalConfig(projectRoot, local);
    console.log(`Saved ${rawKey} to .ai-dev/local.json`);
    return true;
  }

  if (trimmed === "tasks" || trimmed === "list") {
    const tasks = await listTasks(projectRoot);
    if (!tasks.length) {
      console.log("No tasks found.");
      return true;
    }
    for (const task of tasks) {
      console.log(`${task.id}  ${task.status}  ${task.title}`);
    }
    return true;
  }

  if (trimmed.startsWith("status ")) {
    const taskId = trimmed.slice("status ".length).trim();
    const task = await getTask(projectRoot, taskId);
    if (!task) {
      console.log(`Task not found: ${taskId}`);
    } else {
      printTaskDetails(task);
    }
    return true;
  }

  if (trimmed.startsWith("report ")) {
    const taskId = trimmed.slice("report ".length).trim();
    const task = await getTask(projectRoot, taskId);
    const reportPath = resolveReportPath(projectRoot, task);
    console.log(reportPath || `Report not found for task: ${taskId}`);
    return true;
  }

  if (trimmed.startsWith("run ")) {
    const rawGoal = trimmed.slice("run ".length).trim();
    const useMock = rawGoal.startsWith("--mock ");
    const goal = useMock ? rawGoal.slice("--mock ".length).trim() : rawGoal;
    if (!goal) {
      console.log("Usage: run <goal>");
      return true;
    }

    let createdId = null;
    const taskPromise = runTask(projectRoot, goal, {
      provider: useMock ? "mock" : undefined,
      onTaskCreated: (task) => {
        createdId = task.id;
        activeRuns.set(task.id, taskPromise);
        console.log(`Started task: ${task.id}`);
      },
      onEvent: (event) => {
        console.log(`\n[${event.type}] ${event.taskId}: ${event.message}`);
      }
    })
      .then((task) => {
        activeRuns.delete(task.id);
        console.log(`\nTask finished: ${task.id} (${task.status})`);
        if (task.reportPath) {
          console.log(`Report: ${task.reportPath}`);
        }
      })
      .catch((error) => {
        if (createdId) {
          activeRuns.delete(createdId);
        }
        console.log(`\nTask failed: ${error.message}`);
      });

    return true;
  }

  const useMock = trimmed.startsWith("--mock ");
  const message = useMock ? trimmed.slice("--mock ".length).trim() : trimmed;
  const result = await handleSemanticInput(projectRoot, message, {
    provider: useMock ? "mock" : undefined,
    onTaskCreated: (task) => {
      activeRuns.set(task.id, Promise.resolve(task));
      console.log(`Started task: ${task.id}`);
    },
    onEvent: (event) => {
      console.log(`\n[${event.type}] ${event.taskId || ""}: ${event.message}`);
    }
  });

  if (result.type === "chat") {
    console.log(result.message);
  } else if (result.type === "task") {
    activeRuns.delete(result.task.id);
    console.log(`Task finished: ${result.task.id} (${result.task.status})`);
    if (result.task.reportPath) {
      console.log(`Report: ${result.task.reportPath}`);
    }
  } else {
    console.log(result.message);
  }
  return true;
}

function promptSoon(shell) {
  if (!shell || shell.closed) {
    return;
  }
  setTimeout(() => {
    try {
      shell.prompt(true);
    } catch {
      // Prompt refresh is best effort while background tasks print events.
    }
  }, 0);
}

async function writeIfMissing(filePath, content) {
  if (existsSync(filePath)) {
    return;
  }
  await writeFile(filePath, content, "utf8");
}

function printHelp() {
  console.log([
    "ai-dev prototype",
    "",
    "Commands:",
    '  npm run ai -- init',
    "  npm run ai -- workbench",
    '  npm run ai -- run "fix login bug"',
    "  npm run ai -- run \"add feature\" --max-rounds 2",
    "  npm run ai -- tasks",
    "  npm run ai -- status <task-id>",
    "  npm run ai -- report <task-id>",
    "",
    "Model providers:",
    "  openai (default, Responses API)",
    "  mock",
    "  openai-compatible via /chat/completions"
  ].join("\n"));
}

function printTaskSummary(task) {
  console.log([
    `Task: ${task.id}`,
    `Status: ${task.status}`,
    `Provider: ${task.provider}`,
    `Rounds: ${task.currentRound}/${task.maxRounds}`,
    `Report: ${task.reportPath || "not generated"}`,
    "",
    "Verification:",
    ...(task.verificationResults.length
      ? task.verificationResults.map((result) => {
          const status = result.exitCode === 0 && !result.timedOut ? "pass" : "fail";
          return `  - ${status}: ${result.command}`;
        })
      : ["  - skipped or not configured"])
  ].join("\n"));
}

function printTaskDetails(task) {
  console.log(JSON.stringify({
    id: task.id,
    title: task.title,
    status: task.status,
    provider: task.provider,
    projectId: task.projectId,
    projectMemoryPath: task.project?.longTermMemoryPath,
    taskMemoryPaths: task.memoryPaths,
    currentRound: task.currentRound,
    maxRounds: task.maxRounds,
    reportPath: task.reportPath,
    plan: task.plan,
    agentRuns: task.agentRuns.map((run) => ({
      agent: run.agent,
      status: run.status,
      summary: run.output?.summary
    })),
    verificationResults: task.verificationResults.map((result) => ({
      command: result.command,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: result.durationMs
    }))
  }, null, 2));
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] === currentFile) {
  await main();
  try {
    await chmod(currentFile, 0o755);
  } catch {
    // Best effort for local development.
  }
}
