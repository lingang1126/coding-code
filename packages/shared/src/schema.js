export const TASK_STATUS = Object.freeze({
  CREATED: "created",
  PLANNING: "planning",
  EXPLORING: "exploring",
  IMPLEMENTING: "implementing",
  REVIEWING: "reviewing",
  VERIFYING: "verifying",
  REPAIRING: "repairing",
  BLOCKED: "blocked",
  COMPLETED: "completed",
  FAILED: "failed"
});

export const AGENT_TYPES = Object.freeze({
  PLANNER: "planner",
  EXPLORER: "explorer",
  IMPLEMENTER: "implementer",
  REVIEWER: "reviewer",
  TESTER: "tester",
  DOCUMENTER: "documenter"
});

export const TOOL_PERMISSION = Object.freeze({
  READ: "read",
  WRITE: "write",
  EXECUTE_SAFE: "execute-safe",
  EXECUTE_RISKY: "execute-risky",
  DESTRUCTIVE: "destructive"
});
