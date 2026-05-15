import { loadConfig } from "./config.js";
import { loadRules } from "./rules.js";
import { initProjectMemory } from "./memory.js";
import { collectProjectSnapshot } from "./project-snapshot.js";
import { listTasks, runTask } from "./orchestrator.js";
import { resolveModelRuntime } from "./model-provider.js";
import { truncate } from "./utils.js";

const TASK_HINTS = [
  "开始",
  "执行",
  "开发",
  "实现",
  "修复",
  "新增",
  "添加",
  "改一下",
  "优化",
  "重构",
  "跑一下",
  "验证",
  "创建",
  "生成",
  "build",
  "fix",
  "implement",
  "add",
  "create",
  "run",
  "test",
  "refactor"
];

const CHAT_HINTS = [
  "讨论",
  "聊聊",
  "解释",
  "分析一下",
  "怎么看",
  "为什么",
  "如何",
  "方案",
  "建议",
  "是什么",
  "吗",
  "?",
  "？",
  "explain",
  "discuss",
  "why",
  "how",
  "what"
];

export async function handleSemanticInput(root, message, options = {}) {
  const text = String(message || "").trim();
  if (!text) {
    return {
      type: "empty",
      message: "请输入要讨论的问题，或者要开始执行的开发任务。"
    };
  }

  const intent = classifyIntent(text);
  if (intent === "task") {
    const task = await runTask(root, normalizeTaskGoal(text), {
      provider: options.provider,
      maxRounds: options.maxRounds,
      noVerify: options.noVerify,
      onTaskCreated: options.onTaskCreated,
      onEvent: options.onEvent
    });
    return {
      type: "task",
      task
    };
  }

  const answer = await answerProjectChat(root, text);
  return {
    type: "chat",
    message: answer
  };
}

export function classifyIntent(message) {
  const text = String(message || "").trim().toLowerCase();
  if (!text) {
    return "empty";
  }

  if (/^(chat|聊|讨论)\s+/.test(text)) {
    return "chat";
  }
  if (/^(task|run|执行|开始)\s+/.test(text)) {
    return "task";
  }

  const hasTaskHint = TASK_HINTS.some((hint) => text.includes(hint));
  const hasChatHint = CHAT_HINTS.some((hint) => text.includes(hint));

  if (hasTaskHint && !hasChatHint) {
    return "task";
  }

  if (hasTaskHint && hasChatHint) {
    if (/先|然后|帮我|把|将|给.*加|给.*做/.test(text)) {
      return "task";
    }
    return "chat";
  }

  return "chat";
}

function normalizeTaskGoal(message) {
  return String(message)
    .trim()
    .replace(/^(task|run|执行|开始)\s+/i, "")
    .trim();
}

async function answerProjectChat(root, message) {
  const config = await loadConfig(root);
  const runtime = resolveModelRuntime(config);
  const projectMemory = await initProjectMemory(root, config);
  const rules = await loadRules(root);
  const tasks = await listTasks(root);
  const snapshot = await collectProjectSnapshot(root);

  return [
    "这是一次项目讨论，不会启动开发任务。",
    "",
    `问题：${message}`,
    "",
    "当前项目上下文：",
    `- Project ID: ${projectMemory.id}`,
    `- Root: ${projectMemory.rootPath}`,
    `- Provider: ${runtime.provider}`,
    `- Model: ${runtime.model}`,
    `- Base URL: ${runtime.baseUrl}`,
    `- API Key: ${runtime.hasApiKey ? `configured via ${runtime.apiKeySource}` : "not configured"}`,
    `- Files indexed: ${snapshot.fileCount}`,
    `- Recent tasks: ${tasks.slice(0, 5).map((task) => `${task.status}:${task.title}`).join(" | ") || "none"}`,
    "",
    "可用规则摘要：",
    rules.slice(0, 5).map((rule) => `- ${rule.path}`).join("\n") || "- No rules found.",
    "",
    "项目长期记忆摘录：",
    truncate(projectMemory.content || "No project memory.", 1200),
    "",
    "如果你想让我开始执行，请使用更明确的动作词，例如：`开始实现 ...`、`修复 ...`、`新增 ...`。"
  ].join("\n");
}
