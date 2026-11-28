# agy — 在 Claude Code 中使用 Google Antigravity

[English](README.md) · [简体中文](README.zh-CN.md)

在 Claude Code 里把 **agy 命令行**（Google Antigravity）当作第二个模型来用：为手头的任务要一份独立方案、做代码审查、查资料并给出来源、委托它改代码，或者把整个会话交接给 agy 接着做。每次运行都受一个权限级别约束，插件通过 agy 自己的配置来落实这个级别。

> **非官方插件。** 这是社区插件，与 Google、Anthropic 均无关联。它起初 fork 自 [alieuidsh/claude-agy-plugin](https://github.com/alieuidsh/claude-agy-plugin)。

## 能做什么

| 命令 | 用途 | 默认级别 |
|---|---|---|
| `/agy:ask` | 一问一答 | 只读 |
| `/agy:plan` | 为当前任务出一份独立方案，并和 Claude 的方案对比 | 只读 |
| `/agy:research` | 借助网页搜索调研，回答附来源 | 只读 |
| `/agy:review` | 审查未提交的改动，或用 `--base <ref>` 审查一个分支 | 只读 |
| `/agy:adversarial-review` | 质疑设计、假设和失败场景 | 只读 |
| `/agy:rescue` | 委托 agy 动手改，它会修改工作区里的文件 | 写入 |
| `/agy:transfer` | 把当前工作转到交互式 agy 会话里继续 | 第一轮只读 |
| `/agy:status` `/agy:result` `/agy:cancel` | 管理后台任务 | — |
| `/agy:models` `/agy:model` | 查看账号可用的模型；设置默认模型 | — |
| `/agy:setup` `/agy:install` `/agy:update` `/agy:cleanup` | 健康检查、安装、更新、清理旧的 agy 对话 | — |

调用 agy 的命令都支持这些参数：
- 权限级别：`--read`、`--write`、`--auto`；
- 模型：`--model <slug|label|别名>`、`--effort <low|medium|high|xhigh|max>`；
- 会话：`--resume [id]` 接着之前的 agy 对话，`--background` 后台运行，`--timeout <秒>` 设超时；
- 敏感文件：`--allow-sensitive`、`--protect-sensitive`。

## 环境要求

- 支持插件的 Claude Code。
- Node.js 18.18 或更高版本。插件没有任何依赖。
- agy 命令行 1.5.7 或更高版本，并且已登录。`/agy:install` 征得同意后运行 Google 的官方安装脚本；装好后在终端里运行一次 `agy` 完成登录。
- agy 的终端沙箱。agy 运行时要执行终端命令、或者使用自动级时需要它。支持的环境：打了 2026 年 8 月更新的 Windows 11 24H2 及以上、macOS，以及不在受限容器里的 Linux。`/agy:setup --probe` 会用一次真实运行来确认。

## 安装

```text
/plugin marketplace add NathanIceSea/claude-agy-plugin
/plugin install agy@agy-cc
/reload-plugins
/agy:setup
```

如果 `/reload-plugins` 之后还看不到命令，就重启 Claude Code。

## 权限级别

每次运行都会生成一份配置，通过 agy 的 `--settings` 传入。这份配置只对这一次运行生效，不会保存。同样的规则也会写在提示词的最前面告诉 agy。

| | 只读 | 写入 | 自动 |
|---|---|---|---|
| 改文件 | 不允许 | 只能改工作区内的文件；不能写 `.git` | 由 agy 判断；不能写 `.git` |
| 终端命令 | 在沙箱里运行，工作区对命令只读 | 在沙箱里运行 | 由 agy 判断 |
| 被拦的命令 | 一切写入操作 | Git 的 commit/push/pull/fetch/reset/checkout/switch/rebase/merge/cherry-pick/revert/stash/tag/clean/branch，各类发布命令，`gh` | 同写入级 |
| 网页、浏览器 | 允许 | 允许 | 允许 |
| MCP | 禁止 | 禁止 | 允许 |
| 敏感文件 | 禁读（`--allow-sensitive` 放开） | 可读（`--protect-sensitive` 禁读） | 可读（`--protect-sensitive` 禁读） |

版本控制和远端操作始终留给你和 Claude 来做。`--auto` 要慎用：它依赖 agy 自己的安全判断，可能写到工作区外面，还能调用你配置的 MCP 服务器。

**敏感文件按文件名识别**，包括：
- `.env` 和 `.env.*`，`.env.example` 这类示例文件除外；
- `*.pem`、`*.key`、`*.p12`、`*.pfx`；
- SSH 私钥。

agy 的规则既不接受通配符，也不接受相对路径，所以插件会把每个命中的文件逐个写成一条绝对路径规则。要增删文件名模式，编辑 `~/.agy-cc/config.json`：

```json
{ "sensitive": { "add": ["*.secret"], "remove": ["*.key"], "exclude": [".env.ci"] } }
```

## 模型

`/agy:models` 列出你的账号能用的模型。`--model` 接受三种写法：
- **slug**，例如 `gemini-4-hydrogen-high`；
- **label**，例如 `"Gemini 4 Hydrogen (High)"`；
- **家族别名**：`hydrogen`、`neon`、`carbon`、`flash`、`pro`、`orchestrator`、`sonnet`、`opus`、`gpt-oss`。别名会取你账号上最新的那个家族。

以档位结尾的 slug 已经定了思考强度；同时给了 `--effort` 的话，插件会换成对应的档位。不指定 `--model` 时，使用 agy 自己的默认模型；用 `/agy:model` 设过默认模型的，则以设定的为准。

## 任务与对话

**超时与后台运行：** 前台运行最多 9 分钟，因为 Claude Code 单条命令的上限是 10 分钟。耗时长的工作用 `--background`，之后用 `/agy:status <id>` 查看进度（加 `--wait` 可以等它结束），用 `/agy:result <id>` 取回答。

**续接对话：** 每次运行都是一个 agy 对话。`--resume` 默认接着这个工作区最近的一次对话，也可以指定对话 ID 或任务 ID。续接时，每一轮都会重新发送会话权限说明。

**清理：** 每个对话在 agy 的历史里大约占 0.5 MB。`/agy:cleanup` 会删除插件自己建立的、超过一周的对话。

## 隐私

agy 读到的内容都会发给 Google，包括提示词、代码、diff，以及 `/agy:transfer` 时那份 Claude Code 会话记录的副本。不要把不能交给第三方的内容交给它处理。

## 常见问题

- **没有回答，并且提示 "blocked by policy"**：某个工具调用需要批准，但非交互模式下没人能批准，agy 就会中止这一轮。插件会自动续接一次；仍然失败的话，结果末尾的 `[agy]` 说明行会写明被拦的是哪类操作。
- **报 "sandbox configuration error"**：说明 agy 遇到了一条它无法使用的权限规则。插件只生成不带通配符的绝对路径，遇到这种情况请连同任务 ID 一起反馈。
- **只读运行里测试命令报 EPERM 或"访问被拒绝"**：测试碰到了被禁读的敏感文件。如果可以接受，加 `--allow-sensitive`；或者直接运行具体的测试文件。
- **命令访问上级目录时报 EPERM**：Windows 沙箱无法查看用户目录下的某些文件夹（例如 `AppData`）。把项目放到别的位置即可。
- **Windows 上偶尔报 "empty conversation id"**：这是 agy 的已知问题，插件会自动重试两次。

## 开发

```text
npm test                      # 用假 agy 跑单元测试和端到端测试，不消耗额度
AGY_SMOKE=1 npm run smoke     # 用真实的 agy 跑冒烟测试，会消耗额度
```

设计说明见 [docs/design.zh-CN.md](docs/design.zh-CN.md)。

## 许可证

MIT，见 [LICENSE](LICENSE)。
