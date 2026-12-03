---
name: agy
description: Use Google Antigravity (the agy CLI) as a second model from Claude Code: independent plans, reviews, research, delegated edits and session handoff through the /agy:* commands. TRIGGER when the user asks to consult agy, Antigravity or Gemini, wants a second model's plan, review or opinion, or wants to hand work over to agy. Do not use it on your own initiative for tasks the user did not ask to send to agy.
---

# agy-cc: a second model in Claude Code

agy is Google's Antigravity CLI. This plugin runs it headlessly in the workspace root and returns its answer. It is a second opinion from another model, not ground truth: attribute its output to agy and apply your own judgment.

## Commands

| Command | Use it for | Default level | Allowed levels |
|---|---|---|---|
| `/agy:ask` | a one-shot question | read | read, write, auto |
| `/agy:plan` | an independent plan for the task at hand | read | read, write, auto |
| `/agy:research` | a sourced answer using web search | read | read, write, auto |
| `/agy:review` | review of uncommitted work, or `--base <ref>` | read | read only |
| `/agy:adversarial-review` | challenging the design and assumptions | read | read only |
| `/agy:rescue` | delegating an edit to agy | write | read, write, auto |
| `/agy:transfer` | continuing the current work in an agy conversation | read (first turn) | read only, then user's own settings |
| `/agy:status` `/agy:result` `/agy:cancel` | detached jobs (`--detach`) | - | - |
| `/agy:conversations` `/agy:cleanup` | inspect, release or delete plugin-created agy conversations | - | - |
| `/agy:models` `/agy:model` | the account's models; the default model | - | - |
| `/agy:setup` `/agy:install` `/agy:update` | health check, install, update | - | - |

The run commands (ask through transfer) run as Claude Code background tasks (`run_in_background`) with no time limit: you keep working while agy works, and Claude Code reports when it ends. With `--detach` a run is a detached job outside Claude Code's task management instead; the command returns its id at once, and status, result and cancel handle it. The other commands return quickly and run in the foreground.

## Access levels

Every run is confined by per-run agy settings passed via `--settings` (not written to agy's global config), and the same rules are stated to agy at the top of its prompt.

- **read**: no file writes; commands run in a sandbox with the workspace mounted read-only; web search, web pages and the browser are allowed; MCP is off; secret files (`.env`, keys, certificates, `secrets/`, `credentials/`) are blocked on disk (contents already staged in the git index or committed to git history remain readable via git objects, a known drawback defended only by the session policy).
- **write**: edits inside the workspace; commands run in the sandbox; local git state and history commands (including `git add`) plus push/publishing commands are blocked, and writing to `.git` (including real git dirs in linked worktrees and any alternate `GIT_INDEX_FILE`) is blocked; if `.git` write protection cannot be established (e.g. path contains `[` / `]` or git metadata lookup fails), any command running at the write level stops and warns; ask the user before continuing, and if they agree, create a fresh input file with `new-input` holding `--allow-unprotected-git` (write level only) plus the original arguments/brief and re-run; MCP is off; secret files are readable unless `--protect-sensitive` is passed.
- **auto**: agy's own automatic approvals; MCP is allowed, local git operations (including `git fetch` / `git pull`) are left to agy's own sandbox and safety checks, while push and publishing commands (`git push`, `gh`, package publish) remain blocked; secret files are readable unless `--protect-sensitive` is passed, and even then a command agy lets run outside its sandbox can still read them. It can write outside the workspace.

agy documents that sandboxed commands can write the workspace, but the agy CLI currently mounts it read-only for them on Linux headless runs (agy issue #1305) and on Windows. At the write and auto levels, agy's file edits still land, while steps that write through a command (installs, builds, formatters, tests that write caches) can come back as left undone. Offer to run those steps yourself instead of raising the level.

Only the user raises the level or confirms `--allow-unprotected-git`. Never add `--write`, `--auto` or `--allow-unprotected-git` on your own, and never retry a read run at a higher level to get past a block; tell the user instead.

## Writing a plan brief

A second plan is useful because it is independent. State the problem, never the answer: goal and why, context with file paths, hard constraints with their reasons, soft preferences with the room they leave, acceptance criteria, open points. Leave out your own approach and anything hinting at it. After agy answers, compare: agreements, differences and why, what each plan misses; then let the user decide.

## Reading the output

The output starts with an `[agy] starting …` line naming the command, model, effort and level, and ends with `[agy]` lines: the model and effort (without `--model`, `agy's current model`, the one selected in agy's own CLI, named when agy's settings record it), the level, the conversation and job ids, any tool calls blocked by policy, and workspace change checks (listed when a git snapshot detects edits, or explicitly noted as unavailable outside git / if git fails). Files changed during a read run are unexpected; point them out. An attached run has no time limit; where Claude Code limits background tasks (unattended sessions such as `claude -p`), use `--detach` for long work, then `/agy:status <id>` and `/agy:result <id>`. Follow-ups go to the same agy conversation with `--resume`: a bare `--resume` continues the latest agy conversation of this Claude Code session only (if it has none, the run stops; find another session's conversation with `/agy:conversations --workspace` and pass its id); cross-command and external UUID resumes include the new command's role.

## Local storage and privacy

Everything agy reads (prompts, code, diffs, the transcript in a transfer) goes to Google. Warn the user before sending confidential material. The plugin keeps job records (settings, prompts, outputs, and transfer transcript copies) and the conversation ledger under `~/.agy-cc/` (overridable with `AGY_CC_HOME`). `/agy:cleanup` and `/agy:conversations clean` delete agy's own saved conversations, never the user's handoff or external conversations.
