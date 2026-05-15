import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { loadConfig } from "./config.js";
import { loadLocalConfig, maskConfigSecrets, saveLocalConfig } from "./config.js";
import { loadRules } from "./rules.js";
import { getTask, listTasks, resolveReportPath, runTask } from "./orchestrator.js";
import { initProjectMemory, readTaskMemory } from "./memory.js";
import { handleSemanticInput } from "./assistant.js";
import { resolveModelRuntime } from "./model-provider.js";

export async function startWebServer(root, options = {}) {
  const host = options.host || "127.0.0.1";
  const port = Number(options.port || 4317);
  const activeTasks = new Map();
  const liveEvents = [];

  const server = http.createServer(async (request, response) => {
    try {
      await handleRequest({
        root,
        request,
        response,
        activeTasks,
        liveEvents,
        onEvent: options.onEvent
      });
    } catch (error) {
      sendJson(response, 500, {
        error: error.message
      });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    server,
    host,
    port,
    url: `http://${host}:${port}`,
    activeTasks
  };
}

async function handleRequest({ root, request, response, activeTasks, liveEvents, onEvent }) {
  const url = new URL(request.url, "http://localhost");

  if (request.method === "GET" && url.pathname === "/") {
    sendHtml(response, renderWorkbenchHtml());
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, {
      ok: true,
      activeTasks: activeTasks.size
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/config") {
    const config = await loadConfig(root);
    const projectMemory = await initProjectMemory(root, config);
    sendJson(response, 200, {
      config,
      runtime: resolveModelRuntime(config),
      project: {
        id: projectMemory.id,
        name: projectMemory.name,
        rootPath: projectMemory.rootPath,
        memoryDir: projectMemory.memoryDir,
        longTermMemoryPath: projectMemory.longTermMemoryPath
      },
      rules: await loadRules(root)
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/settings") {
    const config = await loadConfig(root);
    sendJson(response, 200, {
      runtime: resolveModelRuntime(config),
      config: maskConfigSecrets(config),
      local: maskConfigSecrets(await loadLocalConfig(root))
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/settings") {
    const body = await readJsonBody(request);
    const current = await loadLocalConfig(root);
    current.models = current.models || {};
    for (const key of ["provider", "model", "baseUrl", "apiKey", "reasoningEffort"]) {
      if (body[key] !== undefined && body[key] !== "") {
        current.models[key] = String(body[key]);
      }
    }
    for (const key of ["provider", "model", "baseUrl", "reasoningEffort"]) {
      if (body[key] === null) {
        delete current.models[key];
      }
    }
    await saveLocalConfig(root, current);
    const config = await loadConfig(root);
    sendJson(response, 200, {
      runtime: resolveModelRuntime(config),
      local: maskConfigSecrets(current)
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/project-memory") {
    const config = await loadConfig(root);
    const projectMemory = await initProjectMemory(root, config);
    sendJson(response, 200, {
      projectMemory: {
        id: projectMemory.id,
        name: projectMemory.name,
        rootPath: projectMemory.rootPath,
        memoryDir: projectMemory.memoryDir,
        longTermMemoryPath: projectMemory.longTermMemoryPath,
        content: projectMemory.content
      }
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/tasks") {
    sendJson(response, 200, {
      tasks: (await listTasks(root)).map(toTaskSummary),
      activeTaskIds: [...activeTasks.keys()]
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/tasks") {
    const body = await readJsonBody(request);
    if (!body.goal || !String(body.goal).trim()) {
      sendJson(response, 400, { error: "Missing goal." });
      return;
    }

    let resolveCreated;
    const createdPromise = new Promise((resolve) => {
      resolveCreated = resolve;
    });

    const runPromise = runTask(root, String(body.goal).trim(), {
      provider: body.provider || undefined,
      maxRounds: body.maxRounds || undefined,
      noVerify: Boolean(body.noVerify),
      onTaskCreated: (task) => resolveCreated(task),
      onEvent: (event, task) => {
        liveEvents.push(event);
        while (liveEvents.length > 500) {
          liveEvents.shift();
        }
        if (typeof onEvent === "function") {
          onEvent(event, task);
        }
      }
    })
      .then((task) => {
        activeTasks.delete(task.id);
        return task;
      })
      .catch((error) => {
        if (typeof onEvent === "function") {
          onEvent({
            id: `${Date.now()}-server-error`,
            type: "task.error",
            message: error.message,
            createdAt: new Date().toISOString()
          });
        }
        throw error;
      });

    const createdTask = await createdPromise;
    activeTasks.set(createdTask.id, runPromise);
    sendJson(response, 202, {
      task: createdTask
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/assistant") {
    const body = await readJsonBody(request);
    if (!body.message || !String(body.message).trim()) {
      sendJson(response, 400, { error: "Missing message." });
      return;
    }
    const result = await handleSemanticInput(root, String(body.message), {
      provider: body.provider || undefined,
      noVerify: Boolean(body.noVerify),
      onTaskCreated: (task) => {
        activeTasks.set(task.id, Promise.resolve(task));
      },
      onEvent: (event, task) => {
        liveEvents.push(event);
        while (liveEvents.length > 500) {
          liveEvents.shift();
        }
        if (typeof onEvent === "function") {
          onEvent(event, task);
        }
      }
    });
    if (result.type === "task" && result.task?.id) {
      activeTasks.delete(result.task.id);
    }
    sendJson(response, 200, result);
    return;
  }

  const taskMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (request.method === "GET" && taskMatch) {
    const task = await getTask(root, decodeURIComponent(taskMatch[1]));
    if (!task) {
      sendJson(response, 404, { error: "Task not found." });
      return;
    }
    sendJson(response, 200, { task });
    return;
  }

  const memoryMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/memory$/);
  if (request.method === "GET" && memoryMatch) {
    const task = await getTask(root, decodeURIComponent(memoryMatch[1]));
    if (!task) {
      sendJson(response, 404, { error: "Task not found." });
      return;
    }
    sendJson(response, 200, {
      memoryPaths: task.memoryPaths || null,
      memory: await readTaskMemory(root, task.memoryPaths)
    });
    return;
  }

  const reportMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/report$/);
  if (request.method === "GET" && reportMatch) {
    const task = await getTask(root, decodeURIComponent(reportMatch[1]));
    const reportPath = resolveReportPath(root, task);
    if (!task || !reportPath || !existsSync(reportPath)) {
      sendJson(response, 404, { error: "Report not found." });
      return;
    }
    sendText(response, 200, await readFile(reportPath, "utf8"), "text/markdown; charset=utf-8");
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/events") {
    const tasks = await listTasks(root);
    const persisted = tasks.flatMap((task) => task.events || []);
    const seen = new Set();
    const events = [...persisted, ...liveEvents]
      .filter((event) => {
        if (seen.has(event.id)) {
          return false;
        }
        seen.add(event.id);
        return true;
      })
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
      .slice(-500);
    sendJson(response, 200, { events });
    return;
  }

  sendJson(response, 404, {
    error: "Not found."
  });
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk.toString();
      if (body.length > 1024 * 1024) {
        request.destroy();
        reject(new Error("Request body too large."));
      }
    });
    request.on("end", () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(new Error(`Invalid JSON body: ${error.message}`));
      }
    });
    request.on("error", reject);
  });
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(`${JSON.stringify(payload, null, 2)}\n`);
}

function sendHtml(response, html) {
  sendText(response, 200, html, "text/html; charset=utf-8");
}

function sendText(response, statusCode, text, contentType) {
  response.writeHead(statusCode, {
    "content-type": contentType,
    "cache-control": "no-store"
  });
  response.end(text);
}

function toTaskSummary(task) {
  return {
    id: task.id,
    title: task.title,
    goal: task.goal,
    status: task.status,
    provider: task.provider,
    projectId: task.projectId,
    currentRound: task.currentRound,
    maxRounds: task.maxRounds,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    reportPath: task.reportPath,
    error: task.error,
    actionCount: task.actions?.length || 0,
    verificationCount: task.verificationResults?.length || 0,
    agentRunCount: task.agentRuns?.length || 0
  };
}

function renderWorkbenchHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>AI Dev Workbench</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #eef1f5;
      --panel: #ffffff;
      --panel-soft: #f8fafc;
      --line: #d5dce6;
      --text: #17202f;
      --muted: #66758a;
      --brand: #0f6b63;
      --brand-2: #264a8a;
      --danger: #a33a32;
      --ok: #1e6b3a;
      --warn: #956216;
      --shadow: 0 1px 2px rgba(20, 30, 45, .08);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: var(--text);
      background: var(--bg);
      font-size: 14px;
    }
    header {
      height: 60px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 20px;
      border-bottom: 1px solid var(--line);
      background: #101722;
      color: #fff;
    }
    h1 {
      margin: 0;
      font-size: 18px;
      font-weight: 650;
      letter-spacing: 0;
    }
    button, input, textarea, select {
      font: inherit;
    }
    button {
      border: 1px solid var(--brand);
      background: var(--brand);
      color: #fff;
      border-radius: 6px;
      padding: 8px 12px;
      cursor: pointer;
      min-height: 36px;
    }
    button.secondary {
      color: var(--brand);
      background: #fff;
    }
    button:disabled {
      opacity: .55;
      cursor: not-allowed;
    }
    input, textarea, select {
      width: 100%;
      border: 1px solid var(--line);
      border-radius: 6px;
      background: #fff;
      color: var(--text);
      padding: 8px 10px;
      min-height: 36px;
    }
    textarea {
      min-height: 78px;
      resize: vertical;
    }
    .layout {
      display: grid;
      grid-template-columns: 340px minmax(520px, 1fr) 420px;
      gap: 14px;
      height: calc(100vh - 60px);
      padding: 14px;
    }
    aside, main, .right {
      min-width: 0;
      overflow: auto;
    }
    .section {
      padding: 14px;
      border: 1px solid var(--line);
      background: var(--panel);
      border-radius: 8px;
      box-shadow: var(--shadow);
      margin-bottom: 12px;
    }
    .section h2 {
      margin: 0 0 10px;
      font-size: 13px;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: .04em;
    }
    .row {
      display: grid;
      grid-template-columns: 1fr 110px;
      gap: 8px;
      align-items: end;
    }
    .task-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: calc(100vh - 440px);
      overflow: auto;
    }
    .task {
      border: 1px solid var(--line);
      background: var(--panel);
      border-radius: 8px;
      padding: 10px;
      cursor: pointer;
      box-shadow: var(--shadow);
    }
    .task.active {
      border-color: var(--brand);
      box-shadow: inset 3px 0 0 var(--brand);
    }
    .task-title {
      font-weight: 600;
      line-height: 1.35;
      word-break: break-word;
    }
    .task-meta {
      display: flex;
      gap: 8px;
      color: var(--muted);
      font-size: 12px;
      margin-top: 6px;
      flex-wrap: wrap;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      border-radius: 999px;
      border: 1px solid var(--line);
      padding: 2px 7px;
      font-size: 12px;
      color: var(--muted);
      background: #fff;
    }
    .badge.completed { color: var(--ok); border-color: #b9d7c4; }
    .badge.failed { color: var(--danger); border-color: #e3b8b4; }
    .badge.verifying, .badge.implementing, .badge.planning, .badge.exploring, .badge.repairing { color: var(--warn); border-color: #e6d0a2; }
    .detail {
      display: grid;
      gap: 12px;
    }
    .panel {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 14px;
      box-shadow: var(--shadow);
      margin-bottom: 12px;
    }
    .panel h3 {
      margin: 0 0 10px;
      font-size: 15px;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    pre {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-word;
      color: #1d2733;
      background: #f0f2f5;
      border: 1px solid var(--line);
      border-radius: 6px;
      padding: 10px;
      max-height: 300px;
      overflow: auto;
      font-size: 12px;
      line-height: 1.5;
    }
    .timeline {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: 360px;
      overflow: auto;
    }
    .event {
      border-left: 3px solid var(--brand-2);
      background: #fff;
      border: 1px solid var(--line);
      padding: 8px 10px;
      border-radius: 0 6px 6px 0;
    }
    .event small {
      display: block;
      color: var(--muted);
      margin-bottom: 3px;
    }
    .muted { color: var(--muted); }
    .toolbar {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .overview {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    .metric {
      border: 1px solid var(--line);
      background: var(--panel-soft);
      border-radius: 8px;
      padding: 10px;
      min-height: 66px;
    }
    .metric small {
      display: block;
      color: var(--muted);
      margin-bottom: 6px;
      font-size: 12px;
    }
    .metric strong {
      display: block;
      font-size: 14px;
      word-break: break-word;
    }
    @media (max-width: 1100px) {
      .layout {
        grid-template-columns: 310px minmax(0, 1fr);
        height: auto;
      }
      .right {
        grid-column: 1 / -1;
      }
    }
    @media (max-width: 760px) {
      header { height: auto; min-height: 56px; align-items: flex-start; gap: 8px; flex-direction: column; padding: 12px; }
      .layout { grid-template-columns: 1fr; }
      aside, main { border-right: 0; }
      .row, .grid-2 { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <header>
    <h1>AI Dev Workbench</h1>
    <div class="toolbar">
      <span id="serverStatus" class="badge">loading</span>
      <button class="secondary" id="refreshBtn">Refresh</button>
    </div>
  </header>
  <div class="layout">
    <aside>
      <div class="section">
        <h2>New Task</h2>
        <textarea id="goalInput" placeholder="输入需求，例如：为任务页面增加筛选"></textarea>
        <div class="row" style="margin-top: 8px;">
          <select id="providerInput">
            <option value="">default provider</option>
            <option value="openai">openai</option>
            <option value="mock">mock</option>
            <option value="openai-compatible">openai-compatible</option>
          </select>
          <button id="runBtn">Run</button>
        </div>
      </div>
      <div class="section">
        <h2>Assistant</h2>
        <textarea id="assistantInput" placeholder="输入：开始实现... 或 讨论一下项目结构..."></textarea>
        <button id="assistantBtn" style="margin-top: 8px; width: 100%;">Send</button>
      </div>
      <div class="section">
        <h2>Tasks</h2>
        <div id="taskList" class="task-list"></div>
      </div>
    </aside>
    <main>
      <div id="taskDetail" class="detail">
        <div class="panel">
          <h3>No task selected</h3>
          <p class="muted">Create or select a task to inspect agent runs, verification, actions, and report output.</p>
        </div>
      </div>
    </main>
    <section class="right">
      <div class="panel">
        <h3>Model Settings</h3>
        <p class="muted" id="settingsHint" style="margin-top: 0;"></p>
        <div class="grid-2">
          <label>Provider<input id="settingProvider" placeholder="openai"></label>
          <label>Model<input id="settingModel" placeholder="gpt-5.2-codex"></label>
        </div>
        <div style="margin-top: 8px;">
          <label>Base URL<input id="settingBaseUrl" placeholder="https://api.openai.com/v1"></label>
        </div>
        <div style="margin-top: 8px;">
          <label>API Key<input id="settingApiKey" type="password" placeholder="Leave blank to keep existing key"></label>
        </div>
        <button id="saveSettingsBtn" style="margin-top: 8px;">Save Settings</button>
        <button class="secondary" id="resetSettingsBtn" style="margin-top: 8px;">Clear Local Settings</button>
        <pre id="settingsView" style="margin-top: 10px;">loading...</pre>
      </div>
      <div class="panel">
        <h3>Assistant Reply</h3>
        <pre id="assistantReply">No conversation yet.</pre>
      </div>
      <div class="panel">
        <h3>Live Agent Events</h3>
        <div id="eventList" class="timeline"></div>
      </div>
      <div class="panel">
        <h3>Configuration</h3>
        <pre id="configView">loading...</pre>
      </div>
      <div class="panel">
        <h3>Project Memory</h3>
        <pre id="projectMemoryView">loading...</pre>
      </div>
      <div class="panel">
        <h3>Rules</h3>
        <pre id="rulesView">loading...</pre>
      </div>
    </section>
  </div>
  <script>
    const state = {
      tasks: [],
      selectedTaskId: null,
      selectedTask: null,
      selectedTaskMemory: null,
      projectMemory: null,
      events: [],
      settingsDirty: false
    };

    const $ = (id) => document.getElementById(id);
    const settingsInputIds = ["settingProvider", "settingModel", "settingBaseUrl", "settingApiKey"];

    for (const id of settingsInputIds) {
      $(id).addEventListener("input", () => {
        state.settingsDirty = true;
        $("settingsHint").textContent = "Editing local settings. Click Save Settings to apply.";
      });
      $(id).addEventListener("focus", () => {
        state.settingsDirty = true;
      });
    }

    $("refreshBtn").addEventListener("click", () => refreshAll());
    $("assistantBtn").addEventListener("click", async () => {
      const message = $("assistantInput").value.trim();
      if (!message) return;
      $("assistantBtn").disabled = true;
      try {
        const provider = $("providerInput").value;
        const response = await fetch("/api/assistant", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message, provider: provider || undefined })
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "Assistant failed.");
        if (payload.type === "task") {
          state.selectedTaskId = payload.task.id;
          $("assistantReply").textContent = "Started and completed task: " + payload.task.id + "\\nStatus: " + payload.task.status;
        } else {
          $("assistantReply").textContent = payload.message || JSON.stringify(payload, null, 2);
        }
        $("assistantInput").value = "";
        await refreshAll();
      } catch (error) {
        alert(error.message);
      } finally {
        $("assistantBtn").disabled = false;
      }
    });
    $("saveSettingsBtn").addEventListener("click", async () => {
      const body = {
        provider: $("settingProvider").value.trim(),
        model: $("settingModel").value.trim(),
        baseUrl: $("settingBaseUrl").value.trim(),
        apiKey: $("settingApiKey").value.trim()
      };
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      const payload = await response.json();
      if (!response.ok) {
        alert(payload.error || "Failed to save settings.");
        return;
      }
      state.settingsDirty = false;
      $("settingApiKey").value = "";
      await refreshAll();
    });
    $("resetSettingsBtn").addEventListener("click", async () => {
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: null,
          model: null,
          baseUrl: null,
          reasoningEffort: null
        })
      });
      const payload = await response.json();
      if (!response.ok) {
        alert(payload.error || "Failed to clear settings.");
        return;
      }
      state.settingsDirty = false;
      await refreshAll();
    });
    $("runBtn").addEventListener("click", async () => {
      const goal = $("goalInput").value.trim();
      if (!goal) return;
      $("runBtn").disabled = true;
      try {
        const provider = $("providerInput").value;
        const response = await fetch("/api/tasks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ goal, provider: provider || undefined })
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "Failed to create task.");
        state.selectedTaskId = payload.task.id;
        $("goalInput").value = "";
        await refreshAll();
      } catch (error) {
        alert(error.message);
      } finally {
        $("runBtn").disabled = false;
      }
    });

    async function refreshAll() {
      await Promise.all([loadHealth(), loadConfig(), loadSettings(), loadProjectMemory(), loadTasks(), loadEvents()]);
      if (state.selectedTaskId) {
        await loadTask(state.selectedTaskId);
      }
      render();
    }

    async function loadHealth() {
      const payload = await getJson("/api/health");
      $("serverStatus").textContent = payload.activeTasks ? payload.activeTasks + " active" : "idle";
    }

    async function loadConfig() {
      const payload = await getJson("/api/config");
      $("configView").textContent = JSON.stringify(payload.config, null, 2);
      $("rulesView").textContent = payload.rules.map((rule) => "## " + rule.path + "\\n" + rule.content.trim()).join("\\n\\n");
    }

    async function loadSettings() {
      const payload = await getJson("/api/settings");
      $("settingsView").textContent = JSON.stringify(payload.runtime, null, 2);
      const localModels = payload.local?.models || {};
      if (!state.settingsDirty) {
        $("settingProvider").value = localModels.provider || payload.runtime.provider || "";
        $("settingModel").value = localModels.model || payload.runtime.model || "";
        $("settingBaseUrl").value = localModels.baseUrl || payload.runtime.baseUrl || "";
      }
      const envOverrides = [];
      if (payload.runtime.provider !== (localModels.provider || payload.config?.models?.provider)) envOverrides.push("provider");
      if (payload.runtime.model !== (localModels.model || payload.config?.models?.model)) envOverrides.push("model");
      if (payload.runtime.baseUrl !== (localModels.baseUrl || payload.config?.models?.baseUrl)) envOverrides.push("baseUrl");
      $("settingsHint").textContent = envOverrides.length
        ? "Environment variables are overriding: " + envOverrides.join(", ")
        : "Editing fields updates local settings in .ai-dev/local.json.";
    }

    async function loadProjectMemory() {
      const payload = await getJson("/api/project-memory");
      state.projectMemory = payload.projectMemory;
      $("projectMemoryView").textContent = [
        "Project: " + payload.projectMemory.name,
        "ID: " + payload.projectMemory.id,
        "Root: " + payload.projectMemory.rootPath,
        "Path: " + payload.projectMemory.longTermMemoryPath,
        "",
        payload.projectMemory.content || "No project memory."
      ].join("\\n");
    }

    async function loadTasks() {
      const payload = await getJson("/api/tasks");
      state.tasks = payload.tasks || [];
      if (!state.selectedTaskId && state.tasks[0]) {
        state.selectedTaskId = state.tasks[0].id;
      }
    }

    async function loadTask(taskId) {
      const payload = await getJson("/api/tasks/" + encodeURIComponent(taskId));
      state.selectedTask = payload.task;
      const memoryPayload = await getJson("/api/tasks/" + encodeURIComponent(taskId) + "/memory");
      state.selectedTaskMemory = memoryPayload;
    }

    async function loadEvents() {
      const payload = await getJson("/api/events");
      state.events = payload.events || [];
    }

    async function getJson(url) {
      const response = await fetch(url);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Request failed.");
      return payload;
    }

    function render() {
      renderTasks();
      renderTaskDetail();
      renderEvents();
    }

    function renderTasks() {
      $("taskList").innerHTML = state.tasks.map((task) => \`
        <div class="task \${task.id === state.selectedTaskId ? "active" : ""}" data-task-id="\${escapeHtml(task.id)}">
          <div class="task-title">\${escapeHtml(task.title || task.goal)}</div>
          <div class="task-meta">
            <span class="badge \${escapeHtml(task.status)}">\${escapeHtml(task.status)}</span>
            <span>\${escapeHtml(task.provider || "")}</span>
            <span>\${escapeHtml(task.currentRound || 0)}/\${escapeHtml(task.maxRounds || 0)}</span>
          </div>
        </div>
      \`).join("") || '<p class="muted">No tasks yet.</p>';
      document.querySelectorAll("[data-task-id]").forEach((node) => {
        node.addEventListener("click", async () => {
          state.selectedTaskId = node.getAttribute("data-task-id");
          await loadTask(state.selectedTaskId);
          render();
        });
      });
    }

    function renderTaskDetail() {
      const task = state.selectedTask;
      if (!task) return;
      $("taskDetail").innerHTML = \`
        <div class="panel">
          <h3>\${escapeHtml(task.title || task.goal)}</h3>
          <div class="overview">
            <div class="metric"><small>Status</small><strong>\${escapeHtml(task.status)}</strong></div>
            <div class="metric"><small>Provider</small><strong>\${escapeHtml(task.provider || "")}</strong></div>
            <div class="metric"><small>Round</small><strong>\${escapeHtml(task.currentRound || 0)}/\${escapeHtml(task.maxRounds || 0)}</strong></div>
            <div class="metric"><small>Project</small><strong>\${escapeHtml(task.projectId || "")}</strong></div>
          </div>
          <div class="task-meta">
            <span class="badge \${escapeHtml(task.status)}">\${escapeHtml(task.status)}</span>
            <span>ID: \${escapeHtml(task.id)}</span>
          </div>
          \${task.error ? '<pre style="margin-top: 10px;">' + escapeHtml("Error: " + task.error) + '</pre>' : ''}
        </div>
        <div class="grid-2">
          <div class="panel">
            <h3>Plan</h3>
            <pre>\${escapeHtml((task.plan || []).map((item) => "- " + formatPlanItem(item)).join("\\n") || "No plan.")}</pre>
          </div>
          <div class="panel">
            <h3>Verification</h3>
            <pre>\${escapeHtml(formatVerification(task.verificationResults || []))}</pre>
          </div>
        </div>
        <div class="panel">
          <h3>Memory</h3>
          <pre>\${escapeHtml(formatTaskMemory(task, state.selectedTaskMemory))}</pre>
        </div>
        <div class="panel">
          <h3>Agent Runs</h3>
          <pre>\${escapeHtml((task.agentRuns || []).map((run) => run.agent + ": " + (run.output?.summary || "")).join("\\n\\n") || "No agent runs.")}</pre>
        </div>
        <div class="panel">
          <h3>Actions</h3>
          <pre>\${escapeHtml((task.actions || []).map((action) => [action.status, action.type, action.path || action.command || "", action.reason || ""].filter(Boolean).join(" | ")).join("\\n") || "No actions.")}</pre>
        </div>
        <div class="panel">
          <h3>Report</h3>
          <pre>\${escapeHtml(task.reportPath || "Report not generated yet.")}</pre>
        </div>
      \`;
    }

    function renderEvents() {
      $("eventList").innerHTML = state.events.slice(-120).reverse().map((event) => \`
        <div class="event">
          <small>\${escapeHtml(event.createdAt || "")} · \${escapeHtml(event.type || "")} \${event.taskId ? "· " + escapeHtml(event.taskId) : ""}</small>
          <div>\${escapeHtml(event.message || "")}</div>
        </div>
      \`).join("") || '<p class="muted">No events yet.</p>';
    }

    function formatVerification(results) {
      if (!results.length) return "No verification results.";
      return results.map((result) => {
        const status = result.exitCode === 0 && !result.timedOut ? "pass" : "fail";
        return status + " | " + result.command + " | " + result.durationMs + "ms";
      }).join("\\n");
    }

    function formatPlanItem(item) {
      if (typeof item === "string") return item;
      if (item && typeof item === "object") {
        const prefix = item.step ? item.step + ". " : "";
        const owner = item.agent ? "[" + item.agent + "] " : "";
        return prefix + owner + (item.description || item.title || JSON.stringify(item));
      }
      return String(item ?? "");
    }

    function formatTaskMemory(task, payload) {
      const paths = task.memoryPaths || {};
      const memory = payload?.memory || {};
      return [
        "Project memory: " + (task.project?.longTermMemoryPath || "not initialized"),
        "Task memory dir: " + (paths.dir || "not initialized"),
        "Short-term: " + (paths.shortTermPath || ""),
        "Long-term: " + (paths.longTermPath || ""),
        "Context summary: " + (paths.contextSummaryPath || ""),
        "",
        "## Context Summary",
        memory.contextSummary || "No context summary.",
        "",
        "## Short-Term Memory",
        memory.shortTerm || "No short-term memory.",
        "",
        "## Task Long-Term Memory",
        memory.longTerm || "No task long-term memory."
      ].join("\\n");
    }

    function escapeHtml(value) {
      return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
    }

    refreshAll();
    setInterval(refreshAll, 2000);
  </script>
</body>
</html>`;
}
