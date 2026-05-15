# AI 驱动自动化开发工具设计草案

## 1. 产品定位

目标是开发一个面向软件研发流程的多 Agent 自动化开发工具。它不是单次问答助手，而是一个可配置、可循环执行、可验证、可沉淀规范的开发执行系统。

核心问题：

- 多个需求不能只靠一次次临时对话推进，需要有任务拆解、角色分工和状态管理。
- 团队规范、代码风格、工程约束不能每次重新口述，需要固定成可复用规则。
- 长时间运行时需要自动验证、错误恢复、上下文压缩和过程记录，避免 Agent 遗忘、跑偏或重复工作。
- 最终产物应落到代码、测试、文档、提交记录和可审计执行轨迹上。

## 2. 建议技术选型

### 2.1 总体原则

- 先做本地优先的开发工具，降低部署和权限复杂度。
- 编排逻辑自研，模型调用和工具执行抽象成适配器，避免被单一 Agent 框架锁死。
- 所有 Agent 行为都要有状态、日志和产物记录，不能只依赖模型上下文。
- 验证流程必须成为一等能力，包括测试、lint、类型检查、构建、浏览器检查和自定义脚本。

### 2.2 推荐栈

| 模块 | 推荐技术 | 原因 |
| --- | --- | --- |
| CLI / 本地服务 | Node.js + TypeScript | 适合做开发者工具、文件监听、进程管理和前端复用类型 |
| 前端界面 | React + Vite + TypeScript | 快速构建任务面板、Agent 状态、日志流和配置编辑器 |
| 桌面壳可选 | Tauri | 后期需要桌面应用时体积小，权限模型清晰 |
| 后端 API | Fastify / Hono | 轻量，适合本地 HTTP API 和事件流 |
| Agent 编排 | 自研状态机 + 适配器层 | 保留对 OpenAI、Claude、本地模型和工具调用的切换能力 |
| 状态机 | XState 或自研简化状态机 | 任务生命周期清晰，可恢复、可观测 |
| 数据库 | SQLite + Drizzle ORM | 本地优先、迁移简单，适合任务、日志、上下文和规则存储 |
| 向量检索 | LanceDB / SQLite vec 扩展 | 存储规范、项目知识、历史总结和代码索引 |
| 沙箱执行 | 本地进程 + 权限策略，后期接 Docker | MVP 简单可控，复杂项目再引入容器隔离 |
| 代码搜索 | ripgrep + AST parser | 普通搜索用 rg，重构和结构化分析用 AST |
| Git 集成 | simple-git / 原生命令封装 | 记录变更、生成 diff、回滚指定任务变更 |
| 浏览器验证 | Playwright | 前端自动验证、截图、交互检查 |

### 2.3 不建议一开始采用

- 直接深度绑定 LangChain / AutoGen / CrewAI 作为核心编排层。它们适合原型，但长期产品需要更强的状态控制、权限控制和可恢复执行。
- 一开始就做复杂云端多租户。当前核心风险在 Agent 执行质量和工程闭环，先本地跑通。
- 只做聊天 UI。聊天可以是入口，但任务执行需要结构化流程和可审计状态。

## 3. 基础架构

```text
User / CLI / Web UI
        |
        v
Task Manager
        |
        v
Planner Agent ---- Rules Engine ---- Project Memory
        |
        v
Agent Orchestrator
        |
        +--> Explorer Agent
        +--> Implementer Agent
        +--> Reviewer Agent
        +--> Tester Agent
        +--> Documenter Agent
        |
        v
Tool Runtime
        |
        +--> File System
        +--> Shell
        +--> Git
        +--> Browser
        +--> Test Runner
        +--> Package Manager
        |
        v
Verification Gate
        |
        v
Result Report / Commit / Artifacts
```

关键设计：

- Task Manager 负责需求、任务状态、执行轮次、失败重试和暂停恢复。
- Rules Engine 负责加载全局规范、项目规范、任务规范和临时约束。
- Project Memory 保存项目摘要、目录结构、关键约定、历史决策和已验证知识。
- Agent Orchestrator 负责多 Agent 分工、并发执行、结果合并和冲突处理。
- Tool Runtime 封装文件、终端、Git、浏览器、测试等能力，并统一做权限控制。
- Verification Gate 决定当前任务是否完成，失败时生成下一轮修复任务。

## 4. Agent 角色设计

### 4.1 Planner Agent

职责：

- 理解用户需求。
- 读取项目规则和当前项目状态。
- 拆分任务，判断依赖关系。
- 制定执行计划和验收标准。

输出：

- 任务说明。
- 子任务列表。
- 需要读取的文件范围。
- 验证命令。
- 风险点和回滚策略。

### 4.2 Explorer Agent

职责：

- 只读分析代码库。
- 找出相关模块、接口、数据结构、测试位置和已有实现模式。
- 产出可引用的代码上下文。

约束：

- 默认不能改文件。
- 必须给出文件路径和关键行号。
- 结论要区分“代码事实”和“推测”。

### 4.3 Implementer Agent

职责：

- 根据计划修改代码。
- 遵守项目规范和已有风格。
- 尽量小范围改动。

约束：

- 修改前读取相关上下文。
- 不覆盖用户未确认的无关改动。
- 每轮修改后产出变更摘要。

### 4.4 Reviewer Agent

职责：

- 从代码审查角度检查问题。
- 重点看缺陷、回归风险、安全问题、边界条件和测试缺口。

输出：

- 按严重程度排序的问题列表。
- 可执行修复建议。
- 是否阻塞进入验证阶段。

### 4.5 Tester Agent

职责：

- 选择并运行验证命令。
- 分析失败日志。
- 判断是代码问题、测试问题、环境问题还是依赖问题。

输出：

- 验证结果。
- 失败原因。
- 下一轮修复建议。

### 4.6 Documenter Agent

职责：

- 更新 README、开发文档、接口说明和变更记录。
- 把稳定下来的规则沉淀到规则文件。

## 5. 规则和规范系统

建议把规则分层管理：

```text
.ai-dev/
  rules/
    global.md
    coding-style.md
    frontend.md
    backend.md
    testing.md
    git.md
  projects/
    summary.md
    architecture.md
    conventions.md
  agents/
    planner.md
    explorer.md
    implementer.md
    reviewer.md
    tester.md
  workflows/
    feature.yaml
    bugfix.yaml
    refactor.yaml
```

规则优先级：

1. 系统安全规则。
2. 用户本次明确要求。
3. 项目级规则。
4. Agent 角色规则。
5. 通用编码规范。
6. 模型默认偏好。

规则文件应支持：

- include 引用。
- 按项目类型加载。
- 按任务类型加载。
- 禁止事项。
- 必须验证的命令。
- 允许和禁止的工具权限。

## 6. 自动循环流程

基础闭环：

```text
需求输入
  -> 任务澄清
  -> 读取规则
  -> 生成计划
  -> 探索代码
  -> 实现修改
  -> 自审
  -> 自动验证
  -> 失败分析
  -> 修复重试
  -> 通过验收
  -> 生成报告
```

推荐任务状态：

- `created`：任务已创建。
- `planning`：正在规划。
- `exploring`：正在读取和分析代码。
- `implementing`：正在修改。
- `reviewing`：正在审查。
- `verifying`：正在验证。
- `repairing`：验证失败后修复。
- `blocked`：缺少信息、权限或环境。
- `completed`：通过验收。
- `failed`：超过重试上限或出现不可恢复错误。

循环控制参数：

- 最大轮次：默认 3 到 5 轮。
- 每轮最大工具调用数。
- 每轮最大执行时间。
- 验证失败是否允许自动修复。
- 是否允许安装依赖。
- 是否允许修改测试。
- 是否允许执行破坏性命令。

完成条件：

- 代码变更完成。
- 必要测试通过。
- lint / typecheck / build 通过。
- 审查没有阻塞问题。
- 文档或规则已按需更新。
- 最终报告包含改动、验证和剩余风险。

## 7. 上下文压缩和记忆机制

长任务不能把所有内容一直塞进模型上下文，需要把上下文分成四类：

### 7.1 短期上下文

当前轮次需要的需求、计划、相关文件片段、错误日志和正在修改的 diff。

### 7.2 任务记忆

任务级持久摘要，包括：

- 用户目标。
- 已尝试方案。
- 已修改文件。
- 验证命令和结果。
- 当前阻塞点。
- 下轮要做什么。

### 7.3 项目记忆

长期项目知识，包括：

- 技术栈。
- 目录结构。
- 领域模型。
- API 约定。
- 测试策略。
- 代码风格。
- 常见坑点。

### 7.4 规则记忆

稳定规范需要写入规则文件，而不是只写入摘要。例如：

- 禁止改动某些目录。
- 新接口必须加测试。
- 前端页面必须用既有组件库。
- 提交前必须跑指定命令。

压缩触发条件：

- 上下文超过阈值。
- 完成一个子任务。
- 验证失败进入下一轮。
- Agent 切换。
- 用户中途追加要求。

压缩输出格式：

```yaml
goal: 当前任务目标
constraints: 仍然有效的约束
completed:
  - 已完成事项
changed_files:
  - path: 文件路径
    summary: 修改摘要
verification:
  - command: 验证命令
    result: pass/fail
open_issues:
  - 未解决问题
next_step: 下一步
```

## 8. 权限和安全模型

工具调用应分级：

- `read`：读取文件、搜索、查看 Git 状态。
- `write`：修改项目文件。
- `execute-safe`：运行测试、lint、构建。
- `execute-risky`：安装依赖、启动服务、访问网络。
- `destructive`：删除文件、重置 Git、清理数据库。

默认策略：

- 读操作自动允许。
- 项目内写操作允许，但必须记录 diff。
- 安全执行命令允许，但要有超时。
- 网络、依赖安装、跨目录写入需要用户确认。
- 破坏性命令必须显式确认，并提供回滚方案。

## 9. 数据模型草案

核心表：

- `tasks`：任务主表，保存目标、状态、优先级、创建时间、完成时间。
- `task_steps`：计划步骤和执行状态。
- `agent_runs`：每个 Agent 的运行记录。
- `tool_calls`：工具调用参数、结果、耗时和退出码。
- `artifacts`：生成的文件、报告、截图、日志。
- `rules`：规则文件索引、作用域和版本。
- `memories`：任务记忆和项目记忆。
- `verifications`：验证命令、结果和失败摘要。

关键字段：

```text
tasks(id, title, description, status, max_rounds, current_round, created_at, updated_at)
task_steps(id, task_id, title, status, owner_agent, depends_on, result_summary)
agent_runs(id, task_id, agent_type, status, input_summary, output_summary, token_usage)
tool_calls(id, agent_run_id, tool_name, args_json, exit_code, stdout_ref, stderr_ref)
memories(id, scope, key, content, embedding_id, updated_at)
verifications(id, task_id, command, status, output_summary, created_at)
```

## 10. 配置文件草案

建议项目根目录使用：

```yaml
# .ai-dev/config.yaml
project:
  name: coding-code
  type: generic

models:
  planner: gpt-5.5
  explorer: gpt-5.4-mini
  implementer: gpt-5.5
  reviewer: gpt-5.5
  tester: gpt-5.4-mini

execution:
  max_rounds: 4
  command_timeout_seconds: 120
  allow_network: false
  allow_dependency_install: false
  require_confirmation_for_destructive: true

verification:
  required:
    - typecheck
    - test
  optional:
    - lint
    - build

memory:
  summarize_after_steps: 3
  max_context_tokens: 120000
  vector_store: lancedb
```

## 11. MVP 开发路线

### 阶段 1：本地 CLI 闭环

目标：能用命令创建任务、执行规划、修改代码、跑验证、输出报告。

范围：

- CLI：`ai-dev run "需求描述"`。
- 规则加载：读取 `.ai-dev/rules`。
- 单任务状态机。
- Planner、Explorer、Implementer、Tester 四类 Agent。
- 文件读写、shell、Git diff 工具。
- SQLite 记录任务和工具调用。
- 最终生成 `task-report.md`。

验收：

- 能在一个真实小项目中完成 bugfix。
- 失败后能自动进入最多 3 轮修复。
- 中断后能从数据库恢复任务状态。

### 阶段 2：Web UI 和多 Agent 并发

目标：可视化任务、日志、Agent 状态和验证结果。

范围：

- 任务列表和详情页。
- 实时日志流。
- Agent 并发执行和结果合并。
- 规则编辑器。
- 变更 diff 预览。
- 手动批准高风险工具调用。

验收：

- 用户可以在 UI 中创建、暂停、恢复、终止任务。
- 可以查看每个 Agent 的输入摘要、输出摘要和工具调用记录。

### 阶段 3：项目记忆和上下文治理

目标：让工具能长期理解项目，而不是每次重新扫描。

范围：

- 项目摘要生成。
- 代码索引。
- 历史任务检索。
- 上下文压缩策略。
- 规则沉淀建议。

验收：

- 新任务能自动引用项目约定。
- 长任务可以多轮运行而不丢失关键约束。

### 阶段 4：高级验证和发布工作流

目标：覆盖更完整的开发交付流程。

范围：

- Playwright 页面验证。
- PR 描述生成。
- changelog 生成。
- 测试覆盖率分析。
- Docker 沙箱。
- CI 集成。

## 12. 第一版目录建议

```text
.
├── packages/
│   ├── cli/
│   ├── core/
│   ├── agents/
│   ├── tools/
│   ├── memory/
│   ├── ui/
│   └── shared/
├── .ai-dev/
│   ├── config.yaml
│   ├── rules/
│   ├── agents/
│   └── workflows/
├── docs/
│   ├── architecture.md
│   ├── agent-workflow.md
│   └── verification.md
└── DEVELOPMENT.md
```

模块边界：

- `core`：任务状态机、编排器、权限策略、事件总线。
- `agents`：Agent prompt、角色定义、模型适配器。
- `tools`：文件、shell、Git、浏览器、测试工具。
- `memory`：摘要、向量索引、项目知识库。
- `cli`：命令行入口。
- `ui`：Web 管理界面。
- `shared`：共享类型、协议、配置 schema。

## 13. 关键风险和应对

| 风险 | 应对 |
| --- | --- |
| Agent 长时间运行跑偏 | 状态机、验收标准、轮次上限、上下文摘要 |
| 误改用户代码 | Git diff 记录、修改范围限制、危险操作确认 |
| 验证结果不可靠 | 强制配置验证命令，失败日志结构化分析 |
| 多 Agent 输出冲突 | 子任务写入范围隔离，合并前 review |
| 规则越来越乱 | 规则分层、优先级、版本记录和定期整理 |
| 框架锁定 | 编排层自研，模型和工具使用适配器 |
| 成本失控 | 小模型做探索和日志分析，大模型做规划、实现和审查 |

## 14. 下一步建议

优先实现一个小而完整的闭环：

1. 初始化 TypeScript monorepo。
2. 定义任务、Agent、工具调用和验证结果的 TypeScript 类型。
3. 实现 `.ai-dev/config.yaml` 读取和规则加载。
4. 实现 CLI 命令：创建任务、执行任务、查看任务状态。
5. 接入一个模型 Provider。
6. 实现文件读取、文件修改、shell 执行和 Git diff。
7. 实现单任务自动循环：计划、执行、验证、失败修复、报告。

第一版不要追求 Agent 数量多，而要先把任务状态、验证闭环和上下文压缩做稳。等单任务闭环可靠之后，再扩展并发 Agent 和 Web UI。

## 15. 当前原型状态

已实现一个本地 CLI 原型：

- 命令入口：`npm run ai -- <command>`。
- 任务执行：`run` 命令创建任务并执行规划、探索、实现、审查、验证、报告流程。
- 状态持久化：任务状态写入 `.ai-dev/state/tasks.json`。
- 规则加载：读取 `.ai-dev/rules/*.md` 和 `.ai-dev/agents/*.md`。
- Agent 角色：已具备 planner、explorer、implementer、reviewer、tester 的基础流转。
- 模型适配：默认 `openai` provider，模型为 OpenAI Codex `gpt-5.2-codex`，使用 Responses API；另保留 `mock` 和 `openai-compatible` provider。
- 工具执行：支持文件 action、shell action 和验证命令；项目写入和模型 shell 默认关闭。
- 验证闭环：默认执行 `npm run check`，失败时可进入下一轮修复，直到达到最大轮次。
- 报告产物：每个任务生成 `.ai-dev/artifacts/<task-id>/task-report.md`。
- 长期运行入口：`npm run ai -- workbench` 启动类似 Codex CLI 的交互 shell。
- 本地 Web 控制台：默认监听 `http://127.0.0.1:4317`，提供任务列表、任务详情、实时事件、配置、规则和新建任务入口。
- API：已提供 `/api/health`、`/api/config`、`/api/tasks`、`/api/tasks/:id`、`/api/tasks/:id/report`、`/api/events`。
- 项目归属：按项目真实路径生成稳定 `projectId`，同一路径启动的任务归属于同一项目。
- 项目长期记忆：`.ai-dev/memory/projects/<project-id>/long-term-memory.md`，任务运行前会读取并注入 Agent 上下文，任务结束后会追加任务结果。
- 任务记忆：每个随机 taskId 对应 `.ai-dev/artifacts/<task-id>/memory/`，包含短期记忆、长期记忆、上下文摘要和项目记忆快照。
- 模型记忆更新：真实模型输出可包含 `memoryUpdates.taskShortTerm`、`memoryUpdates.taskLongTerm`、`memoryUpdates.contextSummary`、`memoryUpdates.projectLongTerm`，运行时会写入对应记忆文件。
- 本地私有模型配置：`.ai-dev/local.json` 可覆盖 provider、model、baseUrl、apiKey、reasoningEffort，并被 git 忽略。
- 语义入口：Workbench shell 和 Web Assistant 支持自动判断“启动任务”或“项目讨论”；不确定时默认进入讨论，避免误改代码。

当前原型刻意没有引入外部依赖，也没有使用 SQLite、Web UI、并发 Agent 和完整 JSON Schema 校验。这些应作为下一阶段演进，而不是混入第一版闭环。无 API Key 的本地自测可以通过 `--provider mock` 运行。
