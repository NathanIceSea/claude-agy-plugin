# cc-agy: 在 Claude Code 中使用 Google Antigravity

[English](README.md) · [简体中文](README.zh-CN.md)

在 Claude Code 里把 **agy 命令行**（Google Antigravity）当作第二个模型来用：为手头的任务要一份独立方案、做代码审查、查资料并给出来源、委托它改代码，或者把整个工作交接给 agy 接着做。

> **非官方插件。** 这是社区插件，与 Google、Anthropic 均无关联。它起初 fork 自 [alieuidsh/claude-agy-plugin](https://github.com/alieuidsh/claude-agy-plugin)。

## 工作方式

你在 Claude Code 里运行一条 `/agy:*` 命令，插件就让 agy 以无头模式完成一个**任务**：agy 读代码，按需运行命令或上网查资料，给出回答后退出；回答回到 Claude，由 Claude 转述或接着处理。插件从不打开交互式的 agy。

每个任务都在一个**权限级别**（下文简称级别）下运行，只读级、写入级或自动级，它决定 agy 能不能改文件、能不能运行会改动东西的命令。插件把级别落实为一份只对这个任务生效的 agy 权限配置，不会写回你的 agy 设置；同时在提示词开头用一段**会话权限说明**把同样的边界告诉 agy。

**工作区**是 agy 运行的目录。在 Git 仓库里，工作区是当前目录所在仓库的根目录。在仓库之外，工作区就是当前目录。agy 可以在哪里改动由权限级别决定，见“权限级别”。

agy 读到的一切都会发送给 Google，包括提示词、代码、diff，交接时还有 Claude Code 会话记录的副本。不能交给第三方的内容，不要让它处理。

## 开始之前

- 支持插件的 Claude Code。
- Node.js 18.18 或更高版本。插件没有任何依赖。
- agy 命令行 1.5.23 或更高版本，并且已登录。还没装的话，`/agy:install` 会在征得同意后运行 Google 的官方安装脚本；装好后在终端里运行一次 `agy` 完成登录。
- agy 的终端沙箱。任务里运行终端命令、以及使用自动级都需要它。支持的环境：打了 2026 年 8 月更新的 Windows 11 24H2 及以上、macOS，以及不在受限容器里的 Linux。没有沙箱时，只读级和写入级的任务不能运行终端命令，自动级不可用。

## 安装

```text
/plugin marketplace add NathanIceSea/claude-agy-plugin
/plugin install agy@cc-agy
/reload-plugins
/agy:setup
```

`/agy:setup` 检查 Node.js、agy 的版本与登录状态、沙箱是否可用，以及不指定模型时会用哪个模型；加 `--probe` 会用一次真实运行确认沙箱。如果 `/reload-plugins` 之后还看不到命令，就重启 Claude Code。

## 上手

几个典型的用法：

```text
/agy:ask 这个仓库里的缓存是在哪里失效的？
/agy:plan
/agy:research Node.js 内置测试运行器和 Vitest 各有什么取舍？
/agy:review --base main
/agy:rescue 修好 calc.js 里 add() 的 bug，并运行 npm test 验证
/agy:transfer
```

`/agy:plan` 和 `/agy:transfer` 可以不写参数：Claude 会根据当前对话写一份简报交给 agy。独立方案的简报只陈述目标、约束和验收标准，不含 Claude 自己的方案，agy 的方案回来后 Claude 再把两份并排比较；交接简报说明工作现状，agy 读完简报和会话记录后复述它的理解，然后给你一条在终端里接着聊的命令。

选项写在最前面。其后的文字是给 Claude 的指令，Claude 会结合当前对话写出自足的提示词。要让 agy 收到指定的原文，把 `--prompt` 放在最后，例如 `/agy:ask --prompt 这个仓库里的缓存是在哪里失效的？`。`--prompt` 之后的全部文字都是提示词，保留换行。既没有提示词也没有指令时，提问、调研和委托会先问你要做什么，审查可以直接开始。

任务开始时先输出一行**启动行**，告诉你这次的模型、思考强度和级别：

```text
[agy] starting ask · model gemini-4-neon-xhigh (agy's current model) · level read
```

回答之后是以 `[agy]` 开头的**说明行**。第一行写明模型、思考强度、权限级别、对话 ID 和任务 ID。其余说明行会报告被拦下的操作、工作区改动（含提交）以及沙箱不可用等情况。只读任务期间的改动会醒目标出。

## 命令一览

| 命令 | 做什么 | 默认级别 |
|---|---|---|
| `/agy:ask` | 一问一答 | 只读 |
| `/agy:plan` | 为当前任务出一份独立方案，并和 Claude 的方案对比 | 只读 |
| `/agy:research` | 借助网页搜索调研，回答附来源 | 只读 |
| `/agy:review` | 审查未提交的改动（已暂存、未暂存和未跟踪的文件），或用 `--base <ref>` 审查一个分支 | 只读，不能提升 |
| `/agy:adversarial-review` | 质疑设计、假设和失败场景，审查范围同上 | 只读，不能提升 |
| `/agy:rescue` | 委托 agy 动手改，它会修改工作区里的文件 | 写入 |
| `/agy:transfer` | 把当前工作交接给 agy，之后你在终端里和 agy 接着聊 | 第一轮只读，不能提升 |
| `/agy:status` `/agy:result` `/agy:cancel` | 查看、取回或停止分离运行的任务 | - |
| `/agy:conversations` `/agy:cleanup` | 查看、释放或清理插件建立的 agy 对话 | - |
| `/agy:models` `/agy:model` | 查看账号可用的模型；设置默认模型 | - |
| `/agy:setup` `/agy:install` `/agy:update` | 健康检查、安装 agy、更新 agy | - |

### 常用参数

| 参数 | 作用 |
|---|---|
| `--read` `--write` `--auto` | 换一个权限级别，见“权限级别”。审查和交接只接受只读级。 |
| `--model <模型>` `--effort <强度>` | 指定模型和思考强度，见“模型”。 |
| `--resume [对话ID]` | 续接 agy 对话。可给完整 UUID 或唯一的 6 到 8 位十六进制短 ID。交接会新开对话。 |
| `--detach` | 分离运行：任务脱离 Claude Code 的任务管理，见“托管运行与分离运行”。 |
| `--timeout <秒>` | 任务时限，最少 20 秒。不加时，托管运行和分离运行的任务都不限时。 |
| `--prompt <文字>` | 原样发送提示词。它是最后一个选项，后面的全部文字都会作为提示词。 |
| `--base <ref>` | 审查时对比的基准分支或提交。 |
| `--source <会话记录>` | 交接时指定用哪份 Claude Code 会话记录。 |
| `--allow-unprotected-git` | 写入级无法保护 `.git` 时，确认仍要继续，见“权限级别”。 |

## 权限级别

| | 只读级 | 写入级 | 自动级 |
|---|---|---|---|
| 改工作区里的文件 | 不能 | 能，`.git` 除外 | 能，也可能改到工作区外 |
| 运行终端命令 | 能，在沙箱里，但命令不能写文件 | 能，在沙箱里 | 能；agy 的安全检查认为安全时，还可能放到沙箱外运行 |
| 本地 Git 写操作（提交、切分支等） | 不能 | 不能 | 插件不拦，由 agy 自己的沙箱和安全检查决定 |
| 推送和对外发布 | 不能 | 不能 | 不能 |
| 网页和浏览器 | 能 | 能 | 能 |
| MCP 工具 | 不能 | 不能 | 能 |
| 会话权限说明对敏感文件的要求 | 不打开、不打印、不引用 | 视为机密，只有任务需要时才查阅 | 同写入级 |

**怎么选：**
- **只读级**用于提问、出方案、调研、审查和交接开场。agy 能读代码、运行不改东西的命令、上网，但改不了任何东西；需要改动时，它会把具体改法写在回答里。
- **写入级**用于让 agy 动手改代码。它只改工作区里的文件，可以在沙箱里跑测试；提交、切分支、推送这些版本控制操作留给你和 Claude。
- **自动级**只在你明确希望 agy 自主完成、包括本地提交时使用。做不做由 agy 自己的安全检查判断，它可能写到工作区外，也可能把命令放到沙箱外运行；插件只拦推送和对外发布。

级别只能由你提升。Claude 不会为了绕过限制自行加上 `--write` 或 `--auto`，被拦时会告诉你，而不是换个级别重试。

**具体拦下哪些命令：** 写入级拦截本地 Git 的改写命令（`git add`、`commit`、`pull`、`fetch`、`reset`、`checkout`、`switch`、`rebase`、`merge`、`cherry-pick`、`revert`、`stash`、`tag`、`clean`、`branch`），并禁止写 Git 目录；写入级和自动级都拦截推送和发布命令（`git push`、`gh`、`npm`/`pnpm`/`yarn`/`cargo publish`、`twine upload`、`docker push`）。这些规则拦的是直接调用；借脚本间接执行时，靠沙箱和会话权限说明约束。

**`.git` 保护建不起来时：** 工作区路径含通配符字符（如 `[`、`]`）或 Git 元数据查询失败时，写入级没法给 Git 目录加写保护。任务会先停下来提醒你；你同意后加 `--allow-unprotected-git` 重新运行，或者改用 `--auto`。

## 敏感文件

插件按文件名和目录名识别敏感文件，所有平台均忽略大小写。

- `.env` 和 `.env.*`，文件名例外为 `.env.example`、`.env.sample`、`.env.template`、`.env.dist` 和 `.env.defaults`。
- 匹配 `*.pem`、`*.key`、`*.p12`、`*.pfx`、`id_rsa*`、`id_ecdsa*` 和 `id_ed25519*` 的证书及私钥，文件名例外为 `*.pub`。
- `secrets/`、`.secrets/`、`credentials/` 和 `.credentials/` 内的文件，适用于目录里的任意文件名。

插件生成的审查概览和 diff 会省略敏感文件，只报告数量。审查范围内全是敏感文件时，直接结束，不调用模型。会话权限说明要求只读级的 agy 不打开、不打印、不引用敏感文件，回答依赖其中某个文件时要说明。写入级和自动级要求 agy 仅在任务需要时查阅，测试和构建照常读取。这些要求依靠 agy 遵守会话权限说明。

## 模型

不指定 `--model` 时，任务使用 `/agy:model` 设置的默认模型。未设置时，agy 使用它在交互式命令行中选定的当前模型。

启动行、说明行和模型命令用同一种方式写模型：写它的 slug；命令里没有指定模型时，标注 `(plugin default)` 或 `(agy's current model)`。运行前，这是传给 agy 的 slug；若用 agy 的当前模型，则在缓存的模型列表里查找 agy 设置记录的名称。运行后，写 agy 报告的模型；列表映射不了 agy 的报告时，保留传给 agy 的 slug。列表里查不到的名称照原样显示。思考强度只写一次：以档位结尾的名称已经包含强度，否则另写实际使用的强度，由 agy 自己决定时写 `effort default`。这个档位与你要求的强度不同时，会有一条说明行同时写出两者。

- `/agy:models` 列出账号能用的模型 slug、agy 对每个模型的显示名称以及别名。显示名称仅供对照，传参请用 slug。
- `--model` 接受 `gemini-4-hydrogen-high` 这样的 slug，以及 `hydrogen`、`neon`、`carbon`、`argon`、`flash`、`pro`、`orchestrator`、`sonnet`、`opus`、`haiku` 和 `gpt-oss` 等家族别名。别名选择账号上最新的匹配家族。
- 带档位的 slug 指定思考强度。同时给出 `--effort` 时，插件会选择可用的对应档位。
- `/agy:model <slug或别名> [--effort <强度>]` 设置插件默认值。`/agy:model default` 同时重置模型和思考强度。`/agy:model --effort <强度>` 只改思考强度。

## 接着问、交接与清理

这里涉及三样东西：**Claude Code 会话**是你和 Claude 的一次会话；**任务**是让 agy 干活的命令（如 `/agy:ask`、`/agy:rescue`）跑一次；**agy 对话**是 agy 自己保存的对话历史，每条通常有几百 KB，插件只在你确认清理时才删除。一个 Claude Code 会话可以发起多个任务，每个任务是某条 agy 对话里的一轮问答：默认每个任务新开一条 agy 对话，加 `--resume` 时接在已有的 agy 对话后面。Claude Code 会告诉插件当前是哪个 Claude Code 会话（较旧的 Claude Code 版本由插件的会话启动钩子提供），插件用它给任务和 agy 对话标注归属。

**接着问：** 不带值的 `--resume` 续接当前 Claude Code 会话最近一条可续接的 agy 对话。当前会话没有可续接的对话时，用 `/agy:conversations --workspace` 查找，再传 `--resume <对话ID>`。会话未知时，不带值的 `--resume` 使用工作区内最近一条可续接的对话。短 ID 必须是 6 到 8 位十六进制字符，并在整个对话台账中唯一。外部对话须用完整 UUID。Claude 根据本轮指令写追问，会话权限说明按本次任务的权限级别重新发送。

**交接：** `/agy:transfer` 新开一条 agy 对话，给出一条 `agy --conversation …` 命令，由你在终端里接着聊。agy 读取 Claude 写的交接说明，以及本会话会话记录的副本，即 Claude Code 报告给插件会话启动钩子的那一份（或用 `--source` 指定的文件）；没有会话记录时，只凭交接说明交接，并在结果里注明。会话权限说明只管第一轮；之后的对话按你自己的 agy 设置运行，插件不记录也不清理这条 agy 对话。

**管理与清理：** 对话台账记录插件创建并管理的对话。交接对话和外部对话由你自己管理。`/agy:conversations` 默认列出当前 Claude Code 会话的对话，可用 `--session <id>`、`--workspace` 或 `--all` 指定范围。`show <id>` 查看详情，`release <id>` 将对话保留在 agy 并交由你管理。`clean <id…>` 或带范围的 `clean` 列出候选。这些操作接受完整 UUID 或唯一的 6 到 8 位十六进制短 ID。`/agy:cleanup` 默认列出按 agy 的记录已闲置七天的对话，可用 `--older-than` 或 `--all` 调整。按年龄选择需要读到 agy 的活动时间，清理需要能识别 agy 的对话列表。Claude 展示候选并询问要永久删除哪些。删除时插件会跳过有任务在跑的对话和插件管理范围之外的对话。

**托管运行与分离运行：** 默认是托管运行，即 Claude 把任务作为 Claude Code 的后台任务运行：agy 工作时 Claude 可以继续做别的事，任务结束时 Claude Code 会通知；停止这个后台任务，agy 也随之停止。不加 `--timeout` 时任务不限时，超时后保留已收到的部分回答。在无人值守的场景（`claude -p`、Agent SDK、CI、云端会话）里，Claude Code 默认只给后台任务 30 分钟、最多 2 小时，耗时长的工作要加 `--detach`。`--detach` 是分离运行：任务脱离 Claude Code 的任务管理，命令立即返回任务 ID；之后用 `/agy:status <id>`（加 `--wait` 等它结束）、`/agy:result <id>`、`/agy:cancel <id>`（`--all` 停止本工作区的全部任务）查看、取回或停止。

## 本地数据

- 插件在 `~/.cc-agy/`（可用环境变量 `CC_AGY_HOME` 改位置）下保存任务目录 `jobs/` 和对话台账 `conversations.json`。任务目录里有每个任务生成的配置、完整提示词、进度日志、回答，以及交接时的会话记录副本；每个工作区保留最近 50 条已结束的任务记录。
- `/agy:cleanup` 和 `/agy:conversations clean` 只删除 agy 里的对话，不删本地任务记录。
- 会话启动钩子更新交接使用的 `CC_AGY_TRANSCRIPT` 和作为会话 ID 后备来源的 `CC_AGY_CLAUDE_SESSION_ID`。优先使用 Claude Code 提供的 `CLAUDE_CODE_SESSION_ID`。

## 常见问题

- **没有回答，并提示 `blocked by policy`**：某个操作需要批准，但无头模式下没人能批准，agy 就结束了这一轮。剩余时间够的话，插件会自动续接一次；仍然失败时，说明行会写明被拦的是哪类操作。
- **报 `sandbox configuration error`**：agy 遇到了一条它无法使用的权限规则。请连同任务 ID 一起反馈。
- **命令访问上级目录时报 `EPERM`**：Windows 沙箱看不到用户目录下的某些文件夹（比如 `AppData`），把项目放到别处即可。
- **Windows 上偶尔报 `empty conversation id`**：agy 的已知问题。任务会以 agy 的错误失败，重新运行命令即可。
- **Windows 上任务开始时闪过一个黑色控制台窗口**：这是 agy 自己的后台更新程序造成的。距上次检查更新超过 15 分钟后第一次启动 agy 时，它会另起一个更新进程，在新的控制台窗口里运行 `agy --version`（[google-antigravity/antigravity-cli#1866](https://github.com/google-antigravity/antigravity-cli/issues/1866)）。插件启动的进程都隐藏了窗口，但够不着这一个；它不影响任务，最多每 15 分钟出现一次。

## 开发

```bash
# 用假 agy 跑单元测试和端到端测试，不消耗额度
npm test

# 用真实的 agy 跑冒烟测试，会消耗额度（Git Bash / POSIX）
CC_AGY_SMOKE=1 npm run smoke
```

```powershell
# Windows PowerShell 跑冒烟测试
$env:CC_AGY_SMOKE = '1'; npm run smoke
```

插件的设计与实现细节见 [docs/design.md](docs/design.md)（英文）。

## 许可证

MIT，见 [LICENSE](LICENSE)。
