import { truncate } from "./utils.js";

export function createModelProvider(config) {
  const provider = process.env.AI_DEV_PROVIDER || config.models?.provider || "mock";
  if (provider === "openai") {
    return new OpenAIResponsesProvider(config);
  }
  if (provider === "openai-compatible") {
    return new OpenAICompatibleProvider(config);
  }
  return new MockModelProvider(config);
}

class MockModelProvider {
  constructor(config) {
    this.config = config;
    this.name = "mock";
  }

  async generate({ agent, goal, snapshot, verificationResults }) {
    if (agent === "planner") {
      return {
        summary: `Plan for: ${goal}`,
        plan: [
          "Load project rules and current project snapshot.",
          "Identify the smallest useful implementation step.",
          "Apply bounded changes or create an implementation artifact.",
          "Run configured verification commands.",
          "Write a task report with results and residual risk."
        ],
        acceptanceCriteria: [
          "Task state is persisted.",
          "Verification results are recorded.",
          "A report artifact is generated."
        ],
        verificationCommands: this.config.verification?.required || []
      };
    }

    if (agent === "explorer") {
      return {
        summary: `Found ${snapshot.fileCount} files. Key files: ${snapshot.files.slice(0, 10).join(", ")}`,
        relevantFiles: snapshot.files.slice(0, 20),
        risks: [
          "Prototype uses JSON state instead of SQLite.",
          "Mock provider does not perform semantic code edits."
        ]
      };
    }

    if (agent === "implementer") {
      return {
        summary: "Created a task artifact instead of modifying project code directly.",
        actions: [
          {
            type: "write_file",
            path: ".ai-dev/artifacts/${TASK_ID}/implementation-notes.md",
            content: [
              "# Implementation Notes",
              "",
              `Goal: ${goal}`,
              "",
              "The mock provider demonstrates the execution loop without making arbitrary project edits.",
              "Use `models.provider: openai` with `gpt-5.2-codex` for the default OpenAI Codex workflow."
            ].join("\n")
          }
        ]
      };
    }

    if (agent === "reviewer") {
      return {
        summary: "No blocking issue found in the prototype execution path.",
        findings: [],
        residualRisk: [
          "Real model output needs stricter JSON schema validation.",
          "Concurrent Agent merge conflict handling is still future work."
        ]
      };
    }

    if (agent === "tester") {
      const failed = (verificationResults || []).filter((result) => result.exitCode !== 0);
      return {
        summary: failed.length
          ? `${failed.length} verification command(s) failed.`
          : "All configured verification commands passed.",
        passed: failed.length === 0,
        failures: failed.map((result) => ({
          command: result.command,
          exitCode: result.exitCode,
          stderr: truncate(result.stderr, 1000)
        }))
      };
    }

    return { summary: "No mock response for agent." };
  }
}

class OpenAICompatibleProvider {
  constructor(config) {
    this.config = config;
    this.name = "openai-compatible";
    this.baseUrl = resolveBaseUrl(config);
    this.apiKey = resolveApiKey(config);
    this.model = process.env.AI_DEV_MODEL || config.models?.model;
  }

  async generate({ agent, goal, rulesText, snapshot, taskMemory, memoryContext, verificationResults }) {
    if (!this.apiKey) {
      throw new Error("Missing API key. Set AI_DEV_API_KEY, OPENAI_API_KEY, or V_API_KEY.");
    }
    if (!this.model) {
      throw new Error("Missing model name for openai-compatible provider.");
    }

    const body = {
      model: this.model,
      messages: [
        {
          role: "system",
          content: [
            "You are one role in an automated software development workflow.",
            "Return only valid JSON. Do not include markdown fences.",
            "Allowed action types: write_file, append_file, read_file, shell.",
            "Use actions only when necessary and keep them small.",
            "You may include memoryUpdates.taskShortTerm, memoryUpdates.taskLongTerm, memoryUpdates.contextSummary, or memoryUpdates.projectLongTerm when facts should be persisted."
          ].join("\n")
        },
        {
          role: "user",
          content: JSON.stringify(
            {
              agent,
              goal,
              rules: rulesText,
              projectSnapshot: snapshot,
              taskMemory,
              memoryContext,
              verificationResults
            },
            null,
            2
          )
        }
      ],
      temperature: 0.2
    };

    const endpoint = `${this.baseUrl.replace(/\/$/, "")}/chat/completions`;
    const response = await fetchWithDiagnostics(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      throw new Error(`Model request failed: ${response.status} ${await response.text()}`);
    }

    const payload = await response.json();
    const content = payload.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error("Model returned an empty response.");
    }
    return parseJsonResponse(content);
  }
}

class OpenAIResponsesProvider {
  constructor(config) {
    this.config = config;
    this.name = "openai";
    this.baseUrl = resolveBaseUrl(config);
    this.apiKey = resolveApiKey(config);
    this.model = process.env.AI_DEV_MODEL || config.models?.model || "gpt-5.2-codex";
    this.reasoningEffort = process.env.AI_DEV_REASONING_EFFORT || config.models?.reasoningEffort || "medium";
  }

  async generate({ agent, goal, rulesText, snapshot, taskMemory, memoryContext, verificationResults }) {
    if (!this.apiKey) {
      throw new Error("Missing API key. Set AI_DEV_API_KEY, OPENAI_API_KEY, or V_API_KEY.");
    }

    const body = {
      model: this.model,
      reasoning: {
        effort: this.reasoningEffort
      },
      instructions: [
        "You are one role in an automated software development workflow.",
        "Return only valid JSON. Do not include markdown fences.",
        "Allowed action types: write_file, append_file, read_file, shell.",
        "Use actions only when necessary and keep them small.",
        "Respect project rules and never request destructive actions unless explicitly required.",
        "You may include memoryUpdates.taskShortTerm, memoryUpdates.taskLongTerm, memoryUpdates.contextSummary, or memoryUpdates.projectLongTerm when facts should be persisted."
      ].join("\n"),
      input: JSON.stringify(
        {
          agent,
          goal,
          rules: rulesText,
          projectSnapshot: snapshot,
          taskMemory,
          memoryContext,
          verificationResults
        },
        null,
        2
      )
    };

    const endpoint = `${this.baseUrl.replace(/\/$/, "")}/responses`;
    const response = await fetchWithDiagnostics(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      throw new Error(`OpenAI Responses request failed: ${response.status} ${await response.text()}`);
    }

    const payload = await response.json();
    const content = extractResponseText(payload);
    if (!content) {
      throw new Error("OpenAI Responses API returned an empty response.");
    }
    return parseJsonResponse(content);
  }
}

function resolveApiKey(config) {
  return process.env.AI_DEV_API_KEY
    || process.env.OPENAI_API_KEY
    || process.env.V_API_KEY
    || config.models?.apiKey;
}

async function fetchWithDiagnostics(endpoint, options) {
  try {
    return await fetch(endpoint, options);
  } catch (error) {
    const cause = error.cause?.message ? ` Cause: ${error.cause.message}` : "";
    throw new Error(`Network request failed for ${endpoint}: ${error.message}.${cause}`);
  }
}

export function resolveModelRuntime(config) {
  return {
    provider: process.env.AI_DEV_PROVIDER || config.models?.provider || "mock",
    model: process.env.AI_DEV_MODEL || config.models?.model || "gpt-5.2-codex",
    baseUrl: resolveBaseUrl(config),
    hasApiKey: Boolean(resolveApiKey(config)),
    apiKeySource: resolveApiKeySource(config),
    reasoningEffort: process.env.AI_DEV_REASONING_EFFORT || config.models?.reasoningEffort || "medium"
  };
}

function resolveBaseUrl(config) {
  return process.env.AI_DEV_BASE_URL
    || process.env.OPENAI_BASE_URL
    || process.env.V_API_BASE_URL
    || config.models?.baseUrl
    || "https://api.openai.com/v1";
}

function resolveApiKeySource(config) {
  if (process.env.AI_DEV_API_KEY) {
    return "AI_DEV_API_KEY";
  }
  if (process.env.OPENAI_API_KEY) {
    return "OPENAI_API_KEY";
  }
  if (process.env.V_API_KEY) {
    return "V_API_KEY";
  }
  if (config.models?.apiKey) {
    return ".ai-dev/local.json";
  }
  return null;
}

function extractResponseText(payload) {
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text;
  }

  const chunks = [];
  for (const item of payload.output || []) {
    for (const content of item.content || []) {
      if (typeof content.text === "string") {
        chunks.push(content.text);
      }
    }
  }
  return chunks.join("\n").trim();
}

function parseJsonResponse(content) {
  try {
    return JSON.parse(content);
  } catch {
    const jsonText = extractFirstJsonObject(content);
    if (!jsonText) {
      throw new Error(`Model response is not JSON: ${truncate(content, 1000)}`);
    }
    return JSON.parse(jsonText);
  }
}

function extractFirstJsonObject(content) {
  const text = String(content || "");
  const start = text.indexOf("{");
  if (start === -1) {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < text.length; index += 1) {
    const char = text[index];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }

    if (char === "\"") {
      inString = !inString;
      continue;
    }

    if (inString) {
      continue;
    }

    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, index + 1);
      }
    }
  }

  return null;
}
