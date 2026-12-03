# agy-cc：在 Claude Code 中使用 Google Antigravity

[English](README.md) · [简体中文](README.zh-CN.md)

在 Claude Code 里把 **agy 命令行**（Google Antigravity）当作第二个模型来用：为手头的任务要一份独立方案、做代码审查、查资料并给出来源、委托它改代码，或者把整个工作交接给 agy 接着做。

> **非官方插件。** 这是社区插件，与 Google、Anthropic 均无关联。它起初 fork 自 [alieuidsh/claude-agy-plugin](https://github.com/alieuidsh/claude-agy-plugin)。

## 工作方式

你在 Claude Code 里运行一条 `/agy:*` 命令，插件就让 agy 以无头模式完成一个**任务**：agy 读代码，按需运行命令或上网查资料，给出回答后退出；回答回到 Claude，由 Claude 转述或接着处理。插件从不打开交互式的 agy。

每个任务都在一个**权限级别**（下文简称级别）下运行，只读级、写入级或自动级，它决定 agy 能不能改文件、能不能运行会改动东西的命令。插件把级别落实为一份只对这个任务生效的 agy 权限配置，不会写回你的 agy 设置；同时在提示词开头用一段**会话权限说明**把同样的边界告诉 agy。

agy 只在**工作区**里工作。工作区是当前目录所在的 Git 仓库的根目录；不在 Git 仓库里时，就是当前目录本身。

agy 读到的一切都会发送给 Google，包括提示词、代码、diff，交接时还有 Claude Code 会话记录的副本。不能交给第三方的内容，不要让它处理。

## 开始之前

- 支持插件的 Claude Code。
- Node.js 18.18 或更高版本。插件没有任何依赖。
- agy 命令行 1.5.7 或更高版本，并且已登录。还没装的话，`/agy:install` 会在征得同意后运行 Google 的官方安装脚本；装好后在终端里运行一次 `agy` 完成登录。
- agy 的终端沙箱。任务里运行终端命令、以及使用自动级都需要它。支持的环境：打了 2026 年 8 月更新的 Windows 11 24H2 及以上、macOS，以及不在受限容器里的 Linux。没有沙箱时，只读级和写入级的任务不能运行终端命令，自动级不可用。

## 安装

```text
/plugin marketplace add NathanIceSea/claude-agy-plugin
/plugin install agy@agy-cc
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

参数写在请求文字前面，例如 `/agy:rescue --auto 修好 calc.js 并提交`。

任务开始时先输出一行**启动行**，告诉你这次的模型、思考强度和级别：

```text
[agy] starting ask · model agy's current model (Gemini 4 Neon (XHigh)) · effort xhigh · level read
```

回答之后是以 `[agy]` 开头的**说明行**。第一行写明模型与思考强度、级别、对话和任务的标识；需要时还会列出被拦下的操作、任务期间改动过的文件（只读级出现改动会醒目标出），以及值得注意的情况，比如沙箱不可用、敏感文件扫描触及上限。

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
| `--resume [对话ID\|任务ID]` | 接着已有的 agy 对话继续问，见“接着问、交接与清理”。交接不支持。 |
| `--detach` | 分离运行：任务脱离 Claude Code 的任务管理，见“托管运行与分离运行”。 |
| `--timeout <秒>` | 任务时限，最少 20 秒。不加时，托管运行和分离运行的任务都不限时。 |
| `--allow-sensitive` `--protect-sensitive` | 放开或启用敏感文件禁读，见“敏感文件”。 |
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
| 读磁盘上的敏感文件 | 默认不能 | 默认能 | 默认能 |

按 agy 的文档，写入级和自动级在沙箱里运行的命令可以写工作区；agy CLI 目前在部分平台上没有做到，见“常见问题”。

**怎么选：**
- **只读级**用于提问、出方案、调研、审查和交接开场。agy 能读代码、运行不改东西的命令、上网，但改不了任何东西；需要改动时，它会把具体改法写在回答里。
- **写入级**用于让 agy 动手改代码。它只改工作区里的文件，可以在沙箱里跑测试；提交、切分支、推送这些版本控制操作留给你和 Claude。
- **自动级**只在你明确希望 agy 自主完成、包括本地提交时使用。做不做由 agy 自己的安全检查判断，它可能写到工作区外，也可能把命令放到沙箱外运行；插件只拦推送和对外发布。

级别只能由你提升。Claude 不会为了绕过限制自行加上 `--write` 或 `--auto`，被拦时会告诉你，而不是换个级别重试。

**具体拦下哪些命令：** 写入级拦截本地 Git 的改写命令（`git add`、`commit`、`pull`、`fetch`、`reset`、`checkout`、`switch`、`rebase`、`merge`、`cherry-pick`、`revert`、`stash`、`tag`、`clean`、`branch`），并禁止写 Git 目录；写入级和自动级都拦截推送和发布命令（`git push`、`gh`、`npm`/`pnpm`/`yarn`/`cargo publish`、`twine upload`、`docker push`）。这些规则拦的是直接调用；借脚本间接执行时，靠沙箱和会话权限说明约束。

**`.git` 保护建不起来时：** 工作区路径含通配符字符（如 `[`、`]`）或 Git 元数据查询失败时，写入级没法给 Git 目录加写保护。任务会先停下来提醒你；你同意后加 `--allow-unprotected-git` 重新运行，或者改用 `--auto`。

## 敏感文件

插件按文件名和目录名识别这些文件：
- `.env` 和 `.env.*`，示例文件除外（`.env.example`、`.env.sample`、`.env.template`、`.env.dist`、`.env.defaults`）；
- 证书和私钥：`*.pem`、`*.key`、`*.p12`、`*.pfx`；
- SSH 私钥：`id_rsa*`、`id_ecdsa*`、`id_ed25519*`（公钥 `*.pub` 除外）；
- 密钥目录 `secrets/`、`.secrets/`、`credentials/`、`.credentials/` 里的一切。

**默认禁不禁读随级别不同：** 只读级用于咨询，用不到密钥的值，所以默认禁读，`--allow-sensitive` 放开；写入级和自动级要运行项目的测试和构建，这些工具常常要读 `.env`，禁读会让它们直接失败，所以默认可读，`--protect-sensitive` 启用禁读。

要增删识别模式，编辑 `~/.agy-cc/config.json`：

```json
{ "sensitive": { "add": ["*.secret"], "remove": ["*.key"], "exclude": [".env.ci"] } }
```

禁读有两处管不到：已经 `git add` 或提交进 Git 的敏感文件，内容留在 Git 历史里，仍能用 Git 命令读出，只能靠会话权限说明要求 agy 不去读；自动级下 agy 可能把命令放到沙箱外运行，这样的命令不受禁读约束。另外，路径含通配符或换行等特殊字符的文件无法写成禁读规则，不在 Git 仓库里时过深的文件也可能扫描不到；扫描触及上限时，说明行会提示。

## 模型

不指定 `--model` 时，以 `/agy:model` 设定的默认值为准；没有设定时，agy 使用它当前的模型，也就是你在 agy 交互式命令行里选定的那个。agy 把这个选择记在自己的设置文件里，插件从中读出名字；从未选过时设置里没有记录，只能显示为 `agy's current model`。启动行和说明行都会写明这次实际用的模型与思考强度。

要换模型：
- `/agy:models` 列出账号能用的模型；
- `--model` 接受 slug（如 `gemini-4-hydrogen-high`）、label（如 `"Gemini 4 Hydrogen (High)"`）或家族别名（`hydrogen`、`neon`、`carbon`、`flash`、`pro`、`orchestrator`、`sonnet`、`opus`、`gpt-oss`），别名取你账号上最新的那个家族；
- 以档位结尾的 slug 已经定了思考强度，同时给了 `--effort` 时，插件会换成对应档位；
- `/agy:model <模型> [--effort <强度>]` 设定默认值，`/agy:model default` 恢复为 agy 当前模型。

## 接着问、交接与清理

这里涉及三样东西：**Claude Code 会话**是你和 Claude 的一次会话；**任务**是让 agy 干活的命令（如 `/agy:ask`、`/agy:rescue`）跑一次；**agy 对话**是 agy 自己保存的对话历史，每条通常有几百 KB，插件只在你确认清理时才删除。一个 Claude Code 会话可以发起多个任务，每个任务是某条 agy 对话里的一轮问答：默认每个任务新开一条 agy 对话，加 `--resume` 时接在已有的 agy 对话后面。Claude Code 会告诉插件当前是哪个 Claude Code 会话（较旧的 Claude Code 版本由插件的会话启动钩子提供），插件用它给任务和 agy 对话标注归属。

**接着问：** `--resume` 不带参数时，接着当前 Claude Code 会话里最近一个任务的 agy 对话；当前会话还没有可接的对话时会报错，这时用 `/agy:conversations --workspace` 查到其他会话的对话，再用 `--resume <对话ID>` 指定。插件没能识别 Claude Code 会话时，取这个工作区最近的一条。也可以直接给对话 UUID 或任务 ID。每一轮都会重新发送会话权限说明，续接时的权限以这一次命令的级别为准。

**交接：** `/agy:transfer` 新开一条 agy 对话，给出一条 `agy --conversation …` 命令，由你在终端里接着聊。agy 读取 Claude 写的交接说明，以及本会话会话记录的副本，即 Claude Code 报告给插件会话启动钩子的那一份（或用 `--source` 指定的文件）；没有会话记录时，只凭交接说明交接，并在结果里注明。会话权限说明只管第一轮；之后的对话按你自己的 agy 设置运行，插件不记录也不清理这条 agy 对话。

**管理与清理：** 对话台账只记录插件新开的 agy 对话，不含交接对话和用 UUID 续接的外部对话。`/agy:conversations` 默认列出当前 Claude Code 会话的 agy 对话（`--session <id>`、`--workspace`、`--all` 扩大范围），可以用 `show <id>` 看详情、`release <id>` 释放（对话留在 agy 里，插件不再管理）、`clean …` 删除。`/agy:cleanup` 按 agy 记录的最后交流时间，删除超过 7 天没有交流的 agy 对话（用 `--older-than` 或 `--all` 调整）。删除前都会先预览，凭一次性确认码执行。插件要读取 agy 的对话列表，而这个列表是 agy 给人看的文字；读不到或格式认不出时，插件会原样显示 agy 的输出，不删除对话，也不改动自己的记录；读不出最后交流时间的对话，不会按时间被选中清理。

**托管运行与分离运行：** 默认是托管运行，即 Claude 把任务作为 Claude Code 的后台任务运行：agy 工作时 Claude 可以继续做别的事，任务结束时 Claude Code 会通知；停止这个后台任务，agy 也随之停止。不加 `--timeout` 时任务不限时，超时后保留已收到的部分回答。在无人值守的场景（`claude -p`、Agent SDK、CI、云端会话）里，Claude Code 默认只给后台任务 30 分钟、最多 2 小时，耗时长的工作要加 `--detach`。`--detach` 是分离运行：任务脱离 Claude Code 的任务管理，命令立即返回任务 ID；之后用 `/agy:status <id>`（加 `--wait` 等它结束）、`/agy:result <id>`、`/agy:cancel <id>`（`--all` 停止本工作区的全部任务）查看、取回或停止。

## 本地数据

- 插件在 `~/.agy-cc/`（可用环境变量 `AGY_CC_HOME` 改位置）下保存任务目录 `jobs/` 和对话台账 `conversations.json`。任务目录里有每个任务生成的配置、完整提示词、进度日志、回答，以及交接时的会话记录副本；每个工作区保留最近 50 条已结束的任务记录。
- `/agy:cleanup` 和 `/agy:conversations clean` 只删除 agy 里的对话，不删本地任务记录。
- 会话启动钩子是静默的：它只把当前 Claude Code 会话的会话记录路径（供 `/agy:transfer` 使用）和会话 ID（Claude Code 没有提供时使用）写进环境变量，不往对话里写任何内容。

## 常见问题

- **没有回答，并提示 `blocked by policy`**：某个操作需要批准，但无头模式下没人能批准，agy 就结束了这一轮。剩余时间够的话，插件会自动续接一次；仍然失败时，说明行会写明被拦的是哪类操作。
- **报 `sandbox configuration error`**：agy 遇到了一条它无法使用的权限规则。请连同任务 ID 一起反馈。
- **只读任务里测试命令报 `EPERM` 或“访问被拒绝”**：被禁读的敏感文件在文件系统层面不可读，扫描整个目录的测试工具碰到它就会报错。可以接受的话加 `--allow-sensitive`，或者只运行具体的测试文件。
- **写入级或自动级里，会写文件的命令报 `EPERM`、`Access is denied` 或 `Read-only file system`**：agy 的文档说沙箱里的命令可以写工作区，但 agy CLI 目前在 Linux 无头模式（[google-antigravity/antigravity-cli#1305](https://github.com/google-antigravity/antigravity-cli/issues/1305)，维护方已确认是 bug）和 Windows（实测 1.5.20）上把它设成了只读。agy 改代码不受影响；安装依赖、构建、格式化写回这类要靠命令写文件的步骤会被列为未完成，交给你或 Claude 运行即可。各平台的详细情况见设计说明（英文）的 [Known limitations](docs/design.md#known-limitations) 一节。
- **命令访问上级目录时报 `EPERM`**：Windows 沙箱看不到用户目录下的某些文件夹（比如 `AppData`），把项目放到别处即可。
- **Windows 上偶尔报 `empty conversation id`**：这是 agy 的已知问题，插件会在本次任务的时限内自动重试最多两次。
- **Windows 上任务开始时闪过一个黑色控制台窗口**：这是 agy 自己的后台更新程序造成的。距上次检查更新超过 15 分钟后第一次启动 agy 时，它会另起一个更新进程，在新的控制台窗口里运行 `agy --version`（[google-antigravity/antigravity-cli#1866](https://github.com/google-antigravity/antigravity-cli/issues/1866)）。插件启动的进程都隐藏了窗口，但够不着这一个；它不影响任务，最多每 15 分钟出现一次。

## 开发

```bash
# 用假 agy 跑单元测试和端到端测试，不消耗额度
npm test

# 用真实的 agy 跑冒烟测试，会消耗额度（Git Bash / POSIX）
AGY_SMOKE=1 npm run smoke
```

```powershell
# Windows PowerShell 跑冒烟测试
$env:AGY_SMOKE = '1'; npm run smoke
```

插件的设计与实现细节见 [docs/design.md](docs/design.md)（英文）。

## 许可证

MIT，见 [LICENSE](LICENSE)。
