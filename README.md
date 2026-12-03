# agy-cc: Google Antigravity for Claude Code

[English](README.md) · [简体中文](README.zh-CN.md)

Use the **agy CLI** (Google Antigravity) as a second model inside Claude Code: get an independent plan for the task at hand, a code review, a sourced research answer, a delegated edit, or hand the work over to agy.

> **Unofficial.** A community plugin, not affiliated with or endorsed by Google or Anthropic. It began as a fork of [alieuidsh/claude-agy-plugin](https://github.com/alieuidsh/claude-agy-plugin).

## How it works

When you run an `/agy:*` command in Claude Code, the plugin has agy carry out one **job** in headless mode: agy reads the code, runs commands or searches the web as needed, answers, and exits. The answer goes back to Claude, which relays it or continues from it. The plugin never opens interactive agy.

Every job runs at one of three **access levels** (levels for short): read, write or auto. The level decides whether agy may change files and run commands that change things. The plugin turns the level into an agy permission configuration that applies to that job only and is never written back to your agy settings, and it states the same limits to agy in a **session policy** at the top of the prompt.

agy works only inside the **workspace**: the root of the Git repository that contains the current directory, or the current directory itself outside a Git repository.

Everything agy reads is sent to Google: prompts, code, diffs, and for a handoff a copy of the Claude Code session transcript. Do not use it on material you cannot share with a third party.

## Before you start

- Claude Code with plugin support.
- Node.js 18.18 or later. The plugin has no dependencies.
- The agy CLI, version 1.5.7 or later, signed in. If it is missing, `/agy:install` runs Google's official installer after asking; afterwards run `agy` once in a terminal to sign in.
- agy's terminal sandbox, needed for terminal commands inside a job and for the auto level: Windows 11 24H2 with the August 2026 update or later, macOS, or Linux outside restricted containers. Without a sandbox, read and write jobs cannot run terminal commands, and the auto level is unavailable.

## Install

```text
/plugin marketplace add NathanIceSea/claude-agy-plugin
/plugin install agy@agy-cc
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

Options go before the request text, for example `/agy:rescue --auto Fix calc.js and commit`.

Each job first prints a **start line** with the model, effort and level it will use:

```text
[agy] starting ask · model agy's current model (Gemini 4 Neon (XHigh)) · effort xhigh · level read
```

The answer is followed by **info lines** starting with `[agy]`. The first names the model and effort, the level, and the conversation and job ids; when relevant, more lines list blocked actions, files changed during the job (flagged when a read job changed anything), and notable conditions such as an unavailable sandbox or a secret-file scan that hit its limit.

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
| `--resume [conversation-id\|job-id]` | Continue an existing agy conversation; see "Follow-ups, handoff and cleanup". Not for handoff. |
| `--detach` | Run as a detached job, outside Claude Code's task management; see "Attached and detached runs". |
| `--timeout <seconds>` | Job time limit, at least 20 s. Without it a job has no time limit, attached or detached. |
| `--allow-sensitive` `--protect-sensitive` | Lift or apply the secret-file block; see "Secret files". |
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
| Read secret files on disk | no by default | yes by default | yes by default |

According to agy's documentation, commands run in the sandbox at the write and auto levels can write the workspace; the agy CLI currently does not do this on some platforms, see "Troubleshooting".

**Choosing a level:**
- **read** is for questions, plans, research, reviews and the first turn of a handoff. agy can read code, run commands that change nothing, and use the web, but cannot change anything; when a task calls for changes, it describes them in its answer.
- **write** is for letting agy change code. It edits files inside the workspace and can run tests in the sandbox; commits, branches and pushes stay with you and Claude.
- **auto** is for when you explicitly want agy to finish on its own, local commits included. agy's own safety checks decide what runs; it may write outside the workspace and may run commands outside the sandbox. The plugin only blocks pushing and publishing.

Only you raise the level. Claude does not add `--write` or `--auto` to get past a block; it tells you instead of retrying at a higher level.

**Which commands are blocked:** the write level blocks local git commands that rewrite state or history (`git add`, `commit`, `pull`, `fetch`, `reset`, `checkout`, `switch`, `rebase`, `merge`, `cherry-pick`, `revert`, `stash`, `tag`, `clean`, `branch`) and writing to the git directory; the write and auto levels both block pushing and publishing (`git push`, `gh`, `npm`/`pnpm`/`yarn`/`cargo publish`, `twine upload`, `docker push`). These rules block direct calls; indirect execution through scripts is bounded by the sandbox and the session policy.

**When `.git` cannot be protected:** if the workspace path contains glob characters such as `[` or `]`, or the git metadata lookup fails, the write level cannot write-protect the git directory. The job stops and tells you; if you agree, run it again with `--allow-unprotected-git`, or switch to `--auto`.

## Secret files

The plugin recognizes these files by name:
- `.env` and `.env.*`, except examples (`.env.example`, `.env.sample`, `.env.template`, `.env.dist`, `.env.defaults`);
- certificates and private keys: `*.pem`, `*.key`, `*.p12`, `*.pfx`;
- SSH private keys: `id_rsa*`, `id_ecdsa*`, `id_ed25519*` (not the `*.pub` public keys);
- everything in the secret directories `secrets/`, `.secrets/`, `credentials/`, `.credentials/`.

**Whether they are blocked depends on the level.** A read job is a consultation and never needs secret values, so they are blocked by default (`--allow-sensitive` lifts it). Write and auto jobs run the project's tests and builds, which often read `.env`; a block would make those tools fail, so secrets are readable by default (`--protect-sensitive` blocks them).

To add or remove patterns, edit `~/.agy-cc/config.json`:

```json
{ "sensitive": { "add": ["*.secret"], "remove": ["*.key"], "exclude": [".env.ci"] } }
```

The block does not reach two places: a secret file already staged with `git add` or committed lives on in git history and stays readable through git commands, which only the session policy asks agy not to do; and at the auto level, a command agy lets run outside the sandbox is not bound by the block. Paths containing glob or newline characters cannot become block rules, and very deep files outside a Git repository may be missed; the info lines say when a scan hits its limit.

## Models

Without `--model`, a job uses the default set with `/agy:model`; without one, agy uses its current model, the one selected in agy's own interactive CLI. agy records that choice in its settings file and the plugin reads the name from there; if none was ever selected, the plugin can only show it as `agy's current model`. The start line and the info lines name the model and effort actually used.

To choose another model:
- `/agy:models` lists what your account can use;
- `--model` accepts a slug (`gemini-4-hydrogen-high`), a label (`"Gemini 4 Hydrogen (High)"`) or a family alias (`hydrogen`, `neon`, `carbon`, `flash`, `pro`, `orchestrator`, `sonnet`, `opus`, `gpt-oss`), which picks the newest matching family on your account;
- a slug that ends in a tier already fixes the effort; with `--effort` the plugin switches to the matching tier;
- `/agy:model <model> [--effort <effort>]` sets the default, and `/agy:model default` goes back to agy's current model.

## Follow-ups, handoff and cleanup

Three things are involved. A **Claude Code session** is your session with Claude. A **job** is one run of a command that makes agy work, such as `/agy:ask` or `/agy:rescue`. An **agy conversation** is agy's own saved history, typically a few hundred KB each, which the plugin deletes only when you confirm a cleanup. One Claude Code session can start many jobs, and each job is one turn in an agy conversation: by default every job opens a new agy conversation, and with `--resume` it continues an existing one. Claude Code tells the plugin which Claude Code session is current (on older Claude Code versions, the plugin's SessionStart hook does), so jobs and agy conversations are filed under the session that made them.

**Follow-ups:** a bare `--resume` continues the agy conversation of the latest job in the current Claude Code session. If this session has none, the job stops; find a conversation from another session with `/agy:conversations --workspace` and pass it as `--resume <conversation-id>`. When the plugin cannot tell the Claude Code session, it uses the newest agy conversation in the workspace. You can also pass a conversation UUID or a job id. The session policy is sent again on every turn, so a follow-up runs at the level of the command that continues it.

**Handoff:** `/agy:transfer` opens a new agy conversation and gives you an `agy --conversation …` command to continue in a terminal. agy reads the handoff brief Claude writes and a copy of this session's transcript, the one Claude Code reported to the plugin's SessionStart hook (or a file given with `--source`); without one, the handoff relies on the brief alone and says so. The session policy covers only the first turn; afterwards your own agy settings apply, and the plugin neither tracks nor cleans up that agy conversation.

**Managing and cleaning up:** the conversation ledger records only the agy conversations the plugin opened, not handoffs or external conversations continued by UUID. `/agy:conversations` lists those of the current Claude Code session (widen with `--session <id>`, `--workspace`, `--all`); `show <id>` shows details, `release <id>` hands one back to you (it stays in agy, the plugin stops managing it), and `clean …` deletes. `/agy:cleanup` deletes agy conversations with no activity for 7 days by agy's own last-activity time (`--older-than` or `--all` to change that). Every deletion is previewed first and needs a one-time confirmation token. The plugin reads agy's conversation list, which agy prints for people; when the list cannot be read or has an unknown layout, the plugin shows what agy printed, deletes nothing and drops nothing from its records, and a conversation whose time it cannot read is never chosen by age.

**Attached and detached runs:** by default a job runs attached: Claude runs it as a Claude Code background task, so Claude keeps working while agy works, Claude Code reports when the job ends, and stopping that task stops agy. A job has no time limit unless you give `--timeout`, and keeps any partial answer when it runs out. In unattended runs (`claude -p`, the Agent SDK, CI, cloud sessions) Claude Code gives a background task 30 minutes by default and 2 hours at most, so use `--detach` for longer work there. `--detach` starts a detached job, outside Claude Code's task management, and returns its id at once; then use `/agy:status <id>` (`--wait` to block), `/agy:result <id>` or `/agy:cancel <id>` (`--all` stops every running job in this workspace).

## Local data

- The plugin keeps a jobs directory `jobs/` and the conversation ledger `conversations.json` under `~/.agy-cc/` (change it with `AGY_CC_HOME`). Each job's directory holds its generated settings, full prompt, progress log, answer, and for a handoff the copied session transcript; the latest 50 finished jobs are kept per workspace.
- `/agy:cleanup` and `/agy:conversations clean` delete agy's conversations only, never the local job records.
- The SessionStart hook is silent: it only puts the current Claude Code session's transcript path (for `/agy:transfer`) and its id (used when Claude Code does not provide one) into environment variables, and adds nothing to the conversation.

## Troubleshooting

- **No answer, `blocked by policy`**: an action needed an approval nobody can give in headless mode, so agy ended the turn. The plugin resumes the conversation once if time remains; if it still fails, the info lines name the blocked action.
- **`sandbox configuration error`**: agy met a permission rule it could not use. Report it with the job id.
- **Test runners fail with `EPERM` or `access denied` in a read job**: blocked secret files are unreadable at the filesystem level, which breaks tools that scan whole directories. Use `--allow-sensitive` if acceptable, or run the specific test file.
- **Commands that write files fail with `EPERM`, `Access is denied` or `Read-only file system` at the write or auto level**: agy documents that sandboxed commands can write the workspace, but the agy CLI currently mounts it read-only on Linux headless runs ([google-antigravity/antigravity-cli#1305](https://github.com/google-antigravity/antigravity-cli/issues/1305), confirmed as a bug by the maintainers) and on Windows (seen with 1.5.20). agy's edits still land; steps that write through a command (installing dependencies, builds, formatters that write back) come back undone, so run them yourself or let Claude run them. The per-platform details are under [Known limitations](docs/design.md#known-limitations) in the design notes.
- **Commands fail with `EPERM` on parent directories**: the Windows sandbox cannot see some folders under your user profile (for example `AppData`). Keep projects elsewhere.
- **Intermittent `empty conversation id` on Windows**: a known agy issue; the plugin retries up to twice within the job's time limit.
- **A console window flashes briefly when a job starts on Windows**: agy's own background updater causes it. On the first agy start more than 15 minutes after its last update check, agy launches an updater that runs `agy --version` in a new console window ([google-antigravity/antigravity-cli#1866](https://github.com/google-antigravity/antigravity-cli/issues/1866)). The plugin starts every process with a hidden window but cannot reach this one; it does not affect the job and appears at most once every 15 minutes.

## Development

```bash
# Unit and end-to-end tests against a fake agy (no quota)
npm test

# Smoke test against the real agy (spends quota)
# Git Bash / POSIX:
AGY_SMOKE=1 npm run smoke
```

```powershell
# Smoke test in Windows PowerShell:
$env:AGY_SMOKE = '1'; npm run smoke
```

The design and implementation details are in [docs/design.md](docs/design.md).

## License

MIT. See [LICENSE](LICENSE).
