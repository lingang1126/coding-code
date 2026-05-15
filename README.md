# coding-code

一个 AI 驱动自动化开发工具原型。当前版本先实现本地 CLI 闭环：读取规则、创建任务、多 Agent 角色流转、执行验证、持久化状态并生成报告。

## 文档

- [开发设计草案](./DEVELOPMENT.md)

## 快速开始

```bash
npm run ai -- run "实现一个需求或修复一个问题"
```

常用命令：

```bash
npm run ai -- init
npm run ai -- workbench
npm run ai -- tasks
npm run ai -- status <task-id>
npm run ai -- report <task-id>
npm run check
```

`workbench` 会同时启动一个长期运行的本地 shell 和一个 Web 控制台，默认地址：

```text
http://127.0.0.1:4317
```

Workbench shell 支持：

```text
help
run <goal>
run --mock <goal>
tasks
status <task-id>
report <task-id>
url
exit
```

默认使用 OpenAI Codex 模型 `gpt-5.2-codex`，通过 OpenAI Responses API 调用。任务状态保存在 `.ai-dev/state/`，任务报告和产物保存在 `.ai-dev/artifacts/`。

## 记忆机制

任务会按当前项目根路径归属到同一个项目，项目 ID 由项目真实路径稳定生成。项目长期记忆保存在：

```text
.ai-dev/memory/projects/<project-id>/long-term-memory.md
```

每个任务会创建随机 taskId 的任务文件夹：

```text
.ai-dev/artifacts/<task-id>/
```

任务记忆文件位于：

```text
.ai-dev/artifacts/<task-id>/memory/short-term-memory.md
.ai-dev/artifacts/<task-id>/memory/long-term-memory.md
.ai-dev/artifacts/<task-id>/memory/context-summary.md
.ai-dev/artifacts/<task-id>/memory/project-memory-snapshot.md
```

任务开始前会读取项目长期记忆和任务记忆上下文，运行过程中会持续刷新任务短期记忆和上下文摘要，任务结束后会把任务结果追加到项目长期记忆。

运行真实模型前需要设置：

```bash
AI_DEV_API_KEY=... \
npm run ai -- run "你的需求"
```

也兼容以下环境变量名：

```bash
OPENAI_API_KEY=...
V_API_KEY=...
```

如果你的 API 地址不是 `https://api.openai.com/v1`，可以用任意一种方式配置：

```bash
export V_API_BASE_URL="https://你的代理或兼容服务/v1"
```

或者在 workbench shell 里设置：

```text
config set baseUrl https://你的代理或兼容服务/v1
config set apiKey 你的_key
config set model gpt-5.2-codex
```

这些本地私有设置会写入 `.ai-dev/local.json`，该文件已被 `.gitignore` 忽略。模板见 `.ai-dev/local.example.json`。

Workbench 支持语义输入：

```text
开始实现一个任务      # 自动创建任务并走 Agent 编排
讨论一下项目结构      # 普通项目讨论，不启动任务
```

如需离线验证原型流程，可以显式使用 mock provider：

```bash
npm run ai -- run "验证原型闭环" --provider mock
```

项目写入默认关闭。如要允许模型写项目文件，需要显式开启 `.ai-dev/config.yaml` 中的 `execution.allowModelProjectWrites`。
