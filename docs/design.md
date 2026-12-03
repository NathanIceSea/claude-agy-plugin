# agy-cc: design notes

## Goals

agy-cc lets Claude Code use Google's agy CLI as a second model. It serves two needs:

- **A second perspective:** a model from another vendor writes an independent plan, reviews a change or researches a question, and the user decides between the two opinions.
- **Sharing the work:** Claude delegates a concrete change to agy, or hands a whole piece of work over to an interactive agy conversation.

Two principles shape everything below. The plugin builds only on agy's public command-line interface and settings, never on agy's internal storage or user interface. And whatever agy is allowed to do, the plugin sets the boundary of every job explicitly and states the same boundary to agy.

## Overview

### Components

- **Run commands** (ask, plan, research, review, adversarial review, rescue, transfer) hand the user's raw arguments to the runtime. For plan and transfer, Claude first writes a plan brief or a handoff brief. Claude runs them as Claude Code background tasks, so it can keep working while agy works and is told when a job ends; waiting on agy in the foreground would block Claude for the whole run.
- **Admin commands** (status, result, cancel, conversations, cleanup, models, model, setup, install, update) return quickly and run in the foreground. They hand their raw arguments over the same way, and each parses them against its own allowlist. Cleanup commands always start with a read-only preview, so nothing is deleted without a confirmation.
- **The current Claude Code session** comes from Claude Code itself, which gives every command it runs the session id (`CLAUDE_CODE_SESSION_ID`) and updates it on `/clear`. The runtime uses it to file jobs and conversations under their session.
- **The SessionStart hook** exports the current session's transcript path, which Claude Code gives only to hooks and which a handoff uses, and the session id, which the runtime uses only when Claude Code does not provide one (older versions). It adds nothing to the conversation and never delays startup.
- **The runtime** is one Node.js program with no third-party dependencies.

### Life of a job

- The runtime reads the raw arguments and validates them.
- It resolves the workspace, the access level, the model and effort, and whether the job continues an existing conversation.
- It builds a one-job agy settings file and the session policy from the same inputs, and assembles the prompt.
- It prints the start line (attached) or a start receipt (detached) before agy runs.
- It runs agy in headless mode in the workspace, reads the event stream, and continues the conversation once if a soft denial left the turn without an answer.
- It records the job, updates the conversation ledger, and prints the answer followed by the info lines.

### How arguments arrive

Every command that takes user arguments first writes them to a temporary input file, which the runtime reads and deletes. Raw user input therefore never passes through a shell command line, and shell quoting differences cannot change it. The runtime validates the arguments against each subcommand's specification: it rejects unknown options, values on boolean options, a missing value that would swallow the next option, and mutually exclusive access levels or secret-file switches. An option whose value is optional (the conversation to continue) looks ahead only for a valid id, so the request text that follows is never taken for it, including sentences with apostrophes.

## Access levels

### The three levels

Every job runs at one of three access levels. Each command declares a default level and the levels it allows; review, adversarial review and transfer allow only the read level and reject an upgrade.

| Level | Used for | Boundary |
|---|---|---|
| read | questions, plans, research, reviews, the first turn of a handoff | no file writes; commands run in the sandbox with the workspace read-only to them; web and browser allowed; MCP off; secret files on disk blocked by default |
| write | delegated changes | file writes inside the workspace only; writing the git directory blocked (including the real git and common directories a linked worktree resolves to, and an alternate index file outside them); commands run in the sandbox; command deny rules for local git state and history commands and for push and publish commands; MCP off; secret files readable by default |
| auto | when the user explicitly wants agy to finish on its own, local git included | agy's own automatic approvals decide, and agy may write outside the workspace; MCP on; local git operations not restricted by the plugin and left to agy's own sandbox and safety checks; command deny rules for push and publish commands; secret files readable by default |

Only the user raises the level; neither the plugin nor Claude raises it to get past a block.

**Write and auto compared:** the write level keeps agy inside the workspace and the sandbox, blocks the git directory, and denies direct calls of local git rewrites and of push and publish commands, so version control stays with the user and Claude. The auto level hands execution and write decisions to agy and enables MCP; local git operations are up to agy's own sandbox and safety checks, while direct calls of irreversible push and publish commands stay denied.

The two deny lists:
- **Local git rewrites (write level only):** `git add`, `commit`, `pull`, `fetch`, `reset`, `checkout`, `switch`, `rebase`, `merge`, `cherry-pick`, `revert`, `stash`, `tag`, `clean`, `branch`;
- **Push and publish (write and auto levels):** `git push`, `gh`, `npm publish`, `pnpm publish`, `yarn publish`, `cargo publish`, `twine upload`, `docker push`.

**When the git directory cannot be protected:** if the workspace path contains glob characters, or the git metadata lookup fails, the write level cannot build its git directory rules. The runtime stops and warns before starting agy instead of silently running with less protection. The user may then allow the run explicitly with a switch that exists only for the write level; the session policy and the info lines then say that the protection is off.

### How a level becomes settings

**One job, never saved:** a level becomes an agy settings file passed to that job only; agy never writes it back to the user's global settings. The plugin keeps the settings, prompt, log and output of each job in its local data directory for inspection.

**Mode, tool permission and sandbox are always set:** the settings always state both the agent mode and the tool permission, because together they decide how an action that no rule covers is handled. Leaving one out would let the user's global settings fill it in, and the same level would behave differently for different users. The terminal sandbox switch is set explicitly at every level for the same reason.

The values per level:
- **read and write:** with a sandbox, the tool permission is "proceed in sandbox", so commands run in the sandbox without asking; the two levels differ by agent mode and deny rules.
- **Where read-only comes from:** a rule denying every file write makes agy's sandbox mount the workspace read-only, so the read level can allow every command; writes and redirections fail with an ordinary access-denied error.
- **auto:** the tool permission is the default "request review", so a user's global "strict" or "always proceed" cannot change how auto mode behaves; the sandbox is turned on explicitly because auto mode relies on it to approve commands inside it; the "no access outside the workspace" switch is left out because auto mode ignores it.

**Avoiding soft denials:** in a headless run, an action that needs an approval nobody can give is soft-denied, and agy then ends the turn, usually without an answer. An action that hits an explicit deny rule is different: the model receives an error and can finish the task another way. Every level therefore makes common actions either explicitly allowed or explicitly denied instead of relying on soft denials.

**Rule precedence:** agy applies deny over ask over allow, so "everything except these is denied" cannot be expressed. This is also why the read level allows every command and relies on the read-only sandbox, instead of allowing a command allowlist: every command outside such a list would end in a soft denial.

**Path rules:** a path rule must be an absolute path, or a whole directory (applied recursively), free of glob characters and of CR, LF and NUL, because relative paths, globs and those characters make sandbox setup fail or make agy ignore the rule. The plugin validates secret-file rules and git directory rules the same way: a secret path that cannot be expressed is skipped, and a git directory that cannot be expressed stops a write job with a warning, as described above.

**Command deny rules on every platform:** on POSIX, agy matches command rules as prefixes of the shell-tokenized command line, which covers chained commands and quoting. On Windows (PowerShell), and on POSIX lines that cannot be tokenized (for example ones with `$(...)`), a plain prefix rule falls back to matching the whole line exactly, so a command with arguments would slip through. The plugin therefore generates, from one list of blocked commands, both the literal prefix rules and one merged RE2 regex rule without literal spaces. The regex covers direct calls at the start of a line, with arguments, tight separators or a `.exe`, `.cmd` or `.bat` suffix. It deliberately does not split chained commands or parse quotes, comments, escapes, options placed before the command name, or nested shells, which keeps false positives at zero; anything broader, including indirect execution, is bounded by the sandbox and the short session policy.

### Secret files

**Defaults:** the read level blocks secret files by default because it is a consultation and everything agy reads goes to Google. The write and auto levels leave them readable by default because real projects' tests and builds often read `.env`, and a block would make those tools fail. Either default can be changed per job.

**Patterns recognized by default:**
- `.env` and `.env.*`, except examples and templates (`.env.example`, `.env.sample`, `.env.template`, `.env.dist`, `.env.defaults`);
- certificates and private keys (`*.pem`, `*.key`, `*.p12`, `*.pfx`) and common SSH private keys (`id_rsa*`, `id_ecdsa*`, `id_ed25519*`, not the `*.pub` public keys);
- secret directories (`secrets`, `.secrets`, `credentials`, `.credentials`): any path inside one, ignored by git or not, produces a block rule for the whole directory.

The user can add, remove or exclude patterns in the plugin's configuration.

**How the workspace is scanned:** agy's rules accept neither globs nor relative paths, so the plugin finds every secret file itself and writes one absolute-path rule per hit.
- **In a git repository:** read-only git queries that do not refresh the index list tracked, untracked and ignored entries. Secret directories are recognized from the directory segments of every candidate path, and ignored directories that git collapses into one entry (other than dependency and build directories) get a bounded walk, so secret files inside them are not missed.
- **Outside a git repository:** a walk limited in depth (6 levels) and entries (20,000) that skips common dependency and build directories.
- The info lines say when a scan hits a limit.

**Disk, index and history:** the block rules work at the file-system level and bind both agy's file tools and the commands in its sandbox, but they do not reach the git index or history. Once a secret file is staged or committed, its contents live in git's object store and stay readable through git commands. This is an accepted trade-off; the session policy asks the model not to read them or work around the block.

**What the session policy says about them:** to keep the prompt from growing with the number of files, the policy states the active patterns in one line, asks the model not to read the files or work around the block, and says that access-denied errors caused by the block (in git output and directory-scanning test tools too) are expected.

### Without a sandbox

agy's terminal sandbox depends on the operating system.
- **read and write:** without a sandbox, both levels deny every command and the session policy says that commands are unavailable for this job, so the model receives clear errors and keeps working instead of stopping at a soft denial.
- **auto:** the level refuses to run. agy's auto mode relies on the sandbox to approve commands inside it; without one, agy falls back to its default mode and cannot behave as the auto level promises.

The plugin infers sandbox support from the operating system version. A probe run verifies that the terminal tool really ran and returned the probe token, and its result is saved and takes precedence over the inference. The saved result is tied to the agy executable that was probed (identified by size and modification time), so it expires when agy updates and the inference applies again until the next probe.

## Prompts

### Structure

A first prompt has five parts in this order (the material is left out when there is none):

- **Label line:** first, because agy names a conversation after the start of its first prompt, which keeps the conversation list readable.
- **Session policy:** right after the label, so agy knows its limits before it plans.
- **Role and instructions:** one per command, saying what agy is in this job and what its output should look like.
- **Material:** the plan brief, the review scope (with a filtered diff when there is no sandbox), the handoff brief and similar, possibly long.
- **Request:** last, right after the long material, where it carries the most weight.

### The session policy

The session policy and the settings of a job are built from the same level and options, so the policy always matches the real boundary; the info lines add what the policy cannot know in advance, such as a scan that hit its limit or git protection that the user turned off. The policy says three things:
- what the level allows and what it blocks;
- that these limits come from the caller's settings for this turn, not from the user stopping agy. The policy stays in the conversation history while later turns (a plugin follow-up, or the user continuing in agy directly) run under their own settings, so it says from the start that it covers only this turn;
- that a denied action must not be retried or worked around, and that the task should be finished with the allowed tools.

The read level also asks agy to describe needed changes in its answer; the write and auto levels ask it to report at the end which files it changed, how it verified them and what is left undone.

### What each command asks for

- **Ask:** a consultant. Answers directly, cites code with file paths, and answers in the language of the question.
- **Plan:** an independent planner.
  - The input is Claude's plan brief: the goal and why, context and relevant files, hard constraints and their reasons, soft preferences and the room they leave, acceptance criteria and open points. The brief deliberately leaves out Claude's own approach and any hint of an answer, because a second plan is valuable only when it is independent.
  - agy reads the code first and writes the plan plainly in the brief's language: the conclusion and key trade-offs first, then the approach, steps, risks and questions for the user, pointing out constraints in the brief that look wrong or incomplete.
  - Claude then sets the two plans side by side (agreements, differences and why, what each misses) and the user decides.
- **Research:** a researcher. The conclusion first, then evidence with sources, separating facts from inferences and saying what could not be verified.
- **Review:** a senior reviewer.
  - With a sandbox, the plugin sends the scope and an overview of the changed files (the first 200, with secret paths and git-detected renames touching a secret path left out entirely, so no secret file name is exposed). agy inspects the index, the working tree and untracked files itself with read-only git commands in the read-only sandbox, and can find files beyond the overview on its own. The one secret-file line of the session policy is the only soft protection; the review material does not repeat it.
  - Without a sandbox, the plugin collects a bounded diff itself, covering the index, the working tree and untracked files. It passes paths literally so glob characters in file names cannot match a neighboring secret file, leaves out renames with a secret path on either side, reports secret paths only as a count, and stops querying once the size limit or the deadline is reached. Untracked files are read only when they are regular files; symlinks, binary files and files over 100 KB are skipped with the reason, and the whole diff is capped at 200 KB.
  - Findings come back structured by severity and category (correctness, security, performance, maintainability, style) and are then rendered as text.
- **Adversarial review:** a challenger. Questions the design, assumptions and trade-offs, gives a concrete failure scenario for each concern, and separates certain problems from speculation.
- **Rescue:** an implementer. Keeps the change focused on the task and consistent with the project's conventions, and verifies it with the project's own tests or checks when it can.
- **Transfer:** the person taking over. Reads the handoff brief, consults the transcript copy for details, and restates the goal, the current state, the decisions made and the next steps, without starting the work. The role also tells agy that the session policy covers only this first reply and that the user's own agy settings apply once the user continues, so it must not assume it is still read-only. This needs saying because the first turn's read-only policy stays in the conversation history and would otherwise keep the model from making changes once the user continues.

### Follow-ups

**Which conversation a bare follow-up continues:** when the current Claude Code session is known, only that session's jobs count, and the latest conversation that still exists is continued; if the session has none, the job stops and tells the user to find a conversation from another session and pass its id. Two Claude Code sessions working in the same workspace therefore never continue each other's conversations by accident. When the session is unknown (neither Claude Code nor the SessionStart hook provided it), the newest conversation in the workspace is used. Handoff conversations are never picked.

**The policy on every turn:** the settings are passed again on every turn because they apply to one run only. The session policy is sent again too, because agy compacts long conversations and the first turn's policy may be compacted away, while resending costs only two or three hundred tokens.

**When the level or command changes:** if the level differs from the previous turn's, the policy declares that it replaces any earlier policy. When the command changes, or the conversation was passed as an external id with no local job history (so the previous command is unknown), the follow-up also carries the role of the current command. Transfer never continues an earlier conversation.

**What a follow-up sends:** the session policy, the role when needed, and the user's message; review commands also resend the current review scope, because a review is usually continued to review again after fixes.

## Running a job

### Starting agy

**Finding the executable:** only an explicitly configured path, the known install locations and trusted absolute `PATH` entries are searched, never the current directory, so a same-named program in the repository under review cannot be run by mistake.

**The workspace:** agy always runs in the workspace, the root of the git repository that contains the current directory, or the current directory itself when it is not in a git repository or git is missing. A git root lookup that times out or fails is an error rather than a silent fallback to a subdirectory. On Windows the path is normalized to its on-disk casing and an uppercase drive letter, matching agy's own normalization. Running every turn of a conversation in the same directory keeps follow-ups consistent and gives the path rules one base.

**One process per job:** each job is owned by one runtime process. An attached job, the default, is the command Claude runs as a Claude Code background task, so Claude Code owns its lifetime: it reports when the job ends and stops it when the user stops the task. A detached job (`--detach`) is run by a detached process outside Claude Code's task management, the command returns at once, and the job is followed with the status, result and cancel commands. The process runs agy in headless mode with stream-json output, and agy exits after its turn; it runs agy again within the same job only to continue after a soft denial or to retry a transient start error. Apart from running jobs, the plugin calls only agy's version, model list, conversation list and delete, and update commands, and it never opens interactive agy.

**Reading other commands' output:** agy's management commands (version, model list, conversation list and delete) print text for people, and git prints its errors as text, so the runtime reads them by fixed rules, the same for every command:
- The exit status decides first: a command that exits non-zero, times out or cannot start has failed, and the runtime reports its exit status and the end of its error output. The output of a failed command is never read for meaning, and an exit status of 0 is taken as success.
- A successful command's output is read by structural clues only (a row starts with a conversation id or a model slug; git's machine output uses `-z`). Output that fits no clue is unrecognized: the runtime shows it as printed, acts on nothing, and never concludes from it that something is absent.
- Where the result of an action is in doubt, it is checked against state, not against the command's message: after a failed delete, against agy's conversation list; after an install, by finding agy; after a stop, by seeing agy exit.
- Where a message must be matched, its language is fixed: git runs with `LC_ALL=C`, because "not a git repository" and other fatal errors share exit status 128, and only the message tells them apart. Paths are unaffected, as they are read with `-z` and `core.quotepath=off`.

**Passing the prompt:** short prompts go on the command line; long prompts go through standard input as stream-json. If agy exits early and writing to its input fails, the job fails with a note in the info lines instead of crashing the runtime.

### Time limits

A job has no time limit unless the user gives one. A hung agy is agy's own failure, and the user stops it like any other job, through its Claude Code task or the cancel command; a default limit would cut long legitimate work instead. Each preparation step keeps its own limit (git queries, the version check, the model list, the secret-file scan), so a stuck step fails with its own message.

- **With a time limit** (`--timeout`, at least one minimal attempt of 20 seconds): agy gets the time that is left as its own print timeout, a backstop covers a hang, and retries and the continuation after a soft denial share the same deadline; a step that no longer fits is skipped with a note. agy's exit status 3 counts as its time limit running out only when a limit was given; without one it is an ordinary failure. A timeout is reported as a failure, and any streamed partial text is kept and printed even without a final result event.
- **Unattended sessions:** Claude Code limits background tasks where nobody watches (`claude -p`, the Agent SDK, CI, cloud sessions) to 30 minutes by default and 2 hours at most. Long work there needs a detached run, which Claude Code does not limit.
- **Waiting for a detached job:** `status --wait` is a quick command run in the foreground, so it waits at most 9 minutes and then reports the job as still running.

### When a run fails

- **Soft denial:** when a turn ends with an empty answer and a denied action, and enough time remains, the plugin continues the same conversation once, telling agy that the action was denied by the policy and asking it to skip it, finish and report. This happens only once, and the outcome is the second attempt's, so a failed continuation is never recorded as success.
- **Success needs a zero exit:** a run succeeds when agy reports success and exits with status 0. A reported success with any other exit status keeps the answer but is recorded as a failure, with a note.
- **Transient errors:** errors that agy occasionally reports on Windows, such as an empty conversation id, are retried up to twice (within the deadline, when there is one).

### Stopping and cancelling

Two decisions govern this. First, a job is stopped by its owner: a cancel request only writes a cancel signal, and the process that holds the job's lock and heartbeat stops the child processes it started itself; nothing kills by a saved process id from another process, which could hit an unrelated process after the id is reused. Second, "stop requested" and "exit confirmed" are kept apart, and an exit that cannot be confirmed is reported as such.
- **Before starting:** the cancel signal is checked before agy starts and before every retry, so a cancelled job never starts.
- **Stopping as a whole:** agy and its descendants form one process group or tree. On timeout or cancel the owner first asks them to stop, checks the whole group or tree during a grace period, and then force-stops what is left, with a time cap. On Windows, when taskkill is missing or fails, only the main process is stopped and the tree's exit is marked unconfirmed.
- **Confirming the stop:** a stop counts as confirmed once agy is seen to exit, whatever the stop command reported; on Windows, taskkill fails when agy has just ended on its own (for instance from the same Ctrl+C), which is a confirmed stop.
- **Last resort:** if the exit cannot be confirmed or the output pipes stay open too long, a cap closes the pipes, stops waiting for runaway children, and writes "exit unconfirmed" both to the job status (shown by the status command) and to the info lines, so the caller can finish normally.
- **When the owner is stopped:** a stop signal to the runtime (SIGINT, SIGTERM, SIGHUP, or Ctrl+Break on Windows) is handled like a cancel: the owner stops agy, records the job as cancelled with the partial answer it received, and exits; a second signal exits at once. On Linux and macOS agy runs in its own process group, so that it can be stopped as a whole, and this handling is what stops it when Claude Code stops the task. On Windows, Claude Code stops a task by ending the process tree; no handler runs, and agy, which runs in the same tree, ends with it. A forced kill (SIGKILL, or ending the process on Windows) cannot be handled: the job stays running in its record until the next status, result, cancel or cleanup finds its heartbeat stale and records it as failed, and on Linux and macOS agy itself keeps running until it finishes.
- **Jobs that are not running:** a queued job that has not started is marked cancelled directly; a running job whose owner is gone is marked cancelled, or failed by the status check.

### Detecting changes

Before and after a job, the plugin records the workspace state with read-only git queries that do not refresh the index, each with a timeout; a failed snapshot never prevents the result from being saved. Files that changed during the job are listed at the end of the result. Outside a git repository, or when git fails, the info lines say that changes could not be checked; files ignored by git are not checked either. Any change during a read job is flagged prominently.

### Start line and info lines

**The start line:** an attached job prints "command · model · effort · level" before agy starts; a detached job puts the same text in its start receipt, and the status command shows it, so the user knows the model before agy spends any quota. A model that was passed is shown as its slug, replaced by the model agy reports when it reports one; without one, the line says "agy's current model", with its name when agy's settings record it. The effort is the explicit option, else the tier in the slug or the model's label, else "default".

**The info lines** at the end of a result give the model and effort, the level, the conversation and job ids, denied actions, the result of the change check, and notable conditions of the run, such as a secret-file scan that hit its limit, a warning that the git directory was not protected, an unavailable sandbox, a stale model list, or a reminder about conversations waiting for cleanup.

## Models

**Where the model list comes from:** agy's models change with the account plan and over time, so the plugin hard-codes no model names and reads the list from agy's own model command. That command spends no quota; its result is cached for a day and invalidated when agy updates. It needs a signed-in agy, so the health check queries it live and reports what it read: a list (so agy is signed in), a failure with agy's error (often a missing sign-in), or output it does not recognize, shown as printed with the sign-in state left unknown. An account always has models, so a successful call without a model row is unrecognized output, not an empty list. An old cache never counts as a live answer.

**Naming a model:**
- an exact slug;
- the display label;
- a family alias, which resolves to the newest version of that family on the user's account.

**Effort:** agy encodes reasoning effort in tiered slugs. When both a model and an effort are given, the plugin switches to the slug with that tier; if no such tier exists, it uses the untiered family name plus the effort option.

**The default model:** without a model, agy uses its current model, the one the user selected in agy's interactive CLI. The plugin does not pick a model for the user, because only agy knows what the account offers, and a change the user makes in agy should take effect directly. agy records the selection in its settings file, and the plugin reads only the name, for display; if nothing was ever selected, there is no record and the plugin can only call it "agy's current model". The user can set a default model and effort in the plugin's configuration; when only the model changes, the echo resolves the merged configuration, including the saved effort.

## Jobs and conversations

**Local records:** the plugin keeps, per workspace, the settings, prompt, log and output of each job and the transcript copy of each handoff, plus one global conversation ledger. On systems with permission bits, the private directories and new records are readable and writable by the current user only.

**Job states and retention:** a job moves strictly through queued, running, done, failed and cancelled. State changes hold a per-job lock; the owning process claims a queued job atomically and records its first heartbeat in the same step, and cancelled is final. A job whose owner is gone (judged under the lock from the heartbeat and a start-up grace period) is reconciled to failed whenever status, result, cancel or cleanup runs; there is no resident watchdog. Each workspace keeps the latest 50 finished jobs; pruning happens when a new job is prepared, and queued or running jobs neither count toward the limit nor get pruned.

**The conversation ledger:** every job that does not continue a conversation creates a new agy conversation, and a follow-up reuses one. agy saves each conversation as a file in its data directory, usually a few hundred KB, and keeps it until it is deleted. The plugin keeps its own ledger of the conversations it created and still manages, including the ones created by sandbox probes.
- **Never recorded:** handoff conversations, and external conversations continued by id.
- **Reading agy's list:** agy offers its conversation list only as a text table for people, so after the list command exits successfully the runtime trusts two clues and nothing else. A row is a line that starts with a conversation id (a UUID); an empty list has no such line and a first line saying that there are no conversations. A row's size and modification time are read when they have the known layout, and a row whose fields cannot be read still proves that the conversation exists but gives no activity time. Output that fits neither clue is unrecognized and is shown to the user as agy printed it; a failed command is reported with its exit status and error. An unrecognized or failed list says nothing about agy's conversations, so a format change is noticed and shown instead of misread.
- **Removed from the ledger:** when deleted by a cleanup, when the user releases one, or when a recognized agy list no longer has it. Entries created or used while the list was being read get a grace period so an older snapshot cannot remove them. An unrecognized or failed list removes nothing, so a format change cannot lose ledger entries.
- **The conversations command** lists the current Claude Code session's managed conversations by default (or another session's, the workspace's, or all), marks which have a running job and which were continued outside the plugin, and can show details, release a conversation, or delete selected ones. Deleting needs a recognized list, as cleanup does.
- **The cleanup command** selects managed conversations whose last activity in agy's own list is older than a threshold (7 days by default). A conversation whose row has no readable time is never selected by age, and is named in the preview; selecting all ignores age. An unrecognized or failed list selects nothing.
  - Preview and deletion are strictly separate. The preview never deletes; it creates a one-time confirmation token valid for 30 minutes and records each candidate's last activity and size at that moment.
  - On confirmation, the runtime first reads agy's list, which must be recognized, and only then consumes the token atomically, so a failed list query does not waste it. A batch whose delete command succeeds is deleted. When the command fails, agy may have deleted none, some or all of the batch (one unknown id makes it reject the whole command), so the runtime reads agy's list again: a conversation no longer in it counts as deleted, the rest as failed, reported with agy's error. If that list cannot be read either, the whole batch stays tracked. A conversation whose activity time was readable at the preview but no longer is, is skipped. It then compares activity and size (to the millisecond for follow-ups through the plugin; for use outside the plugin, by the precision of agy's list, seconds when shown, otherwise minutes combined with a size change) and checks the ledger and running jobs again before each batch is deleted.
  - These checks are best effort, because this is a single-user local tool and agy's CLI offers no conditional delete. The ledger and running jobs are checked before every batch, but agy's list is read once at the start, so a release or follow-up through the plugin during a batch has a very narrow window, and continuing a conversation directly in a terminal has a window from the confirmation until the last batch is deleted. The plugin does not add a cross-process reservation state machine for this.

## Handoff

agy cannot import an external session, so a handoff carries two pieces of material:
- **The handoff brief**, written by Claude: the goal, the current state, decisions made and their reasons, constraints and user preferences, next steps and key files;
- **A copy of the session transcript:** an explicitly given path first (verified to be a regular transcript file inside the Claude Code projects directory, symlinks refused); else the path Claude Code reported to the SessionStart hook for this session, when it is a regular .jsonl file. The plugin never guesses a transcript, because a guess could hand over another session; without one, the handoff relies on the brief alone and says so in the info lines.

The copy is given to agy as an additional workspace directory, so agy can consult it when needed and the original transcript is never changed. The first turn of a handoff always runs at the read level and produces a conversation id. Like every run command it runs attached unless `--detach` is given; its result ends with the command to continue, and the user then continues that conversation in a terminal under their own agy settings. The conversation is not recorded in the ledger and the plugin never cleans it up. The handoff brief and the transcript copy are kept in the local job directory and reach Google once agy reads them, so the command reminds the user before it runs.

## Known limitations

- **Soft denials end a turn:** in non-interactive mode, an action nobody can approve makes agy end the turn without an answer. The plugin's continuation softens this but cannot remove it.
- **The auto level can leave the workspace:** auto mode writes files outside the workspace; the "no access outside the workspace" setting does not stop it, and no rule can confine it.
- **The secret-file block is best effort at the auto level:** the block binds agy's file tools and commands inside the sandbox, but at the auto level agy's safety checks may let a command run outside the sandbox, where it can read a blocked file. No rule can close this; only the session policy asks agy not to work around the block.
- **Staged or committed secrets cannot be blocked by file rules:** a disk block does not reach the git index or history; only the session policy restrains reading them.
- **Secret protection works by path, not content:** detection uses file names, directory names and git's usual rename detection, not content scanning (DLP); secret content copied into an ordinarily named file is not recognized.
- **agy's conversation list is text for people:** agy has no machine-readable form of it, so the plugin depends on the two clues described under "Jobs and conversations" (a row starts with the conversation id; an empty list starts with a line saying there are none). If a later agy changes them, listing shows agy's output as printed, and cleanup and deletion select nothing until the plugin is updated; nothing is deleted or dropped by mistake.
- **The browser may be unavailable:** in non-interactive mode agy's model may not get its browser tools, so the browser allow rules may have no effect.
- **The sandbox depends on the environment:** the Windows sandbox cannot see some folders under the user profile (such as `AppData`), and toolchains of projects kept there may fail when they cannot inspect parent directories.
- **A console window may flash on Windows:** on the first agy start more than 15 minutes after its last update check, agy's background updater runs `agy --version` without hiding its window, so a console window appears briefly ([google-antigravity/antigravity-cli#1866](https://github.com/google-antigravity/antigravity-cli/issues/1866)). The plugin starts every child process with a hidden window, but this one belongs to a process agy itself starts, and agy's settings offer no way to turn the updater off; it does not affect the job.
- **The agy CLI does not yet let sandboxed commands write the workspace:** the session policy describes the behavior agy documents (at the write level, sandboxed commands may write the workspace), so the policy matches agy's stated boundary and needs no change once agy is fixed. The agy CLI currently mounts the workspace read-only for sandboxed commands instead:
  - on Linux in headless mode, see [google-antigravity/antigravity-cli#1305](https://github.com/google-antigravity/antigravity-cli/issues/1305), confirmed as a bug by the maintainers;
  - on Windows, with agy CLI 1.5.20 in both interactive and headless mode, as observed. In the Antigravity desktop app, sandboxed commands in the same folder can write the workspace while `.git` and the parent folder stay blocked, so the problem lies in how the CLI sets up the workspace for the sandbox, not in the operating system's sandbox;
  - on macOS the interactive mode has the reverse problem ([#974](https://github.com/google-antigravity/antigravity-cli/issues/974)); headless runs, which the plugin uses, are not affected.

  Where it applies, file tools still change files, while steps that write the project through a command (installing dependencies, build output, formatters that write back, tests that write caches or snapshots) fail with access-denied or read-only file system errors. At the write level such commands cannot move outside the sandbox, so the model lists them as left undone for the user or Claude to run. At the auto level agy's safety checks may let them run outside the sandbox, where they lose its isolation and are bound only by agy's safety checks and the plugin's deny rules.

## Glossary

- **Workspace:** the directory agy runs in: the root of the current git repository, or the current directory outside a repository.
- **Access level (level):** read, write or auto; decides the boundary of a job.
- **Session policy:** the text at the top of a prompt that tells agy the boundary of this turn.
- **Start line:** the line an attached job prints before agy starts, naming the command, model, effort and level.
- **Info lines:** the lines starting with `[agy]` at the end of a result, giving the model and effort, level, conversation and job ids, and notable conditions of the run.
- **Soft denial:** agy's automatic refusal of an action that needs an approval nobody can give, usually ending the turn.
- **Secret file:** a credential file recognized by its file or directory name pattern.
- **Job:** one run of a run command and its record, owned by one runtime process that runs agy in headless mode.
- **Attached job, detached job:** an attached job (the default) is the command Claude runs as a Claude Code background task, whose lifetime Claude Code owns; a detached job (`--detach`) runs in a detached process outside Claude Code's task management and is followed with status, result and cancel.
- **agy's current model:** the model agy uses when none is given: the one the user selected in agy's interactive CLI.
- **Conversation:** a resumable conversation in agy's history.
- **Conversation ledger:** the plugin's record of the agy conversations it created and still manages.
- **Claude Code session, session transcript:** one Claude Code session and its transcript file.
- **Plan brief:** the input of an independent plan, stating only the problem and never an answer.
- **Handoff brief:** the material describing where the work stands at a handoff.
