import path from "node:path";
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";

export async function loadRules(root) {
  const ruleDir = path.join(root, ".ai-dev", "rules");
  const agentDir = path.join(root, ".ai-dev", "agents");
  const rules = [];

  for (const dir of [ruleDir, agentDir]) {
    if (!existsSync(dir)) {
      continue;
    }

    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) {
        continue;
      }
      const filePath = path.join(dir, entry.name);
      rules.push({
        name: entry.name,
        scope: path.basename(dir),
        path: path.relative(root, filePath),
        content: await readFile(filePath, "utf8")
      });
    }
  }

  return rules.sort((a, b) => a.path.localeCompare(b.path));
}

export function renderRulesForPrompt(rules) {
  if (!rules.length) {
    return "No project rules found.";
  }

  return rules
    .map((rule) => `## ${rule.path}\n${rule.content.trim()}`)
    .join("\n\n");
}
