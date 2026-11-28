# agy — Google Antigravity for Claude Code

[English](README.md) · [简体中文](README.zh-CN.md)

Use the **agy CLI** (Google Antigravity) as a second model inside Claude Code: get an
independent plan for the task at hand, a code review, a sourced research answer, a
delegated edit, or hand the whole session over to agy. Every run is confined by a
permission level that the plugin enforces through agy's own settings.

> **Unofficial.** A community plugin, not affiliated with or endorsed by Google or
> Anthropic. It began as a fork of [alieuidsh/claude-agy-plugin](https://github.com/alieuidsh/claude-agy-plugin).

## What it does

| Command | Purpose | Default level |
|---|---|---|
| `/agy:ask` | One-shot question | read |
| `/agy:plan` | Independent plan for the current task, compared with Claude's | read |
| `/agy:research` | Research with web search, answer with sources | read |
| `/agy:review` | Review uncommitted work, or a branch with `--base <ref>` | read |
| `/agy:adversarial-review` | Challenge the design, assumptions and failure modes | read |
| `/agy:rescue` | Delegate a change; agy edits files in the workspace | write |
| `/agy:transfer` | Continue the current work in an interactive agy session | read for the first turn |
| `/agy:status` `/agy:result` `/agy:cancel` | Background jobs | — |
| `/agy:models` `/agy:model` | Models on your account; the default model | — |
| `/agy:setup` `/agy:install` `/agy:update` `/agy:cleanup` | Health check, install, update, delete old agy conversations | — |

Options shared by the run commands: `--read`, `--write`, `--auto` (access level),
`--model <slug|label|alias>`, `--effort <low|medium|high|xhigh|max>`, `--resume [id]`
(continue an agy conversation), `--background`, `--timeout <seconds>`, and
`--allow-sensitive` / `--protect-sensitive` (secret files).

## Requirements

- Claude Code with plugin support.
- Node.js 18.18 or later. The plugin has no dependencies.
- The agy CLI, version 1.5.7 or later, signed in. `/agy:install` runs Google's official
  installer after asking; afterwards run `agy` once in a terminal to sign in.
- For terminal commands inside agy runs and for the auto level: agy's terminal sandbox —
  Windows 11 24H2 with the August 2026 update or later, macOS, or Linux outside
  restricted containers. `/agy:setup --probe` checks it with one real run.

## Install

```text
/plugin marketplace add NathanIceSea/claude-agy-plugin
/plugin install agy@agy-cc
/reload-plugins
/agy:setup
```

If the commands do not appear after `/reload-plugins`, restart Claude Code.

## Access levels

Each run gets a settings object (agy's `--settings`, applied to that run only and never
saved), and the same rules are stated to agy at the top of its prompt.

| | read | write | auto |
|---|---|---|---|
| File edits | none | inside the workspace; not `.git` | agy decides; not `.git` |
| Terminal commands | in a sandbox with the workspace mounted read-only | in the sandbox | agy decides |
| Blocked commands | anything that writes | git commit/push/pull/fetch/reset/checkout/switch/rebase/merge/cherry-pick/revert/stash/tag/clean/branch, package publishing, `gh` | same as write |
| Web, browser | allowed | allowed | allowed |
| MCP | off | off | on |
| Secret files | blocked (`--allow-sensitive` lifts it) | readable (`--protect-sensitive` blocks) | readable (`--protect-sensitive` blocks) |

Version control and remote operations always stay with you and Claude. Choose `--auto`
deliberately: it relies on agy's own safety checks, may write outside the workspace, and
can use your MCP servers.

Secret files are found by name — `.env`, `.env.*` (not `.env.example` and similar),
`*.pem`, `*.key`, `*.p12`, `*.pfx`, SSH private keys — and each one is denied by its
absolute path, because agy rules accept neither globs nor relative paths. Add or remove
patterns in `~/.agy-cc/config.json`:

```json
{ "sensitive": { "add": ["*.secret"], "remove": ["*.key"], "exclude": [".env.ci"] } }
```

## Models

`/agy:models` lists what your account can use. `--model` accepts a slug
(`gemini-4-hydrogen-high`), a label (`"Gemini 4 Hydrogen (High)"`) or a family alias —
`hydrogen`, `neon`, `carbon`, `flash`, `pro`, `orchestrator`, `sonnet`, `opus`,
`gpt-oss` — which picks the newest matching family available to you. A slug that ends in
a tier already fixes the effort; with `--effort` the plugin switches to the matching
tier. Without `--model`, runs use agy's own default unless you set one with
`/agy:model`.

## Jobs and conversations

Foreground runs stop after 9 minutes (Claude Code's limit for one command is 10). Use
`--background` for long work, then `/agy:status <id>` (add `--wait` to block) and
`/agy:result <id>`. Every run is an agy conversation; `--resume` continues the newest one
in the workspace, or a given conversation or job id, and the session policy is sent
again with every turn. Each conversation takes about half a megabyte in agy's history;
`/agy:cleanup` removes the plugin's own conversations older than a week.

## Privacy

agy sends what it reads to Google: prompts, code, diffs, and for `/agy:transfer` the
copy of the Claude Code transcript. Do not use it on material you cannot share with a
third party.

## Troubleshooting

- **No answer, "blocked by policy"** — agy stops a run when a tool call needs an
  approval nobody can give. The plugin resumes the conversation once; if it still fails,
  the footer names the blocked action.
- **"sandbox configuration error"** — a permission rule agy could not use. Report it with
  the job id; the plugin only generates absolute, glob-free paths.
- **Test runners fail with EPERM / access denied in read runs** — they touch a blocked
  secret file. Use `--allow-sensitive` if that is acceptable, or run the test file
  directly.
- **Commands fail with EPERM on parent directories** — the Windows sandbox cannot inspect
  some folders under your user profile (for example `AppData`). Keep projects elsewhere.
- **Intermittent "empty conversation id" on Windows** — a known agy issue; the plugin
  retries twice.

## Development

```text
npm test                      # unit and end-to-end tests against a fake agy (no quota)
AGY_SMOKE=1 npm run smoke     # smoke test against the real agy — spends quota
```

The design is described in [docs/design.zh-CN.md](docs/design.zh-CN.md).

## License

MIT — see [LICENSE](LICENSE).
