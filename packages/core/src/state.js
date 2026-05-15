import path from "node:path";
import { readJsonIfExists, writeJson, ensureDir, nowIso } from "./utils.js";

export class StateStore {
  constructor(root) {
    this.root = root;
    this.stateDir = path.join(root, ".ai-dev", "state");
    this.tasksFile = path.join(this.stateDir, "tasks.json");
  }

  async init() {
    await ensureDir(this.stateDir);
    const current = await readJsonIfExists(this.tasksFile, null);
    if (!current) {
      await writeJson(this.tasksFile, { tasks: [] });
    }
  }

  async listTasks() {
    const db = await this.#read();
    return db.tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getTask(taskId) {
    const db = await this.#read();
    return db.tasks.find((task) => task.id === taskId) || null;
  }

  async upsertTask(task) {
    const db = await this.#read();
    const index = db.tasks.findIndex((item) => item.id === task.id);
    const nextTask = {
      ...task,
      updatedAt: nowIso()
    };
    if (index === -1) {
      db.tasks.push(nextTask);
    } else {
      db.tasks[index] = nextTask;
    }
    await writeJson(this.tasksFile, db);
    return nextTask;
  }

  async #read() {
    await this.init();
    return readJsonIfExists(this.tasksFile, { tasks: [] });
  }
}
