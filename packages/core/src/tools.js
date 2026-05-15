import { spawn } from "node:child_process";
import { readFile, writeFile, appendFile } from "node:fs/promises";
import path from "node:path";
import { ensureDir, projectPath, truncate } from "./utils.js";

export async function runCommand(command, options = {}) {
  const cwd = options.cwd || process.cwd();
  const timeoutMs = Number(options.timeoutSeconds || 120) * 1000;
  const startedAt = Date.now();

  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({
        command,
        exitCode,
        timedOut,
        durationMs: Date.now() - startedAt,
        stdout: truncate(stdout, 8000),
        stderr: truncate(stderr, 8000)
      });
    });
  });
}

export async function executeModelActions(root, actions, config) {
  const allowWrites = Boolean(config.execution?.allowModelProjectWrites);
  const allowShell = Boolean(config.execution?.allowShellActions);
  const results = [];

  for (const action of actions || []) {
    if (!action || !action.type) {
      continue;
    }

    if (action.type === "write_file" || action.type === "append_file") {
      if (!allowWrites && !String(action.path || "").startsWith(".ai-dev/artifacts/")) {
        results.push({
          type: action.type,
          path: action.path,
          status: "skipped",
          reason: "Project writes are disabled by execution.allowModelProjectWrites"
        });
        continue;
      }

      const target = projectPath(root, action.path);
      await ensureDir(path.dirname(target));
      if (action.type === "write_file") {
        await writeFile(target, action.content || "", "utf8");
      } else {
        await appendFile(target, action.content || "", "utf8");
      }
      results.push({ type: action.type, path: action.path, status: "applied" });
      continue;
    }

    if (action.type === "read_file") {
      const target = projectPath(root, action.path);
      results.push({
        type: action.type,
        path: action.path,
        status: "read",
        content: truncate(await readFile(target, "utf8"), 4000)
      });
      continue;
    }

    if (action.type === "shell") {
      if (!allowShell) {
        results.push({
          type: action.type,
          command: action.command,
          status: "skipped",
          reason: "Shell actions are disabled by execution.allowShellActions"
        });
        continue;
      }
      results.push({
        type: action.type,
        status: "executed",
        result: await runCommand(action.command, {
          cwd: root,
          timeoutSeconds: config.execution?.commandTimeoutSeconds
        })
      });
      continue;
    }

    results.push({
      type: action.type,
      status: "skipped",
      reason: "Unknown action type"
    });
  }

  return results;
}
