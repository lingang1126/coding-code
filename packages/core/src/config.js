import path from "node:path";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { ensureDir } from "./utils.js";

const DEFAULT_CONFIG = {
  project: {
    name: "coding-code",
    type: "generic"
  },
  models: {
    provider: "openai",
    model: "gpt-5.2-codex",
    reasoningEffort: "medium"
  },
  execution: {
    maxRounds: 3,
    commandTimeoutSeconds: 120,
    allowModelProjectWrites: false,
    allowShellActions: false
  },
  verification: {
    required: []
  },
  memory: {
    summarizeAfterSteps: 3,
    maxContextChars: 60000
  }
};

export async function loadConfig(root) {
  const yamlPath = path.join(root, ".ai-dev", "config.yaml");
  const jsonPath = path.join(root, ".ai-dev", "config.json");
  const localJsonPath = path.join(root, ".ai-dev", "local.json");
  const localYamlPath = path.join(root, ".ai-dev", "local.yaml");

  let config = structuredClone(DEFAULT_CONFIG);
  if (existsSync(jsonPath)) {
    const parsed = JSON.parse(await readFile(jsonPath, "utf8"));
    config = mergeConfig(config, parsed);
  } else if (existsSync(yamlPath)) {
    const parsed = parseSimpleYaml(await readFile(yamlPath, "utf8"));
    config = mergeConfig(config, parsed);
  }

  if (existsSync(localJsonPath)) {
    const parsed = JSON.parse(await readFile(localJsonPath, "utf8"));
    config = mergeConfig(config, parsed);
  } else if (existsSync(localYamlPath)) {
    const parsed = parseSimpleYaml(await readFile(localYamlPath, "utf8"));
    config = mergeConfig(config, parsed);
  }

  return config;
}

export async function loadLocalConfig(root) {
  const localJsonPath = path.join(root, ".ai-dev", "local.json");
  if (!existsSync(localJsonPath)) {
    return {};
  }
  return JSON.parse(await readFile(localJsonPath, "utf8"));
}

export async function saveLocalConfig(root, localConfig) {
  const localJsonPath = path.join(root, ".ai-dev", "local.json");
  await ensureDir(path.dirname(localJsonPath));
  await writeFile(localJsonPath, `${JSON.stringify(localConfig, null, 2)}\n`, "utf8");
  return localConfig;
}

export function maskConfigSecrets(config) {
  const masked = structuredClone(config || {});
  if (masked.models?.apiKey) {
    masked.models.apiKey = maskSecret(masked.models.apiKey);
  }
  return masked;
}

export function maskSecret(value) {
  const text = String(value || "");
  if (!text) {
    return "";
  }
  if (text.length <= 8) {
    return "********";
  }
  return `${text.slice(0, 4)}...${text.slice(-4)}`;
}

function mergeConfig(base, override) {
  const result = structuredClone(base);
  deepMerge(result, override || {});
  return result;
}

function deepMerge(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      target[key] = target[key] || {};
      deepMerge(target[key], value);
    } else {
      target[key] = value;
    }
  }
}

function parseSimpleYaml(content) {
  const root = {};
  const stack = [{ indent: -1, value: root, parent: null, key: null }];

  for (const rawLine of content.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trimStart().startsWith("#")) {
      continue;
    }

    const indent = rawLine.match(/^ */)?.[0].length || 0;
    const line = rawLine.trim();

    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }

    const current = stack[stack.length - 1];
    const parent = current.value;

    if (line.startsWith("- ")) {
      if (!Array.isArray(current.value)) {
        if (!current.parent || !current.key) {
          throw new Error(`Unsupported yaml array item: ${rawLine}`);
        }
        current.parent[current.key] = [];
        current.value = current.parent[current.key];
      }
      current.value.push(parseScalar(line.slice(2).trim()));
      continue;
    }

    const match = line.match(/^([^:]+):(.*)$/);
    if (!match) {
      throw new Error(`Unsupported yaml line: ${rawLine}`);
    }

    const key = match[1].trim();
    const rawValue = match[2].trim();

    if (!rawValue) {
      parent[key] = {};
      stack.push({ indent, value: parent[key], parent, key });
    } else {
      parent[key] = parseScalar(rawValue);
    }
  }

  return root;
}

function parseScalar(value) {
  if (value === "[]") {
    return [];
  }
  if (value === "{}") {
    return {};
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  if (/^-?\d+(\.\d+)?$/.test(value)) {
    return Number(value);
  }
  return value.replace(/^["']|["']$/g, "");
}
