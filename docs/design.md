# cc-agy: design notes

## Goals

cc-agy lets Claude Code use Google's agy CLI as a second model. It serves two needs:

- **A second perspective:** a model from another vendor writes an independent plan, reviews a change or researches a question, and the user decides between the two opinions.
- **Sharing the work:** Claude delegates a concrete change to agy, or hands a whole piece of work over to an interactive agy conversation.

Two principles shape everything below. The plugin builds only on agy's public command-line interface and settings, never on agy's internal storage or user interface. And whatever agy is allowed to do, the plugin sets the boundary of every job explicitly and states the same boundary to agy.

## Overview

### Components

- **Run commands** (ask, plan, research, review, adversarial review, rescue, transfer) hand the runtime the user's options and the prompt for the job: the user's own wording, or a prompt Claude writes from the user's instruction and the conversation (see "How arguments arrive"). Claude runs them as Claude Code background tasks, so it can keep working while agy works and is told when a job ends; waiting on agy in the foreground would block Claude for the whole run.
- **Admin commands** (status, result, cancel, conversations, cleanup, models, model, setup, install, update) return quickly and run in the foreground. They hand their raw arguments over the same way, and each parses them against its own allowlist. Deleting conversations takes two steps: the runtime lists the candidates, and Claude deletes only the ones the user confirms, so nothing is deleted without a confirmation.
- **The current Claude Code session** comes from Claude Code itself, which gives every command it runs the session id (`CLAUDE_CODE_SESSION_ID`) and updates it on `/clear`. The runtime uses it to file jobs and conversations under their session.
- **The SessionStart hook** exports the current session's transcript path, which Claude Code gives only to hooks and which a handoff uses, and the session id, which the runtime uses only when Claude Code does not provide one (older versions). It adds nothing to the conversation and never delays startup. Claude Code runs it again on every start, resume, `/clear` and compaction, and loads its environment file before every shell command, so the hook replaces its own earlier exports instead of appending new ones; appended exports would pile up until the file no longer fits a Windows command line.
- **The runtime** is one Node.js program with no third-party dependencies.

### Life of a job

- The runtime reads the raw arguments and validates them.
- It resolves the workspace, the access level, the model and effort, and whether the job continues an existing conversation.
- It builds a one-job agy settings file and the session policy from the same inputs, and assembles the prompt.
- It prints the start line (attached) or a start receipt (detached) before agy runs.
- It runs agy in headless mode in the workspace, reads the event stream, and continues the conversation once if a soft denial left the turn without an answer.
- It records the job, updates the conversation ledger, and prints the answer followed by the info lines.

### How arguments arrive

**Through a file:** every command that takes user arguments first writes them to a temporary input file, which the runtime reads and deletes. Raw user input therefore never passes through a shell command line, and shell quoting differences cannot change it. The file sits in a private directory the runtime creates for it (readable by the current user only on systems with permission bits), because a prompt Claude writes can carry context from the conversation; the runtime removes the directory with the file.

**Strict validation:** the runtime validates the arguments against each subcommand's specification. It rejects unknown options, values on boolean options, a missing value that would swallow the next option, and combinations that contradict each other, such as two access levels, a job id together with `--all`, or an age limit together with selecting all conversations. A contradiction is an error rather than a silent choice, so a command never does something other than what was typed.

**The prompt of a run command:** the prompt sent to agy always follows `--prompt`, which must be the last option. Everything after it, to the end of the input, is the prompt; only the surrounding whitespace is removed, so it may hold quotes, line breaks and words that look like options. Text after the options without `--prompt`, an empty prompt and `--prompt=…` are errors. Who writes the prompt is the user's choice:
- **The user's own wording:** when the arguments contain `--prompt`, Claude passes them on unchanged, and agy receives exactly that text.
- **An instruction to Claude:** without `--prompt`, the text after the options tells Claude what to send. agy cannot see the Claude Code conversation, so Claude writes a self-contained prompt from the instruction and the conversation, in the user's language, and passes it after `--prompt` together with the user's options, unchanged. What the prompt holds depends on the command: a question with its context, a task with its acceptance criteria, a plan brief, a review focus or a handoff brief. A follow-up with `--resume` is only the next message, because agy already holds the earlier turns.
- **Nothing:** ask, research and rescue ask the user what to send; plan and transfer write their brief from the conversation; reviews run without a focus.

**The conversation to continue:** `--resume` takes a value only optionally. Because the prompt can only follow `--prompt`, the word right after `--resume` is its value whenever it is not an option, and it must then be a valid conversation id (see "Jobs and conversations").

## Access levels

### The three levels

Every job runs at one of three access levels. Each command declares a default level and the levels it allows; review, adversarial review and transfer allow only the read level and reject an upgrade.

| Level | Used for | Boundary |
|---|---|---|
| read | questions, plans, research, reviews, the first turn of a handoff | no file writes; commands run in the sandbox with the workspace read-only to them; web and browser allowed; MCP off; the session policy asks agy not to open secret files |
| write | delegated changes | file writes inside the workspace only; writing the git directory blocked (including the real git and common directories a linked worktree resolves to, and an alternate index file outside them); commands run in the sandbox; command deny rules for local git state and history commands and for push and publish commands; MCP off; the session policy asks agy to treat secret files as confidential |
| auto | when the user explicitly wants agy to finish on its own, local git included | agy's own automatic approvals decide, and agy may write outside the workspace; MCP on; local git operations not restricted by the plugin and left to agy's own sandbox and safety checks; command deny rules for push and publish commands; the session policy asks agy to treat secret files as confidential |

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

**Path rules:** a path rule must be an absolute path, or a whole directory (applied recursively), free of glob characters and of CR, LF and NUL, because relative paths, globs and those characters make sandbox setup fail or make agy ignore the rule. The plugin writes path rules only for the git directories at the write level, and a git directory that cannot be expressed stops a write job with a warning, as described above.

**Command deny rules on every platform:** on POSIX, agy matches command rules as prefixes of the shell-tokenized command line, which covers chained commands and quoting. On Windows (PowerShell), and on POSIX lines that cannot be tokenized (for example ones with `$(...)`), a plain prefix rule falls back to matching the whole line exactly, so a command with arguments would slip through. The plugin therefore generates, from one list of blocked commands, both the literal prefix rules and one merged RE2 regex rule without literal spaces. The regex covers direct calls at the start of a line, with arguments, tight separators or a `.exe`, `.cmd` or `.bat` suffix. It deliberately does not split chained commands or parse quotes, comments, escapes, options placed before the command name, or nested shells, which keeps false positives at zero; anything broader, including indirect execution, is bounded by the sandbox and the short session policy.

### Secret files

**Recognized by name:** the plugin recognizes secret files by their file and directory names, ignoring case on every platform:
- `.env` and `.env.*`, except examples and templates (`.env.example`, `.env.sample`, `.env.template`, `.env.dist`, `.env.defaults`);
- certificates and private keys (`*.pem`, `*.key`, `*.p12`, `*.pfx`) and common SSH private keys (`id_rsa*`, `id_ecdsa*`, `id_ed25519*`, not the `*.pub` public keys);
- every file inside a secret directory (`secrets`, `.secrets`, `credentials`, `.credentials`).

**Asked, not blocked:** the plugin does not block secret files. agy's rules accept only absolute paths, so a block would need a scan of the whole workspace that writes one rule per file, and such a scan can never be complete: submodules and nested repositories, symbolic links, files created during the job and scan limits all escape it, and no file rule reaches the git index or history. A block with those gaps would look like a guarantee it is not. The plugin therefore makes no hard promise about secret files and uses two soft measures instead:
- **The plugin's own material:** everything agy reads goes to Google, so the review material the plugin builds itself leaves secret files out (see "What each command asks for").
- **The session policy:** the read level is a consultation, which never needs secret values, so its policy asks agy not to open, print or quote secret files, through git included, and to say so when an answer depends on one. At the write and auto levels, projects' tests and builds often read `.env`, so the policy asks agy to treat secret files as confidential and to consult them only when the task needs it, while the programs it runs read them as usual. Both name the patterns and their exceptions.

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

The session policy and the settings of a job are built from the same level and options, so the policy always matches the real boundary; the info lines add what the policy cannot know in advance, such as git protection that the user turned off. The policy says four things:
- what the level allows and what it blocks;
- how to handle secret files at this level (see "Secret files");
- that these limits come from the caller's settings for this turn, not from the user stopping agy. The policy stays in the conversation history while later turns (a plugin follow-up, or the user continuing in agy directly) run under their own settings, so it says from the start that it covers only this turn;
- that a denied action must not be retried or worked around, and that the task should be finished with the allowed tools.

The read level also asks agy to describe needed changes in its answer; the write and auto levels ask it to report at the end which files it changed, how it verified them and what is left undone.

### What each command asks for

- **Ask:** a consultant. Answers directly, cites code with file paths, and answers in the language of the question.
- **Plan:** an independent planner.
  - The input is the plan brief, which Claude writes unless the user gives their own with `--prompt`: the goal and why, context and relevant files, hard constraints and their reasons, soft preferences and the room they leave, acceptance criteria and open points. The brief deliberately leaves out Claude's own approach and any hint of an answer, because a second plan is valuable only when it is independent.
  - agy reads the code first and writes the plan plainly in the brief's language: the conclusion and key trade-offs first, then the approach, steps, risks and questions for the user, pointing out constraints in the brief that look wrong or incomplete.
  - Claude then sets the two plans side by side (agreements, differences and why, what each misses) and the user decides.
- **Research:** a researcher. The conclusion first, then evidence with sources, separating facts from inferences and saying what could not be verified.
- **Review:** a senior reviewer.
  - With a sandbox, the plugin sends the scope and an overview of the changed files (the first 200, with secret files and git-detected renames touching one left out entirely, so the material names no secret file). agy inspects the index, the working tree and untracked files itself with read-only git commands in the read-only sandbox, and can find files beyond the overview on its own; the session policy's secret-file line is what asks it to leave secret files alone, and the review material does not repeat it.
  - Without a sandbox, the plugin collects a bounded diff itself, covering the index, the working tree and untracked files. It passes paths literally so glob characters in file names cannot match a neighboring secret file, includes both sides of a rename so the diff shows it as one, leaves out renames with a secret file on either side, reports secret files only as a count, and stops querying once the size limit or the deadline is reached. Untracked files are read only when they are regular files; symlinks, binary files and files over 100 KB are skipped with the reason, and the whole diff is capped at 200 KB.
  - When every changed file in scope is a secret file, the review stops before agy starts, because the plugin has nothing it may send.
  - Findings come back structured by severity and category (correctness, security, performance, maintainability, style) and are then rendered as text.
- **Adversarial review:** a challenger. Questions the design, assumptions and trade-offs, gives a concrete failure scenario for each concern, and separates certain problems from speculation.
- **Rescue:** an implementer. Keeps the change focused on the task and consistent with the project's conventions, and verifies it with the project's own tests or checks when it can.
- **Transfer:** the person taking over. Reads the handoff brief, consults the transcript copy for details, and restates the goal, the current state, the decisions made and the next steps, without starting the work. The role also tells agy that the session policy covers only this first reply and that the user's own agy settings apply once the user continues, so it must not assume it is still read-only. This needs saying because the first turn's read-only policy stays in the conversation history and would otherwise keep the model from making changes once the user continues.

### Follow-ups

**Which conversation a bare follow-up continues:** when the current Claude Code session is known, only that session's jobs count, and the latest conversation that still exists is continued; if the session has none, the job stops and tells the user to find a conversation from another session and pass its id. Two Claude Code sessions working in the same workspace therefore never continue each other's conversations by accident. When the session is unknown (neither Claude Code nor the SessionStart hook provided it), the newest conversation in the workspace is used. Handoff conversations are never picked.

**The policy on every turn:** the settings are passed again on every turn because they apply to one run only. The session policy is sent again too, because agy compacts long conversations and the first turn's policy may be compacted away, while resending costs only two or three hundred tokens.

**When the level or command changes:** if the level differs from the previous turn's, the policy declares that it replaces any earlier policy. When the command changes, or the conversation was passed as an external id with no local job history (so the previous command is unknown), the follow-up also carries the role of the current command. Transfer never continues an earlier conversation.

**What a follow-up sends:** the session policy, the role when needed, and the follow-up message; review commands also resend the current review scope, because a review is usually continued to review again after fixes.

## Running a job

### Starting agy

**Finding the executable:** only an explicitly configured path, the known install locations and trusted absolute `PATH` entries are searched, never the current directory, so a same-named program in the repository under review cannot be run by mistake.

**The workspace:** agy always runs in the workspace, the root of the git repository that contains the current directory, or the current directory itself when it is not in a git repository or git is missing. A git root lookup that times out or fails is an error rather than a silent fallback to a subdirectory. On Windows the path is normalized to its on-disk casing and an uppercase drive letter, matching agy's own normalization. Running every turn of a conversation in the same directory keeps follow-ups consistent and gives the path rules one base.

**One process per job:** each job is owned by one runtime process. An attached job, the default, is the command Claude runs as a Claude Code background task, so Claude Code owns its lifetime: it reports when the job ends and stops it when the user stops the task. A detached job (`--detach`) is run by a detached process outside Claude Code's task management, the command returns at once, and the job is followed with the status, result and cancel commands. The process runs agy in headless mode with stream-json output, and agy exits after its turn; it runs agy again within the same job only to continue once after a soft denial. A job never reruns a request: whether a failed run had already acted (edited files, made a commit) cannot be told from its error output, so a rerun could do the work twice, and an occasional start error is reported for the user to run the command again. Apart from running jobs, the plugin calls only agy's version, model list, conversation list and delete, and update commands, and it never opens interactive agy.

**Reading other commands' output:** agy's management commands (version, model list, conversation list and delete) print text for people, and git prints its errors as text, so the runtime reads them by fixed rules, the same for every command:
- The exit status decides first: a command that exits non-zero, times out or cannot start has failed, and the runtime reports its exit status (or the signal that ended it) and the end of its error output. The output of a failed command is never read for meaning, and an exit status of 0 is taken as success.
- A successful command's output is read by structural clues only (a conversation row starts with a conversation id; a model row is a slug and a label separated by a tab; git's machine output uses `-z`). Output that fits no clue is unrecognized: the runtime shows it as printed, acts on nothing, and never concludes from it that something is absent.
- Where the result of an action is in doubt, it is checked against state, not against the command's message: after a failed delete, against agy's conversation list; after an install, by finding agy; after a stop, by seeing agy exit and its process group or tree gone.
- Where a message must be matched, its language is fixed: git runs with `LC_ALL=C`, because "not a git repository" and other fatal errors share exit status 128, and only the message tells them apart. Paths are unaffected, as they are read with `-z` and `core.quotepath=off`.

**Passing the prompt:** short prompts go on the command line; long prompts go through standard input as stream-json. If agy exits early and writing to its input fails, the job fails with a note in the info lines instead of crashing the runtime.

### Time limits

A job has no time limit unless the user gives one. A hung agy is agy's own failure, and the user stops it like any other job, through its Claude Code task or the cancel command; a default limit would cut long legitimate work instead. Each preparation step keeps its own limit (git queries, the version check, the model list), so a stuck step fails with its own message.

- **With a time limit** (`--timeout`, at least one minimal attempt of 20 seconds): agy gets the time that is left as its own print timeout, a backstop covers a hang, and the continuation after a soft denial shares the same deadline; when it no longer fits, it is skipped with a note. agy's exit status 3 counts as its time limit running out only when a limit was given; without one it is an ordinary failure. A timeout is reported as a failure, and any streamed partial text is kept and printed even without a final result event.
- **Unattended sessions:** Claude Code limits background tasks where nobody watches (`claude -p`, the Agent SDK, CI, cloud sessions) to 30 minutes by default and 2 hours at most. Long work there needs a detached run, which Claude Code does not limit.
- **Waiting for a detached job:** `status --wait` is a quick command run in the foreground, so it waits at most 9 minutes and then reports the job as still running.

### When a run fails

- **Soft denial:** when a turn ends with an empty answer and a denied action, and enough time remains, the plugin continues the same conversation once, telling agy that the action was denied by the policy and asking it to skip it, finish and report. An answer in the structured output counts as an answer, and no continuation starts once the job has been asked to stop. This happens only once, and the outcome is the second attempt's, so a failed continuation is never recorded as success.
- **Success needs a zero exit:** a run succeeds when agy reports success and exits with status 0. A reported success with any other exit status keeps the answer but is recorded as a failure, with a note.
- **Partial answers:** text agy streamed before a failure result, a timeout or a stop is kept and shown as a partial answer, so what agy already said is not lost with the error.

### Stopping and cancelling

Two decisions govern this. First, a job is stopped by its owner: a cancel request only writes a cancel signal, and the process that holds the job's lock and heartbeat stops the child processes it started itself; nothing kills by a saved process id from another process, which could hit an unrelated process after the id is reused. Second, "stop requested" and "exit confirmed" are kept apart, and an exit that cannot be confirmed is reported as such.
- **Before starting:** the cancel signal is checked before agy starts and before the continuation after a soft denial, so a cancelled job starts nothing.
- **Stopping without blocking:** agy and its descendants form one process group (Linux and macOS) or tree (Windows). The owner stops them with its event loop running throughout, so it keeps answering signals and writing progress, and Node reaps agy as soon as it exits; a process that has exited but has not been reaped still counts as alive to a liveness check, so a blocking wait would see agy alive for the whole grace period.
  - **Linux and macOS:** the owner sends SIGTERM to the group and checks about every 100 ms until the group is gone, for up to five seconds; then it sends SIGKILL to what is left and waits up to two more seconds.
  - **Windows:** the owner runs taskkill for the tree, hidden and with a time limit, and waits for agy to exit. When taskkill is missing or fails while agy still runs, only the main process is stopped. Once agy is known to have exited, nothing uses its process id again, neither a stop nor a second stop signal, because Windows may already have given the id to an unrelated process; what agy left behind is handled as the last resort below.
- **Confirming the stop:** a stop counts as confirmed only when agy has exited and its group is gone (Linux and macOS), or when agy has exited after taskkill succeeded (Windows). On Windows, taskkill also fails when agy has just ended on its own, for instance from the same Ctrl+C; the runtime tells this case apart by agy's exit, not by taskkill's message, and counts it as confirmed. Stopping only the main process leaves the tree unconfirmed.
- **Last resort:** a runaway descendant can hold agy's output pipes open after agy exits. After a stop the owner waits up to two seconds for them to close; if they stay open, it closes all its pipes to agy, the prompt pipe included (a prompt write agy never read would otherwise keep the runtime alive), stops waiting for the child, marks the job's exit as unconfirmed, which the status command shows, and says so in the info lines, so the caller can finish normally. When agy ends on its own but its pipes stay open, the owner treats what is left as a stop: on Linux and macOS it stops the rest of the group as above, and on Windows, where the tree of an ended process cannot be found, it closes the pipes and reports the exit as unconfirmed. A job therefore never hangs on a process agy left behind.
- **When the owner is stopped:** a stop signal to the runtime (SIGINT, SIGTERM, SIGHUP, or Ctrl+Break on Windows) is handled like a cancel: the owner stops agy, records the job as cancelled with the partial answer it received, and exits; a second signal force-stops agy's group or tree without waiting and exits at once. On Linux and macOS agy runs in its own process group, so that it can be stopped as a whole, and this handling is what stops it when Claude Code stops the task. On Windows, Claude Code stops a task by ending the process tree; no handler runs, and agy, which runs in the same tree, ends with it. A forced kill (SIGKILL, or ending the process on Windows) cannot be handled: the job stays running in its record until the next status, result, cancel or cleanup finds its heartbeat stale and records it as failed, and on Linux and macOS agy itself keeps running until it finishes.
- **Jobs that are not running:** a queued job that has not started is marked cancelled directly; a running job whose owner is gone is marked cancelled, or failed by the status check.

### Detecting changes

Before and after a job, the plugin records the workspace state with read-only git queries that do not refresh the index, each with a timeout; a failed snapshot never prevents the result from being saved. The state is the changed and untracked files with their size and modification time, plus HEAD, because a commit made during the job (at the auto level) leaves a clean working tree that the file list alone would show as unchanged. Files that changed during the job are listed at the end of the result, including the files changed between the two HEADs; when HEAD moved, the info lines also name both commits and, when HEAD moved forward, the number of new commits. Outside a git repository, or when git fails, the info lines say that changes could not be checked; files ignored by git are not checked either. Any change during a read job is flagged prominently.

### Start line and info lines

**The start line:** an attached job prints the command, the model and effort, and the level before agy starts; a detached job puts the same text in its start receipt, and the status command shows it, so the user knows the model before agy spends any quota. The model and effort are written as described under "How a model is shown".

**The info lines** at the end of a result give the model and effort, the level, the conversation and job ids, denied actions, the result of the change check, and notable conditions of the run, such as a warning that the git directory was not protected, an unavailable sandbox, an exit that could not be confirmed, an agy version that could not be read, a stale model list, or a reminder about conversations waiting for cleanup.

## Models

**Where the model list comes from:** agy's models change with the account plan and over time, so the plugin hard-codes no model names and reads the list from agy's own model command, one slug and label per row, separated by a tab. That command spends no quota; its result is cached for a day and invalidated when agy updates. It needs a signed-in agy, so the health check queries it live and reports what it read: a list (so agy is signed in), a failure with agy's error (often a missing sign-in), or output it does not recognize, shown as printed with the sign-in state left unknown. An account always has models, so a successful call without a model row is unrecognized output, not an empty list. An old cache never counts as a live answer.

**The version check:** agy's version is read the same way, with the same three outcomes: a version, a failure with agy's error, or unrecognized output shown as printed. The health check passes only with a readable version at or above the supported minimum; a job still runs when the version cannot be read, and its info lines say so.

**Naming a model:** a model is named by its slug, agy's canonical name for it, or by a family alias, a shorthand that resolves to the newest version of that family on the user's account. agy always receives a slug. The display label is agy's name for people: it contains spaces and parentheses and names the same model as the slug, so accepting it would give one model two input forms. A label, or any other value not shaped like a slug, is rejected with the matching slug suggested when the cached list knows the label; the plugin's saved default is checked the same way. A slug-shaped name that is not in the list goes to agy, which validates it, because the list can lag behind the account.

**Effort:** agy encodes reasoning effort in tiered slugs. When both a model and an effort are given, the plugin switches to the slug with that tier; if no such tier exists, it uses the untiered family name plus the effort option.

**How a model is shown:** every echo of a model has the same form, so the user sees one name for one model. The model is named by its slug, and the name comes from the most reliable source available. agy's report comes first when it is a slug or a label the cached list maps to a slug, because it names the model that actually ran. Next comes the slug passed to agy. Then comes agy's report as agy printed it: when the command named no model, a report the list cannot map still names what ran, so it takes precedence over agy's settings. Last comes agy's current model as recorded in its settings, by slug when the list maps it, else as recorded. Labels are looked up only in the cached list, never by a live query, since showing a name should cost nothing. A model the command did not name is marked as a default, "plugin default" or "agy's current model", so the user can tell a choice from a fallback. The effort is stated once. A tiered slug, or a label that ends in a tier, already carries it, so a separate effort appears only when the name carries none: the effort in use (marked "plugin default" when it comes from the configuration), or "default" when agy decides. When the name carries a tier other than the requested effort, as when agy reports a different tier, the name keeps its tier and an info line names both, so the mismatch is visible without two efforts in one line.

**The default model:** without a model, agy uses its current model, the one the user selected in agy's interactive CLI. The plugin does not pick a model for the user, because only agy knows what the account offers, and a change the user makes in agy should take effect directly. agy records the selection in its settings file, and the plugin reads only the name, for display; if nothing was ever selected, there is no record and the plugin can only call it "agy's current model". The user can set a default model and effort in the plugin's configuration, change the effort alone, or reset both; a default given as an alias is saved as the alias, so it follows new versions of the family, and when only the model changes, the echo resolves the merged configuration, including the saved effort.

## Jobs and conversations

**Local records:** the plugin keeps, per workspace, the settings, prompt, log and output of each job and the transcript copy of each handoff, plus one global conversation ledger. On systems with permission bits, the private directories and new records are readable and writable by the current user only.

**Job states and retention:** a job moves strictly through queued, running, done, failed and cancelled. State changes hold a per-job lock; the owning process claims a queued job atomically and records its first heartbeat in the same step, and cancelled is final. A job whose owner is gone (judged under the lock from the heartbeat and a start-up grace period) is reconciled to failed whenever status, result, cancel or cleanup runs; there is no resident watchdog. Each workspace keeps the latest 50 finished jobs; pruning happens when a new job is prepared, and queued or running jobs neither count toward the limit nor get pruned.

**The conversation ledger:** every job that does not continue a conversation creates a new agy conversation, and a follow-up reuses one. agy saves each conversation as a file in its data directory, usually a few hundred KB, and keeps it until it is deleted. The plugin keeps its own ledger of the conversations it created and still manages, including the ones created by sandbox probes.
- **Never recorded:** handoff conversations, and external conversations continued by id.
- **Reading agy's list:** agy offers its conversation list only as a text table for people, so after the list command exits successfully the runtime trusts two clues and nothing else. A row is a line that starts with a conversation id (a UUID); an empty list has no such line, and its first line is the sentence agy prints for an empty list, "No saved conversations found." (in any case, with or without the period). A looser match would also take an error such as "No access to saved conversations." for an empty list. A row's size and modification time are read when they have the known layout, and a row whose fields cannot be read still proves that the conversation exists but gives no activity time. Output that fits neither clue is unrecognized and is shown to the user as agy printed it; a failed command is reported with its exit status and error. An unrecognized or failed list says nothing about agy's conversations, so a format change is noticed and shown instead of misread.
- **Removed from the ledger:** when deleted, when the user releases one, or when a recognized agy list no longer has it. Entries created or used while the list was being read get a grace period so an older snapshot cannot remove them. An unrecognized or failed list removes nothing, so a format change cannot lose ledger entries.
- **Conversation ids:** a conversation is named by its full UUID or by a short id of 6 to 8 hexadecimal digits, a prefix of the UUID; lists show the first 8. The same rule applies to the conversations actions the user gives (show, release and clean) and to `--resume`, and short ids are resolved against the whole ledger, so an id means the same conversation whatever scope a list showed. An ambiguous short id is an error that lists the matching UUIDs. The conversations actions work only on managed conversations; `--resume` also continues an external conversation, by its full UUID only, since no record could resolve a prefix of it. The delete step that follows a confirmation takes full UUIDs only, so what it deletes is exactly what the user confirmed. Job ids are not conversation ids.
- **The conversations command** lists the current Claude Code session's managed conversations by default (or another session's, the workspace's, or all), marks which have a running job and which were continued outside the plugin, and can show details, release a conversation (which needs no query to agy, as the conversation stays in agy's history), or select conversations to delete, by id or by scope.
- **The cleanup command** selects managed conversations whose last activity in agy's own list is older than a threshold (7 days by default). A conversation whose row has no readable time is never selected by age, and is named in the output; selecting all ignores age. An unrecognized or failed list selects nothing.

**Deleting conversations:** deletion is permanent, so selection and deletion are separate steps with the user's decision between them.
- **Selection:** the conversations command (by id or scope) and the cleanup command delete nothing. They list the candidates with their full UUID, short id, command, last activity and where that time comes from, size, marks and request preview, so the user can tell them apart. Conversations with a running job that the selection would otherwise include are left out and named. Conversations a recognized list no longer has are dropped from the ledger and named, unless a job is running in them or they were created or used while the list was being read, since agy's list may not show them yet. Every id given to the conversations command ends up either as a candidate or named with the reason it was left out, so nothing the user asked for disappears silently. Selection by id or scope can fall back to the ledger when agy's list cannot be read, saying so; selection by age cannot, since it needs agy's times.
- **Confirmation:** Claude asks the user with AskUserQuestion. With up to four candidates, the user ticks the ones to delete; the question offers no preselection, so nothing is deleted by default. The answer comes back as the chosen labels, so each label names exactly one candidate: its short id and command, with the short id lengthened where two labels would otherwise match. With more, Claude lists them all and offers deleting all or cancelling, and the user can name ids to keep. Claude passes only the confirmed full UUIDs to the delete step, so what was confirmed is exactly what is deleted.
- **Deletion:** the delete step works on a best-effort basis. It skips ids the plugin does not manage, ids with a running job, and ids a recognized agy list no longer has, which it drops from the ledger. It deletes the rest in batches of 50. When a batch's delete command fails, agy may have deleted none, some or all of it (one unknown id makes it reject the whole command), so the runtime reads agy's list again: a conversation no longer in it counts as deleted, the rest as failed, reported with agy's error. When that list cannot be read, it deletes the batch's ids one at a time, so one bad id cannot block the others. Only conversations known to be deleted or gone leave the ledger; an uncertain one stays tracked.
- **No reservation:** this is a single-user local tool and agy's CLI offers no conditional delete, so the plugin does not reserve the confirmed conversations. It re-checks its own running jobs before each batch; a conversation continued directly in agy between the confirmation and the deletion is deleted as confirmed.

## Handoff

agy cannot import an external session, so a handoff carries two pieces of material:
- **The handoff brief**, written by Claude unless the user gives their own with `--prompt`: the goal, the current state, decisions made and their reasons, constraints and user preferences, next steps and key files;
- **A copy of the session transcript:** an explicitly given path first (verified to be a regular transcript file inside the Claude Code projects directory, symlinks refused); else the path Claude Code reported to the SessionStart hook for this session, when it is a regular .jsonl file. The plugin never guesses a transcript, because a guess could hand over another session; without one, the handoff relies on the brief alone and says so in the info lines.

The copy is given to agy as an additional workspace directory, so agy can consult it when needed and the original transcript is never changed. The first turn of a handoff always runs at the read level and produces a conversation id. Like every run command it runs attached unless `--detach` is given; its result ends with the command to continue, and the user then continues that conversation in a terminal under their own agy settings. The conversation is not recorded in the ledger and the plugin never cleans it up. The handoff brief and the transcript copy are kept in the local job directory and reach Google once agy reads them, so the command reminds the user before it runs.

## Known limitations

- **Soft denials end a turn:** in non-interactive mode, an action nobody can approve makes agy end the turn without an answer. The plugin's continuation softens this but cannot remove it.
- **The auto level can leave the workspace:** auto mode writes files outside the workspace; the "no access outside the workspace" setting does not stop it, and no rule can confine it.
- **Secret files are protected by request only:** nothing blocks agy from reading a secret file. The plugin keeps secret files out of the material it builds, and the session policy asks agy to leave them alone, which a model may not follow. Detection uses names, not content, so secret content copied into an ordinarily named file is not recognized.
- **agy's conversation list is text for people:** agy has no machine-readable form of it, so the plugin depends on the two clues described under "Jobs and conversations" (a row starts with the conversation id; an empty list starts with agy's sentence for it). If a later agy changes them, listing shows agy's output as printed and cleanup selects nothing until the plugin is updated; selection by id still works from the ledger, and the delete step falls back to deleting one id at a time. Nothing is dropped from the ledger by mistake.
- **The browser may be unavailable:** in non-interactive mode agy's model may not get its browser tools, so the browser allow rules may have no effect.
- **The sandbox depends on the environment:** the Windows sandbox cannot see some folders under the user profile (such as `AppData`), and toolchains of projects kept there may fail when they cannot inspect parent directories.
- **A console window may flash on Windows:** on the first agy start more than 15 minutes after its last update check, agy's background updater runs `agy --version` without hiding its window, so a console window appears briefly ([google-antigravity/antigravity-cli#1866](https://github.com/google-antigravity/antigravity-cli/issues/1866)). The plugin starts every child process with a hidden window, but this one belongs to a process agy itself starts, and agy's settings offer no way to turn the updater off; it does not affect the job.

## Glossary

- **Workspace:** the directory agy runs in: the root of the current git repository, or the current directory outside a repository.
- **Access level (level):** read, write or auto; decides the boundary of a job.
- **Session policy:** the text at the top of a prompt that tells agy the boundary of this turn.
- **Start line:** the line an attached job prints before agy starts, naming the command, model, effort and level.
- **Info lines:** the lines starting with `[agy]` at the end of a result, giving the model and effort, level, conversation and job ids, and notable conditions of the run.
- **Soft denial:** agy's automatic refusal of an action that needs an approval nobody can give, usually ending the turn.
- **Secret file:** a credential file recognized by its name (a secret-file pattern and none of its exceptions) or by sitting inside a secret directory.
- **Job:** one run of a run command and its record, owned by one runtime process that runs agy in headless mode.
- **Attached job, detached job:** an attached job (the default) is the command Claude runs as a Claude Code background task, whose lifetime Claude Code owns; a detached job (`--detach`) runs in a detached process outside Claude Code's task management and is followed with status, result and cancel.
- **agy's current model:** the model agy uses when none is given: the one the user selected in agy's interactive CLI.
- **Slug:** agy's canonical name for a model, the only form passed to agy, and the form every echo uses whenever the model's name can be mapped to one.
- **Conversation:** a resumable conversation in agy's history.
- **Short id:** the first 6 to 8 hexadecimal digits of a conversation's UUID.
- **Conversation ledger:** the plugin's record of the agy conversations it created and still manages.
- **Claude Code session, session transcript:** one Claude Code session and its transcript file.
- **Plan brief:** the input of an independent plan, stating only the problem and never an answer.
- **Handoff brief:** the material describing where the work stands at a handoff.
