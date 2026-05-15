import path from "node:path";
import { readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { truncate } from "./utils.js";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".ai-dev/state",
  ".ai-dev/artifacts",
  ".ai-dev/memory"
]);

const PREVIEW_FILES = new Set([
  "package.json",
  "README.md",
  "DEVELOPMENT.md",
  "tsconfig.json",
  "vite.config.ts",
  "next.config.js"
]);

const IGNORED_FILES = new Set([
  ".ai-dev/local.json",
  ".ai-dev/local.yaml"
]);

export async function collectProjectSnapshot(root) {
  const files = [];
  await walk(root, root, files);

  const previews = [];
  for (const relativePath of files.filter((file) => PREVIEW_FILES.has(path.basename(file))).slice(0, 12)) {
    const fullPath = path.join(root, relativePath);
    if (!existsSync(fullPath)) {
      continue;
    }
    previews.push({
      path: relativePath,
      content: truncate(await readFile(fullPath, "utf8"), 3000)
    });
  }

  return {
    fileCount: files.length,
    files: files.slice(0, 300),
    previews
  };
}

async function walk(root, dir, files) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relativePath = path.relative(root, fullPath);

    if (entry.isDirectory()) {
      if (shouldIgnoreDir(relativePath)) {
        continue;
      }
      await walk(root, fullPath, files);
      continue;
    }

    if (entry.isFile()) {
      if (IGNORED_FILES.has(relativePath)) {
        continue;
      }
      files.push(relativePath);
    }
  }
}

function shouldIgnoreDir(relativePath) {
  if (IGNORED_DIRS.has(relativePath)) {
    return true;
  }
  return [...IGNORED_DIRS].some((ignored) => relativePath.startsWith(`${ignored}${path.sep}`));
}
