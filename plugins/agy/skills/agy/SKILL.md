---
name: agy
description: Use Google Antigravity (the agy CLI) as a second model from Claude Code — independent plans, reviews, research, delegated edits and session handoff through the /agy:* commands. TRIGGER when the user asks to consult agy, Antigravity or Gemini, wants a second model's plan, review or opinion, or wants to hand work over to agy. Do not use it on your own initiative for tasks the user did not ask to send to agy.
---

# agy — a second model in Claude Code

agy is Google's Antigravity CLI. This plugin runs it headlessly in the workspace root
and returns its answer. It is a second opinion from another model, not ground truth:
attribute its output to agy and apply your own judgment.

## Commands

| Command | Use it for | Default level |
|---|---|---|
| `/agy:ask` | a one-shot question | read |
| `/agy:plan` | an independent plan for the task at hand | read |
| `/agy:research` | a sourced answer using web search | read |
| `/agy:review` | review of uncommitted work, or `--base <ref>` | read |
| `/agy:adversarial-review` | challenging the design and assumptions | read |
| `/agy:rescue` | delegating an edit to agy | write |
| `/agy:transfer` | continuing the current work in an agy session | read, then the user's own settings |
| `/agy:status` `/agy:result` `/agy:cancel` | jobs (`--background` runs) | — |
| `/agy:models` `/agy:model` | the account's models; the default model | — |
| `/agy:setup` `/agy:install` `/agy:update` `/agy:cleanup` | maintenance | — |

## Access levels

Every run is confined by agy settings generated for that run, and the same rules are
stated to agy at the top of its prompt.

- **read** — no file writes; commands run in a sandbox with the workspace mounted
  read-only; web search, web pages and the browser are allowed; MCP is off; secret files
  (`.env`, keys, certificates) cannot be read.
- **write** — edits inside the workspace; commands run in the sandbox; no commits,
  pushes, publishing or writes to `.git`; MCP is off.
- **auto** — agy's own automatic approvals; MCP on; the same git and publishing commands
  blocked. It can write outside the workspace.

Only the user raises the level. Never add `--write` or `--auto` on your own, and never
retry a read run at a higher level to get past a block — tell the user instead.

## Writing a plan brief

A second plan is useful because it is independent. State the problem, never the answer:
goal and why, context with file paths, hard constraints with their reasons, soft
preferences with the room they leave, acceptance criteria, open points. Leave out your
own approach and anything hinting at it. After agy answers, compare: agreements,
differences and why, what each plan misses; then let the user decide.

## Reading the output

The output ends with `[agy]` lines: the model actually used, the level, the
conversation and job ids, any tool calls blocked by policy, and any files changed during
the run. Files changed during a read run are unexpected — point them out. For long work
use `--background`, then `/agy:status <id>` and `/agy:result <id>`. Follow-ups go to the
same agy conversation with `--resume`.

## Privacy

Everything agy reads — prompts, code, diffs, the transcript in a transfer — goes to
Google. Warn the user before sending confidential material.
