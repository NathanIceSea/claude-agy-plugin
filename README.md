# cc-agy: Google Antigravity for Claude Code

[English](README.md) · [简体中文](README.zh-CN.md)

Use the **agy CLI** (Google Antigravity) as a second model inside Claude Code: get an independent plan for the task at hand, a code review, a sourced research answer, a delegated edit, or hand the work over to agy.

> **Unofficial.** A community plugin, not affiliated with or endorsed by Google or Anthropic. It began as a fork of [alieuidsh/claude-agy-plugin](https://github.com/alieuidsh/claude-agy-plugin).

## How it works

When you run an `/agy:*` command in Claude Code, the plugin has agy carry out one **job** in headless mode: agy reads the code, runs commands or searches the web as needed, answers, and exits. The answer goes back to Claude, which relays it or continues from it. The plugin never opens interactive agy.

Every job runs at one of three **access levels** (levels for short): read, write or auto. The level decides whether agy may change files and run commands that change things. The plugin turns the level into an agy permission configuration that applies to that job only and is never written back to your agy settings, and it states the same limits to agy in a **session policy** at the top of the prompt.

The **workspace** is the directory agy runs in. It is the root of the Git repository containing the current directory, or the current directory itself outside a repository. The access level determines where agy can make changes; see "Access levels".

Everything agy reads is sent to Google: prompts, code, diffs, and for a handoff a copy of the Claude Code session transcript. Do not use it on material you cannot share with a third party.

## Before you start

- Claude Code with plugin support.
- Node.js 18.18 or later. The plugin has no dependencies.
- The agy CLI, version 1.5.23 or later, signed in. If it is missing, `/agy:install` runs Google's official installer after asking; afterwards run `agy` once in a terminal to sign in.
- agy's terminal sandbox, needed for terminal commands inside a job and for the auto level: Windows 11 24H2 with the August 2026 update or later, macOS, or Linux outside restricted containers. Without a sandbox, read and write jobs cannot run terminal commands, and the auto level is unavailable.

## Install

```text
/plugin marketplace add NathanIceSea/claude-agy-plugin
/plugin install agy@cc-agy
/reload-plugins
/agy:setup
```

`/agy:setup` checks Node.js, agy's version and sign-in, whether the sandbox is available, and which model runs without `--model` will use; `--probe` confirms the sandbox with one real run. If the commands do not appear after `/reload-plugins`, restart Claude Code.

## First steps

A few typical uses:

```text
/agy:ask Where does this repository invalidate its cache?
/agy:plan
/agy:research What are the trade-offs between Node's built-in test runner and Vitest?
/agy:review --base main
/agy:rescue Fix the add() bug in calc.js and verify with npm test
/agy:transfer
```

`/agy:plan` and `/agy:transfer` need no arguments: Claude writes a brief from the conversation and hands it to agy. A plan brief states only the goal, constraints and acceptance criteria, never Claude's own approach, and Claude compares the two plans side by side once agy answers. A handoff brief describes where the work stands; agy reads it with the session transcript, restates its understanding, and gives you a command to continue the conversation in a terminal.

Put options first. Text that follows them gives Claude instructions for writing a self-contained prompt using the current conversation. To send exact wording to agy, put `--prompt` last, for example `/agy:ask --prompt Where does this repository invalidate its cache?`. Everything after `--prompt` is the literal prompt, including line breaks. With neither a prompt nor an instruction, Claude asks what to send for ask, research and rescue. Reviews can run without a focus.

Each job first prints a **start line** with the model, effort and level it will use:

```text
[agy] starting ask · model gemini-4-neon-xhigh (agy's current model) · level read
```

The answer is followed by **info lines** starting with `[agy]`. The first gives the model and effort, access level, conversation id and job id. Other lines report blocked actions, workspace changes including commits, and conditions such as an unavailable sandbox. Changes during a read job are flagged.

## Commands

| Command | What it does | Default level |
|---|---|---|
| `/agy:ask` | One-shot question | read |
| `/agy:plan` | Independent plan for the current task, compared with Claude's | read |
| `/agy:research` | Research with web search, answer with sources | read |
| `/agy:review` | Review uncommitted changes (staged, unstaged and untracked files), or a branch with `--base <ref>` | read, cannot be raised |
| `/agy:adversarial-review` | Challenge the design, assumptions and failure modes; same scope as review | read, cannot be raised |
| `/agy:rescue` | Delegate a change; agy edits files in the workspace | write |
| `/agy:transfer` | Hand the current work over to agy and continue with it in a terminal | read for the first turn, cannot be raised |
| `/agy:status` `/agy:result` `/agy:cancel` | Check, fetch or stop detached jobs | - |
| `/agy:conversations` `/agy:cleanup` | Inspect, release or delete the agy conversations the plugin created | - |
| `/agy:models` `/agy:model` | Models on your account; the default model | - |
| `/agy:setup` `/agy:install` `/agy:update` | Health check, install agy, update agy | - |

### Common options

| Option | Effect |
|---|---|
| `--read` `--write` `--auto` | Run at another access level; see "Access levels". Review and handoff accept read only. |
| `--model <model>` `--effort <effort>` | Choose the model and reasoning effort; see "Models". |
| `--resume [conversation-id]` | Continue an agy conversation. Supply a full UUID or unique 6 to 8 digit hexadecimal short id. Handoff starts a new conversation. |
| `--detach` | Run as a detached job, outside Claude Code's task management; see "Attached and detached runs". |
| `--timeout <seconds>` | Job time limit, at least 20 s. Without it a job has no time limit, attached or detached. |
| `--prompt <text>` | Send the literal prompt. This is the final option and consumes everything after it. |
| `--base <ref>` | The branch or commit a review compares against. |
| `--source <transcript>` | The Claude Code session transcript a handoff uses. |
| `--allow-unprotected-git` | Proceed at the write level although `.git` cannot be protected; see "Access levels". |

## Access levels

| | read | write | auto |
|---|---|---|---|
| Change files in the workspace | no | yes, except `.git` | yes, possibly outside the workspace too |
| Run terminal commands | yes, in the sandbox, but commands cannot write files | yes, in the sandbox | yes; agy's safety checks may also let a command run outside the sandbox |
| Local git writes (commit, switch branch, …) | no | no | not blocked by the plugin; left to agy's own sandbox and safety checks |
| Push and publish | no | no | no |
| Web and browser | yes | yes | yes |
| MCP tools | no | no | yes |
| Session policy for secret files | Do not open, print or quote | Treat as confidential and consult only if the task requires it | Same as write |

**Choosing a level:**
- **read** is for questions, plans, research, reviews and the first turn of a handoff. agy can read code, run commands that change nothing, and use the web, but cannot change anything; when a task calls for changes, it describes them in its answer.
- **write** is for letting agy change code. It edits files inside the workspace and can run tests in the sandbox; commits, branches and pushes stay with you and Claude.
- **auto** is for when you explicitly want agy to finish on its own, local commits included. agy's own safety checks decide what runs; it may write outside the workspace and may run commands outside the sandbox. The plugin only blocks pushing and publishing.

Only you raise the level. Claude does not add `--write` or `--auto` to get past a block; it tells you instead of retrying at a higher level.

**Which commands are blocked:** the write level blocks local git commands that rewrite state or history (`git add`, `commit`, `pull`, `fetch`, `reset`, `checkout`, `switch`, `rebase`, `merge`, `cherry-pick`, `revert`, `stash`, `tag`, `clean`, `branch`) and writing to the git directory; the write and auto levels both block pushing and publishing (`git push`, `gh`, `npm`/`pnpm`/`yarn`/`cargo publish`, `twine upload`, `docker push`). These rules block direct calls; indirect execution through scripts is bounded by the sandbox and the session policy.

**When `.git` cannot be protected:** if the workspace path contains glob characters such as `[` or `]`, or the git metadata lookup fails, the write level cannot write-protect the git directory. The job stops and tells you; if you agree, run it again with `--allow-unprotected-git`, or switch to `--auto`.

## Secret files

The plugin recognizes secret files by name, case-insensitively on every platform.

- `.env` and `.env.*`, with filename exceptions for `.env.example`, `.env.sample`, `.env.template`, `.env.dist` and `.env.defaults`.
- Certificates and private keys matching `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ecdsa*` and `id_ed25519*`, with a filename exception for `*.pub`.
- Files inside `secrets/`, `.secrets/`, `credentials/` and `.credentials/`, regardless of their file names.

The plugin omits secret files from review overviews and diffs it collects and reports the count. A review ends without a model call when all changed files in scope are secret files. The session policy asks agy at the read level to avoid opening, printing or quoting them and to say when an answer depends on one. At the write and auto levels it asks agy to consult them only when the task requires it and lets tests and builds read them as usual. These instructions rely on agy following the session policy.

## Models

Without `--model`, a job uses the default set with `/agy:model`. If there is no plugin default, agy uses its current model, the one selected in its interactive CLI.

The start line, the info lines and the model commands name a model the same way: by its slug, marked `(plugin default)` or `(agy's current model)` when the command did not name it. Before a run, that is the slug passed to agy or, for agy's current model, the name agy's settings record, looked up in the cached model list. After a run, it is the model agy reports; when the list cannot map agy's report, a slug passed to agy stays. A name the list does not know is shown as recorded. The effort appears once: a name that ends in a tier already carries it, and otherwise the line adds the effort in use, or `effort default` when agy decides. When that tier differs from the effort you asked for, an info line names both.

- `/agy:models` lists the slugs your account can use, with agy's display name for each and their aliases. The display names are for reference; pass the slug.
- `--model` accepts a slug such as `gemini-4-hydrogen-high` or a family alias such as `hydrogen`, `neon`, `carbon`, `argon`, `flash`, `pro`, `orchestrator`, `sonnet`, `opus`, `haiku` or `gpt-oss`. An alias selects the newest matching family on your account.
- A tiered slug specifies the effort. With `--effort` the plugin resolves the matching tier when available.
- `/agy:model <slug-or-alias> [--effort <effort>]` sets the plugin default. `/agy:model default` resets both the model and the effort. `/agy:model --effort <effort>` changes only the effort.

## Follow-ups, handoff and cleanup

Three things are involved. A **Claude Code session** is your session with Claude. A **job** is one run of a command that makes agy work, such as `/agy:ask` or `/agy:rescue`. An **agy conversation** is agy's own saved history, typically a few hundred KB each, which the plugin deletes only when you confirm a cleanup. One Claude Code session can start many jobs, and each job is one turn in an agy conversation: by default every job opens a new agy conversation, and with `--resume` it continues an existing one. Claude Code tells the plugin which Claude Code session is current (on older Claude Code versions, the plugin's SessionStart hook does), so jobs and agy conversations are filed under the session that made them.

**Follow-ups:** bare `--resume` continues the latest eligible agy conversation in the current Claude Code session. If the session has none, use `/agy:conversations --workspace` to find one and pass `--resume <conversation-id>`. When the session is unknown, bare `--resume` uses the latest eligible conversation in the workspace. Short ids are 6 to 8 hexadecimal digits and must be unique across the conversation ledger. External conversations require a full UUID. Claude writes a follow-up for agy using the current instruction, and the session policy is sent again at the access level for this job.

**Handoff:** `/agy:transfer` opens a new agy conversation and gives you an `agy --conversation …` command to continue in a terminal. agy reads the handoff brief Claude writes and a copy of this session's transcript, the one Claude Code reported to the plugin's SessionStart hook (or a file given with `--source`); without one, the handoff relies on the brief alone and says so. The session policy covers only the first turn; afterwards your own agy settings apply, and the plugin neither tracks nor cleans up that agy conversation.

**Managing and cleaning up:** the conversation ledger tracks conversations the plugin creates and manages. Handoffs and external conversations stay under your control. `/agy:conversations` lists the current Claude Code session's managed conversations. Use `--session <id>`, `--workspace` or `--all` for another scope. `show <id>` gives details and `release <id>` keeps the conversation in agy under your control. `clean <id…>` or `clean` with a scope lists candidates. These actions accept full UUIDs and unique 6 to 8 digit hexadecimal short ids. `/agy:cleanup` lists managed conversations inactive in agy for seven days by default, with `--older-than` and `--all` for other selections. Age-based selection requires a readable agy activity time, and cleanup requires a recognized list. Claude shows the candidates and asks which to permanently delete. The plugin skips conversations with running jobs and those outside its management when deleting.

**Attached and detached runs:** by default a job runs attached: Claude runs it as a Claude Code background task, so Claude keeps working while agy works, Claude Code reports when the job ends, and stopping that task stops agy. A job has no time limit unless you give `--timeout`, and keeps any partial answer when it runs out. In unattended runs (`claude -p`, the Agent SDK, CI, cloud sessions) Claude Code gives a background task 30 minutes by default and 2 hours at most, so use `--detach` for longer work there. `--detach` starts a detached job, outside Claude Code's task management, and returns its id at once; then use `/agy:status <id>` (`--wait` to block), `/agy:result <id>` or `/agy:cancel <id>` (`--all` stops every running job in this workspace).

## Local data

- The plugin keeps a jobs directory `jobs/` and the conversation ledger `conversations.json` under `~/.cc-agy/` (change it with `CC_AGY_HOME`). Each job's directory holds its generated settings, full prompt, progress log, answer, and for a handoff the copied session transcript; the latest 50 finished jobs are kept per workspace.
- `/agy:cleanup` and `/agy:conversations clean` delete agy's conversations only, never the local job records.
- The SessionStart hook refreshes `CC_AGY_TRANSCRIPT` for handoff and `CC_AGY_CLAUDE_SESSION_ID` as the session id fallback. Claude Code's `CLAUDE_CODE_SESSION_ID` takes precedence.

## Troubleshooting

- **No answer, `blocked by policy`**: an action needed an approval nobody can give in headless mode, so agy ended the turn. The plugin resumes the conversation once if time remains; if it still fails, the info lines name the blocked action.
- **`sandbox configuration error`**: agy met a permission rule it could not use. Report it with the job id.
- **Commands fail with `EPERM` on parent directories**: the Windows sandbox cannot see some folders under your user profile (for example `AppData`). Keep projects elsewhere.
- **Intermittent `empty conversation id` on Windows**: a known agy issue. The job fails with agy's error; run the command again.
- **A console window flashes briefly when a job starts on Windows**: agy's own background updater causes it. On the first agy start more than 15 minutes after its last update check, agy launches an updater that runs `agy --version` in a new console window ([google-antigravity/antigravity-cli#1866](https://github.com/google-antigravity/antigravity-cli/issues/1866)). The plugin starts every process with a hidden window but cannot reach this one; it does not affect the job and appears at most once every 15 minutes.

## Development

```bash
# Unit and end-to-end tests against a fake agy (no quota)
npm test

# Smoke test against the real agy (spends quota)
# Git Bash / POSIX:
CC_AGY_SMOKE=1 npm run smoke
```

```powershell
# Smoke test in Windows PowerShell:
$env:CC_AGY_SMOKE = '1'; npm run smoke
```

The design and implementation details are in [docs/design.md](docs/design.md).

## License

MIT. See [LICENSE](LICENSE).
