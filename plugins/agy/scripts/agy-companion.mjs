#!/usr/bin/env node
// agy companion: the runtime behind the /agy:* slash commands.
//
//   run commands   ask | plan | research | review | adversarial-review | rescue | transfer
//   jobs           status | result | cancel
//   conversations  conversations [list|show|clean|release|delete] | cleanup
//   models         models | model
//   maintenance    setup | install | update | new-input | help
//
// Every command takes `--input <file>`: a file holding the user's raw arguments. The file
// is read and deleted; its contents never pass through a shell command line.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ArgError, SPECS, UUID_RE, parseArgv, parseDuration, parseSeconds, parseWithSpec, splitInput, splitRunArgv, tokenize } from "./lib/args.mjs";
import { buildPolicy, buildSettings, invalidRulePathReason, isValidRulePath, resolveLevel } from "./lib/access.mjs";
import {
  MIN_AGY_VERSION, MIN_ATTEMPT_SEC, agySync, agyVersion, compareSemver, currentAgyModel, describeFailure, describeListProblem,
  findAgy, forceStop, listAgyConversations, listModels, quoteOutput, runAgy, saveSandboxProbe, sandboxStatus,
} from "./lib/agy.mjs";
import {
  JOB_ID_RE, appendLog, assertJobId, beat, cancelRequested, claimJob, createJob, finishJob, isActive, jobPaths,
  latestConversationJob, listAllJobs, listJobs, markConversationsDeleted, pruneJobs, readJob, reconcile,
  requestCancel, reserveJobId, HEARTBEAT_MS,
} from "./lib/jobs.mjs";
import * as ledger from "./lib/ledger.mjs";
import { aliasesFor, clearModelCache, modelEffortLabel, modelSlug, needsModelList, readModelCache, resolveModel } from "./lib/models.mjs";
import { IS_WIN, canonicalPath, dataDir, envWithSanitizedPath, findCurl, findInstallShell, inspectGitPaths, readConfig, readJson, workspaceRoot, writeConfig, writeJson } from "./lib/paths.mjs";
import { ROLES, composeFollowUp, composePrompt, continuationRequest, labelLine } from "./lib/prompts.mjs";
import { renderFooter, renderReview, structuredFrom } from "./lib/render.mjs";
import { isSecretPath } from "./lib/sensitive.mjs";
import { claudeSessionInfo, copyTranscript, currentClaudeSession, pickTranscript } from "./lib/transcript.mjs";
import { changeSummary, collectReviewDiff, diffSnapshots, isSecretEntry, snapshot } from "./lib/workspace.mjs";

const START = Date.now();
const SELF = fileURLToPath(import.meta.url);
const REVIEW_SCHEMA = join(dirname(SELF), "schemas", "review.schema.json");
const RUN_KINDS = ["ask", "plan", "research", "review", "adversarial-review", "rescue", "transfer"];
const DEFAULT_LEVEL = { ask: "read", plan: "read", research: "read", review: "read", "adversarial-review": "read", rescue: "write", transfer: "read" };
/** `status --wait` is a quick command run in the foreground: it waits at most this long, counted from start. */
const STATUS_WAIT_SEC = 540;
const INPUT_DIR_PREFIX = "cc-agy-input-";
/** Footer reminder once this many tracked conversations are older than a week. */
const CLEANUP_NUDGE_COUNT = 50;

const out = (s = "") => process.stdout.write(s.endsWith("\n") ? s : s + "\n");

class UserError extends Error {}

function requireAgy() {
  const exe = findAgy();
  if (!exe) throw new UserError("agy (Google Antigravity CLI) is not installed or not on PATH. Run /agy:install, or set CC_AGY_BIN to the agy executable.");
  return exe;
}

function readInputFile(transport) {
  if (!transport.input) return "";
  const file = resolve(transport.input);
  let raw;
  try { raw = readFileSync(file, "utf8"); } catch (e) { throw new UserError(`Cannot read input file ${file}: ${e.message}`); }
  try {
    unlinkSync(file);
    if (basename(file) === "input.txt" && basename(dirname(file)).startsWith(INPUT_DIR_PREFIX)) rmdirSync(dirname(file));
  } catch {}
  return raw;
}

/** Run commands: options and a literal request from either input source. */
function readRunInput(sub, transport, tokens) {
  const spec = SPECS[sub];
  const fromArgv = splitRunArgv(tokens, spec);
  const fromFile = splitInput(readInputFile(transport), spec);
  const flags = { ...fromFile.flags, ...fromArgv.flags };
  const levels = ["read", "write", "auto"].filter((l) => flags[l]);
  if (levels.length > 1) throw new ArgError(`Choose one access level, not ${levels.map((l) => `--${l}`).join(" and ")}.`);
  if (fromFile.text && fromArgv.text) throw new ArgError("Give --prompt in argv or in the input file, not both.");
  return { flags, text: fromFile.text || fromArgv.text };
}

/** Admin commands: every token (argv and input file) must be a known flag or positional. */
function readAdminInput(sub, transport, tokens) {
  const all = [...tokens, ...tokenize(readInputFile(transport))];
  return parseWithSpec(all, SPECS[sub]);
}

function resolveConversation(root, flags, claudeSession) {
  if (!flags.resume) return { conversation: null, previous: null };
  if (typeof flags.resume === "string") {
    const { ids, errors } = ledger.resolveIds([flags.resume], { allowExternal: true });
    if (errors.length) throw new UserError(errors.join("\n"));
    const id = ids[0];
    return { conversation: id, previous: listJobs(root).find((j) => j.conversationId === id && !j.conversationDeleted) || null };
  }
  // A bare --resume stays inside the current Claude Code session when it is known.
  const job = latestConversationJob(root, { claudeSession, exclude: (j) => j.kind === "transfer" });
  if (!job && claudeSession) {
    throw new UserError("This Claude Code session has no earlier agy conversation to resume. Run without --resume, or find a conversation from another session with /agy:conversations --workspace and pass --resume <id>.");
  }
  if (!job) throw new UserError("There is no earlier agy conversation in this workspace to resume. Run without --resume.");
  return { conversation: job.conversationId, previous: job };
}

function resolveWorkspaceRoot(cwd, opts) {
  try { return workspaceRoot(cwd, opts); } catch (e) { throw new UserError(e.message); }
}

function resolveModelFor(exe, flags, notes) {
  const cfg = readConfig();
  const input = flags.model || cfg.defaultModel || null;
  const effort = flags.effort || (!flags.model ? cfg.defaultEffort : null) || null;
  let models = readModelCache()?.models || [];
  let list = null;
  if (needsModelList(input, effort)) {
    list = listModels(exe, { timeoutMs: 60000 });
    models = list.models;
    if (list.stale) notes.push(`agy's model list could not be read just now (${list.error}); the cached list was used`);
  }
  // Where the model and effort come from, so the echo can mark defaults.
  const modelSource = flags.model ? "option" : cfg.defaultModel ? "plugin" : "agy";
  const effortSource = flags.effort ? "option" : "plugin";
  try {
    return { ...resolveModel(input, models, effort), modelSource, effortSource, requestedEffort: effort && String(effort).toLowerCase() };
  } catch (e) {
    const reset = !flags.model && cfg.defaultModel && !modelSlug(input)
      ? "\nSet the plugin default again with /agy:model <slug>." : "";
    const problem = list && !list.models.length ? `\nagy's model list could not be read (${list.error}).` : "";
    throw new UserError(e.message + reset + problem);
  }
}

/**
 * The job's time limit: none unless --timeout gives one, attached or detached alike. An
 * attached run is a Claude Code background task, which Claude Code itself stops when
 * needed; a hung agy is stopped with that task or /agy:cancel.
 */
function timeoutFor(flags) {
  if (!flags.timeout) return null;
  const s = parseSeconds(flags.timeout);
  if (s < MIN_ATTEMPT_SEC) throw new UserError(`--timeout must be at least ${MIN_ATTEMPT_SEC} s.`);
  return s;
}

function reviewMaterial(root, flags, sandbox) {
  let summary;
  try { summary = changeSummary(root, { base: flags.base || null }); } catch (e) { throw new UserError(e.message); }
  if (!summary.files.length) throw new UserError(flags.base ? `Nothing to review: no committed changes since ${flags.base}.` : "Nothing to review: no uncommitted changes. Use --base <ref> to review a branch.");
  const visible = summary.files.filter((f) => !isSecretEntry(f, isSecretPath));
  const omittedSecrets = summary.files.length - visible.length;
  if (!visible.length) throw new UserError("Nothing to review: all changed files match secret-file names (" + omittedSecrets + ").");
  const list = visible.slice(0, 200).map((f) => `  ${f.status.padEnd(2)} ${f.path}`).join("\n") +
    (visible.length > 200 ? `\n  … and ${visible.length - 200} more` : "");
  const head = `Scope: ${summary.label}\nChanged files (git status codes):\n${list}`;
  if (sandbox) {
    const how = summary.range
      ? `Inspect the change yourself with read-only git commands, e.g. \`git diff --stat ${summary.range}\` and \`git diff ${summary.range} -- <file>\`, and read the files as needed.`
      : "Inspect the change yourself with read-only git commands: `git diff --cached` (staged) and `git diff` (unstaged); read untracked (??) files directly. Read surrounding code as needed.";
    return { material: [{ title: "Change under review", body: `${head}\n\n${how}` }], label: summary.label, omittedSecrets };
  }
  let d;
  try { d = collectReviewDiff(root, summary, { isSecret: isSecretPath }); } catch (e) { throw new UserError(e.message); }
  const notes = [];
  if (omittedSecrets) notes.push(`(${omittedSecrets} secret path(s) omitted)`);
  if (d.skipped.length) notes.push(`Not included: ${d.skipped.join(", ")}`);
  if (d.truncated) notes.push("The diff was truncated; read the files for the rest.");
  return { material: [{ title: "Change under review", body: `${head}${notes.length ? `\n${notes.join("\n")}` : ""}\n\n\`\`\`diff\n${d.diff}\n\`\`\`` }], label: summary.label, omittedSecrets };
}

/** Build everything a run needs and record it as a job. Returns { root, id, detached, start }. */
function prepareRun(kind, cwd, flags, text) {
  const exe = requireAgy();
  const claudeSession = currentClaudeSession();
  const notes = [];

  const level = resolveLevel(flags, DEFAULT_LEVEL[kind]);
  if (flags["allow-unprotected-git"] && level !== "write") {
    throw new ArgError("--allow-unprotected-git only applies to the write level.");
  }
  const detached = Boolean(flags.detach);
  const timeoutSec = timeoutFor(flags);

  // Each preparation step keeps its own time limit; the run as a whole has none.
  const root = resolveWorkspaceRoot(cwd, { timeout: 15000 });
  const version = agyVersion(exe, { timeoutMs: 20000 });
  if (version.state !== "ok") notes.push("could not read agy version; run /agy:setup for details");
  else if (compareSemver(version.version, MIN_AGY_VERSION) < 0) notes.push(`agy ${version.version} is older than ${MIN_AGY_VERSION}; run /agy:update`);

  const sandbox = sandboxStatus(exe);
  if (!sandbox.available && level !== "auto") notes.push(`terminal sandbox not available (${sandbox.method}: ${sandbox.detail}); commands are disabled for this run`);

  let gitDirRules = [];
  let gitProtected = true;
  if (level === "write") {
    const g = inspectGitPaths(root, { timeout: 15000 });
    const unprotected = [];
    const proceedHint = "Ask the user whether to continue without .git write protection. If they agree, use `new-input` and put `--allow-unprotected-git` before the original options and `--prompt`. Run the command with that input.";
    if (g.error) {
      gitProtected = false;
      if (!flags["allow-unprotected-git"]) {
        throw new UserError(`WARNING: could not resolve git metadata directories (${g.error}), so .git write protection cannot be established.\n${proceedHint}`);
      }
      notes.push(`WARNING: running without .git write protection (user confirmed; git lookup failed: ${g.error})`);
    } else if (g.isRepo) {
      for (const d of g.paths) {
        if (isValidRulePath(d)) gitDirRules.push(`write_file(${d})`);
        else unprotected.push(d);
      }
      if (unprotected.length) {
        gitProtected = false;
        if (!flags["allow-unprotected-git"]) {
          throw new UserError(`WARNING: cannot write-protect the git path(s) because agy rejects paths with ${invalidRulePathReason(unprotected)}.\n${proceedHint}`);
        }
        notes.push("WARNING: running without .git write protection (user confirmed)");
      }
    }
  }

  let settings;
  try { settings = buildSettings({ level, sandbox: sandbox.available, gitDirRules }); } catch (e) { throw new UserError(e.message); }
  const { conversation, previous } = resolveConversation(root, flags, claudeSession);
  const policy = buildPolicy({ level, root, sandbox: sandbox.available, replaces: Boolean(previous && previous.level && previous.level !== level), gitProtected });
  const model = resolveModelFor(exe, flags, notes);
  const agyModel = model.model ? null : currentAgyModel();
  const { modelSource, effortSource, requestedEffort } = model;
  const modelEffort = modelEffortLabel({ ...model, agyModel, models: readModelCache()?.models });

  let id = null;
  let paths = null;
  let reservedDir = null;
  const ensureReserved = () => {
    if (!id) {
      id = reserveJobId(root);
      paths = jobPaths(root, id);
      reservedDir = paths.dir;
    }
    return paths;
  };
  let material = [];
  let request = text;
  let addDirs = [];
  let jsonSchemaPath = null;
  let preview = text;
  let transcriptDir = null;

  try {
    if (kind === "review" || kind === "adversarial-review") {
      const r = reviewMaterial(root, flags, sandbox.available);
      material = r.material;
      request = text ? `Review the change above. Focus on: ${text}` : "Review the change above.";
      jsonSchemaPath = REVIEW_SCHEMA;
      preview = `${r.label}${text ? `: ${text}` : ""}`;
      if (r.omittedSecrets && sandbox.available) {
        notes.push(`${r.omittedSecrets} secret path(s) in the review scope were omitted from the overview`);
      }
    } else if (kind === "plan" && !conversation) {
      if (!text) throw new UserError("plan needs a problem brief.");
      material = [{ title: "Problem brief", body: text }];
      request = "Write your independent plan for the task in the brief.";
    } else if (kind === "transfer") {
      if (!text) throw new UserError("transfer needs a handoff brief.");
      let pick;
      try { pick = pickTranscript({ source: flags.source || null }); } catch (e) { throw new UserError(e.message); }
      material = [{ title: "Handoff brief", body: text }];
      if (pick.path) {
        ensureReserved();
        const dest = canonicalPath(copyTranscript(pick.path, paths.transcriptDir));
        transcriptDir = canonicalPath(paths.transcriptDir);
        addDirs = [transcriptDir];
        material.push({ title: "Session transcript", body: `Full Claude Code session transcript (a copy of ${pick.how}, JSONL): ${dest}` });
        request = "Read the brief (and the transcript where you need details). Reply with the goal, the current state, the decisions already made and the next steps you propose. Do not start the work yet.";
      } else {
        notes.push(`no session transcript was available (${pick.why}); the handoff relies on the brief alone`);
        request = "Read the brief. Reply with the goal, the current state, the decisions already made and the next steps you propose. Do not start the work yet.";
      }
    } else if (!text && !conversation) {
      throw new UserError(`${kind} needs a request.`);
    }

    // A follow-up carries the policy and the user's message; reviews also resend their
    // current scope, since re-reviewing after fixes is the usual reason to resume one.
    let prompt;
    if (conversation) {
      const isReview = kind === "review" || kind === "adversarial-review";
      if (!isReview && !text) throw new UserError("--resume needs a follow-up message.");
      const body = isReview ? [material.map((m) => `## ${m.title}\n${m.body}`).join("\n\n"), request].join("\n\n") : text;
      // Include the command's role when switching commands or resuming an external conversation whose previous kind is unknown.
      const role = (!previous || previous.kind !== kind) ? ROLES[kind] : null;
      prompt = composeFollowUp({ policy, role, request: body });
    } else {
      prompt = composePrompt({ label: labelLine(kind, preview), policy, role: ROLES[kind], material, request });
    }

    ensureReserved();
    writeJson(paths.settings, settings);
    writeJson(paths.spec, {
      exe, kind, level, root, prompt, policy, model: model.model, effort: model.effort, modelEffort, agyModel,
      modelSource, effortSource, requestedEffort, conversation, addDirs, timeoutSec,
      jsonSchemaPath, notes, claudeSession, preview, transcriptDir,
    });
    createJob(root, {
      id, kind, level, detached, claudeSession,
      requestedModel: flags.model || null, model: model.model, effort: model.effort, modelEffort,
      resumedFrom: previous ? previous.id : null, conversationId: conversation,
      preview: String(preview).replace(/\s+/g, " ").slice(0, 120),
    });
    reservedDir = null;
    pruneJobs(root);
    return { root, id, detached, start: `${kind} · ${modelEffort} · level ${level}` };
  } catch (e) {
    if (reservedDir) { try { rmSync(reservedDir, { recursive: true, force: true }); } catch {} }
    throw e;
  }
}

function answerText(r) {
  return String(r.result?.response || "").trim() || String(r.text || "").trim();
}

function answerFrom(kind, r) {
  const partial = String(r.text || "").trim();
  const partialAnswer = partial ? "\n\nPartial answer:\n\n" + partial : "";
  if (r.cancelled) {
    const why = r.signal
      ? `The run was stopped: the process running it received ${r.signal} (for example, its Claude Code task was stopped).`
      : "The run was cancelled.";
    return why + partialAnswer;
  }
  if (r.notStarted) return "agy was not started: no time was left before the deadline.";
  if (r.spawnError) return `agy could not be started: ${r.spawnError}`;
  const res = r.result;
  if (!res) {
    const tail = (r.stderr || "").trim().split(/\r?\n/).slice(-8).join("\n");
    const why = r.timedOut ? "agy hit its time limit before finishing" : `agy finished without a result (${describeFailure({ status: r.exitCode, signal: r.signalCode })})`;
    return `${why}.${partialAnswer}${tail ? `\n\n${tail}` : ""}`;
  }
  if (res.status !== "SUCCESS") return `agy reported ${res.status}${res.error ? `: ${res.error}` : ""}${partialAnswer}`;
  if (kind === "review" || kind === "adversarial-review") {
    const md = renderReview(structuredFrom(res));
    if (md) return md;
  }
  const text = answerText(r);
  if (text) return r.timedOut ? `${text}\n\n(agy hit its time limit; the answer may be incomplete)` : text;
  const tail = (r.stderr || "").trim().split(/\r?\n/).slice(-4).join("\n");
  return `agy returned no answer.${tail ? `\n\n${tail}` : ""}`;
}

/** Signals that end this process; SIGBREAK is Ctrl+Break in a Windows console. */
const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", ...(IS_WIN ? ["SIGBREAK"] : [])];

/**
 * Execute a prepared job in this process (an attached run, or the worker of a detached one).
 * A stop signal (the Claude Code task being stopped, Ctrl+C, a closed console) is treated
 * like a cancel: the owner stops agy, records what it got, and returns. A second signal
 * exits at once. A forced kill (Windows TerminateProcess, SIGKILL) cannot be handled; the
 * job is then reconciled later.
 */
async function executeJob(root, id) {
  const paths = jobPaths(root, id);
  const spec = readJson(paths.spec, null);
  if (!spec) throw new UserError(`Job ${id} has no run spec.`);
  const nonce = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  if (!claimJob(root, id, { pid: process.pid, nonce })) {
    const cur = readJob(root, id);
    return { text: `Job ${id} was not started (it is ${cur ? cur.status : "missing"}).`, ok: false, signal: null };
  }
  // claimJob recorded the first heartbeat inside its lock.
  const heartbeat = setInterval(() => beat(root, id), HEARTBEAT_MS);
  let signal = null;
  let agyPid = null;
  let resuming = false;
  let continued = false;
  const onSignal = (sig) => {
    if (signal) {
      forceStop(agyPid);
      process.exit(128 + (osConstants.signals[sig] || 0));
    }
    signal = sig;
    appendLog(root, id, `received ${sig}; stopping agy`);
  };
  for (const s of STOP_SIGNALS) process.on(s, onSignal);
  try {
    appendLog(root, id, `start ${spec.kind} · ${spec.modelEffort} · level ${spec.level}`);
    const deadline = spec.timeoutSec ? Date.now() + spec.timeoutSec * 1000 : null;
    const models = readModelCache()?.models || [];
    const hooks = {
      onSpawn: (pid) => {
        agyPid = pid;
        if (resuming) {
          continued = true;
          appendLog(root, id, "agy stopped after a blocked tool call; resuming once");
        }
      },
      onExit: () => { if (IS_WIN) agyPid = null; },
      onEvent: (e) => {
        if (e.kind === "init" && e.model) appendLog(root, id, `agy reports model ${modelSlug(e.model, models) || e.model}`);
        else if (e.kind === "tool") appendLog(root, id, `${e.name} ${e.state}${e.error ? `: ${String(e.error).split("\n")[0].slice(0, 160)}` : ""}`);
        else if (e.kind === "result") appendLog(root, id, `result ${e.status}`);
      },
      // Polled once a second while agy runs, so agy is stopped by its owner, never by a stored PID.
      shouldStop: () => Boolean(signal) || cancelRequested(root, id),
    };
    const safeSnapshot = () => {
      try {
        return snapshot(root, { timeout: 15000 });
      } catch {
        return null;
      }
    };
    const before = safeSnapshot();
    const base = { cwd: root, settingsPath: paths.settings, model: spec.model, effort: spec.effort, addDirs: spec.addDirs,
      jsonSchemaPath: spec.jsonSchemaPath, deadline };
    let r = await runAgy(spec.exe, { ...base, prompt: spec.prompt, conversation: spec.conversation }, hooks);
    let denied = [...(r.result?.denied_actions || [])];
    const convId = r.conversationId || spec.conversation;
    const empty = r.result?.status === "SUCCESS" && !answerText(r) && !r.result.structured_output;
    if (empty && denied.length && convId && r.exitCode === 0 && !r.killFailed && !r.timedOut && !r.cancelled && !hooks.shouldStop()) {
      if (deadline == null || (deadline - Date.now()) / 1000 >= MIN_ATTEMPT_SEC) {
        const prompt = composeFollowUp({ policy: spec.policy, request: continuationRequest(denied) });
        resuming = true;
        const r2 = await runAgy(spec.exe, { ...base, jsonSchemaPath: null, prompt, conversation: convId }, hooks);
        if (!r2.notStarted) {
          denied = [...denied, ...(r2.result?.denied_actions || [])];
          r = { ...r2, init: r2.init || r.init, conversationId: r2.conversationId || convId };
        }
      } else {
        spec.notes.push("agy stopped after a blocked tool call, and too little time was left to resume it");
      }
    }
    agyPid = null;
    if (r.killFailed) appendLog(root, id, "warning: process tree termination did not confirm exit");
    // After a stop signal, finish quickly instead of taking a second workspace snapshot.
    const changes = signal ? undefined : diffSnapshots(root, before, safeSnapshot(), { timeout: 15000 });
    const cid = r.conversationId || convId || null;
    // Track conversations a plugin run opened (never handoffs or external ones).
    if (cid && !spec.conversation && spec.kind !== "transfer") {
      ledger.track({ id: cid, workspace: root, claudeSession: spec.claudeSession, kind: spec.kind, preview: spec.preview, jobId: id });
    } else if (cid && spec.conversation) {
      ledger.touch(cid, { jobId: id });
    }
    const cancelled = Boolean(signal) || r.cancelled || cancelRequested(root, id);
    const status = r.result?.status || (r.spawnError ? "SPAWN_ERROR" : r.notStarted ? "NOT_STARTED" : "NO_RESULT");
    // The exit status decides, as for every agy command: a reported success with a non-zero
    // exit is kept as the answer but recorded as a failure.
    const reportedSuccess = !cancelled && status === "SUCCESS" && !r.timedOut;
    const ok = reportedSuccess && r.exitCode === 0;
    const notes = [...(spec.notes || [])];
    if (reportedSuccess && !ok) notes.push(`agy reported success but the process ended with ${describeFailure({ status: r.exitCode, signal: r.signalCode })}, so the run is recorded as failed`);
    if (r.stdinError) notes.push(`writing the prompt to agy failed (${r.stdinError})`);
    if (r.killFailed) notes.push("the exit of agy's process tree could not be confirmed");
    const stale = ledger.list().filter((c) => Date.now() - Date.parse(c.lastUsedAt) > 7 * 86400000).length;
    if (stale >= CLEANUP_NUDGE_COUNT) notes.push(`${stale} agy conversations created by this plugin are older than a week; /agy:cleanup removes them`);
    let body = answerFrom(spec.kind, { ...r, cancelled, signal });
    if (spec.kind === "transfer" && ok && cid) {
      const addDir = spec.transcriptDir ? ` --add-dir "${spec.transcriptDir}"` : "";
      body += `\n\n---\nContinue with agy in a terminal, from ${root}:\n\n    agy --conversation ${cid}${addDir}\n\n` +
        "That interactive session uses your own agy settings; the plugin's access level applied only to this first turn. The plugin does not track or clean up this conversation.";
    }
    const modelEffort = r.init?.model || spec.requestedEffort
      ? modelEffortLabel({ model: spec.model, effort: spec.effort, agyModel: spec.agyModel, reported: r.init?.model, models,
        modelSource: spec.modelSource, effortSource: spec.effortSource, requestedEffort: spec.requestedEffort ?? spec.effort }, notes)
      : spec.modelEffort;
    const footer = renderFooter({
      modelEffort,
      level: spec.level, conversationId: cid, jobId: id,
      denied, changes, continued, timedOut: r.timedOut, status, notes,
    });
    const text = `${body}\n\n${footer}`.trim();
    writeFileSync(paths.out, text + "\n", { encoding: "utf8", mode: 0o600 });
    const final = finishJob(root, id, nonce, {
      status: cancelled ? "cancelled" : ok ? "done" : "failed", conversationId: cid, actualModel: modelSlug(r.init?.model, models), modelEffort, resultStatus: status,
      timedOut: Boolean(r.timedOut), killFailed: Boolean(r.killFailed), denied, changes: changes?.files.length ?? null, continued,
      summary: body.split(/\r?\n/).find((l) => l.trim())?.slice(0, 160) || "",
    });
    appendLog(root, id, `end ${final ? final.status : "unrecorded"}`);
    return { text, ok: Boolean(final && final.status === "done"), signal };
  } finally {
    clearInterval(heartbeat);
    for (const s of STOP_SIGNALS) process.off(s, onSignal);
  }
}

/**
 * An attached run executes the job in this process: Claude runs the command as a Claude
 * Code background task, which owns its lifetime. A detached run (--detach) hands the job to
 * a detached worker outside Claude Code's task management and returns at once.
 */
async function cmdRun(kind, cwd, flags, text) {
  const { root, id, detached, start } = prepareRun(kind, cwd, flags, text);
  if (detached) {
    const child = spawn(process.execPath, [SELF, "_worker", "--cwd", root, "--job", id], { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
    const handoff = kind === "transfer" ? " It ends with the command to continue the conversation in a terminal." : "";
    out(`Started detached job ${id} (${start}).\nCheck progress with /agy:status ${id}; get the answer with /agy:result ${id}.${handoff}`);
    return 0;
  }
  out(`[agy] starting ${start}`);
  const { text: output, ok, signal } = await executeJob(root, id);
  out(output);
  return signal ? 128 + (osConstants.signals[signal] || 0) : ok ? 0 : 1;
}

async function cmdWorker(transport) {
  const root = resolve(transport.cwd || process.cwd());
  const id = assertJobId(transport.job);
  const job = readJob(root, id);
  if (!job || job.status !== "queued" || !existsSync(jobPaths(root, id).spec)) return 2;
  try {
    await executeJob(root, id);
  } catch (e) {
    const p = jobPaths(root, id);
    try { writeFileSync(p.out, `The detached job failed: ${e.message}\n`, { encoding: "utf8", mode: 0o600 }); } catch {}
    const cur = readJob(root, id);
    if (cur && cur.owner && cur.owner.pid === process.pid) finishJob(root, id, cur.owner.nonce, { status: "failed", summary: e.message });
  }
  return 0;
}

function elapsed(job) {
  const start = Date.parse(job.startedAt || job.createdAt);
  const end = job.endedAt ? Date.parse(job.endedAt) : Date.now();
  if (!Number.isFinite(start)) return "";
  const s = Math.max(0, Math.round((end - start) / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}

function lastLogLine(root, id) {
  try {
    const lines = readFileSync(jobPaths(root, id).log, "utf8").trim().split(/\r?\n/);
    return lines[lines.length - 1].replace(/^\[[^\]]+\]\s*/, "");
  } catch { return ""; }
}

async function cmdStatus(cwd, flags, positionals) {
  const id = positionals[0];
  if (id && flags.lines) throw new ArgError("--lines is for the job list. Use it without a job id.");
  if (!id && flags.wait) throw new ArgError("--wait needs a job id.");
  const root = resolveWorkspaceRoot(cwd);
  if (id) {
    if (!JOB_ID_RE.test(id)) throw new UserError(`Not a job id: ${id}`);
    let job = reconcile(root, readJob(root, id));
    if (!job) throw new UserError(`No job ${id} in this workspace.`);
    if (flags.wait) {
      const deadline = START + STATUS_WAIT_SEC * 1000;
      while (isActive(job) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000));
        job = reconcile(root, readJob(root, id));
      }
    }
    const statusNote = job.cancelRequested && isActive(job) ? " (cancelling)"
      : job.killFailed ? " (exit unconfirmed)" : "";
    out(`${job.id}  ${job.kind}  level ${job.level}  ${job.status}${statusNote}  ${elapsed(job)}`);
    if (job.preview) out(`request: ${job.preview}`);
    if (job.modelEffort) out(job.modelEffort);
    if (job.conversationId) out(`conversation: ${job.conversationId}`);
    if (isActive(job)) out(`latest: ${lastLogLine(root, id)}${flags.wait ? " (still running; check again later)" : ""}`);
    else out(`answer: /agy:result ${job.id}`);
    return 0;
  }
  const n = flags.lines ? parseSeconds(flags.lines, "lines", "") : 10;
  const jobs = listJobs(root).slice(0, n).map((j) => reconcile(root, j));
  if (!jobs.length) { out("No agy jobs in this workspace yet."); return 0; }
  for (const j of jobs) {
    const note = j.killFailed ? " [exit unconfirmed]" : "";
    out(`${j.id}  ${j.kind.padEnd(18)} ${j.level.padEnd(5)} ${j.status.padEnd(9)} ${elapsed(j).padStart(7)}  ${j.preview || ""}${note}`);
    if (isActive(j)) out(`    latest: ${lastLogLine(root, j.id)}`);
  }
  return 0;
}

function cmdResult(cwd, positionals) {
  const root = resolveWorkspaceRoot(cwd);
  let id = positionals[0];
  if (id && !JOB_ID_RE.test(id)) throw new UserError(`Not a job id: ${id}`);
  if (!id) {
    const job = listJobs(root).map((j) => reconcile(root, j)).find((j) => !isActive(j));
    if (!job) { out("No finished agy jobs in this workspace."); return 0; }
    id = job.id;
  }
  const job = reconcile(root, readJob(root, id));
  if (!job) throw new UserError(`No job ${id} in this workspace.`);
  if (isActive(job)) { out(`Job ${id} is still ${job.status}. Check /agy:status ${id}.`); return 0; }
  const file = jobPaths(root, id).out;
  out(existsSync(file) ? readFileSync(file, "utf8") : `Job ${id} produced no output (${job.status}${job.summary ? `: ${job.summary}` : ""}).`);
  return 0;
}

function cmdCancel(cwd, flags, positionals) {
  const id = positionals[0];
  if (id && flags.all) throw new ArgError("Choose a job id or --all.");
  const root = resolveWorkspaceRoot(cwd);
  if (id && !JOB_ID_RE.test(id)) throw new UserError(`Not a job id: ${id}`);
  const active = listJobs(root).map((j) => reconcile(root, j)).filter((j) => isActive(j));
  if (!id && !flags.all) {
    if (!active.length) { out("No running agy jobs in this workspace."); return 0; }
    out("Name the job to cancel, or pass --all to cancel every running job in this workspace:");
    for (const j of active) out(`  ${j.id}  ${j.kind}  ${j.preview || ""}`);
    return 2;
  }
  const targets = id ? active.filter((j) => j.id === id) : active;
  if (!targets.length) { out(id ? `Job ${id} is not running.` : "No running agy jobs in this workspace."); return 0; }
  for (const j of targets) {
    const m = requestCancel(root, j.id);
    out(m && m.status === "cancelled" ? `Cancelled ${j.id} (${j.kind}).` : `Asked ${j.id} (${j.kind}) to stop; /agy:status ${j.id} shows when it has.`);
  }
  return 0;
}

// ---------- conversations ----------

function activeConversationIds() {
  const active = new Set();
  for (const j of listAllJobs()) {
    const cur = isActive(j) && j.workspace ? reconcile(j.workspace, j) : j;
    if (isActive(cur) && cur.conversationId) active.add(cur.conversationId);
  }
  return active;
}

function fmtTime(ms) {
  if (!Number.isFinite(ms)) return "?";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function describeConversation(c, active, fullId = false) {
  const flags = [active.has(c.id) ? "job running" : null, c.continuedOutside ? "continued outside the plugin" : null].filter(Boolean);
  return `  ${fullId ? c.id + "  " : ""}${c.id.slice(0, 8)}  ${c.kind.padEnd(18)} last active ${fmtTime(c.lastActiveAt)}${c.activeSource === "plugin" ? " (plugin)" : fullId ? " (agy)" : ""}` +
    `  ${c.size || "?"}${flags.length ? `  [${flags.join(", ")}]` : ""}\n      ${c.preview || "(no preview)"}`;
}

/** Delete confirmed UUIDs in batches. Only verified absences or successful deletes are dropped. */
function deleteConversations(exe, ids) {
  const initial = listAgyConversations(exe);
  if (!initial.ok) out(`Note: ${describeListProblem(initial)}`);
  const timeout = 120000;
  let deleted = 0;
  let failed = 0;
  let skipped = 0;
  const drop = (gone) => {
    if (gone.length) {
      ledger.remove(gone);
      markConversationsDeleted(gone);
    }
  };
  const recordSkip = (id, reason) => {
    skipped++;
    out(`Skipped ${id}: ${reason}.`);
  };
  const eligible = (batch) => {
    const active = activeConversationIds();
    return batch.filter((id) => {
      if (!ledger.isTracked(id)) recordSkip(id, "not managed by the plugin");
      else if (active.has(id)) recordSkip(id, "a job is running");
      else if (initial.ok && !initial.map.has(id)) {
        drop([id]);
        recordSkip(id, "already absent from agy's history");
      } else return true;
      return false;
    });
  };
  const remove = (batch) => {
    const r = agySync(exe, ["conversations", "clean", "--yes", ...batch], { encoding: "utf8", timeout });
    return !r.error && r.status === 0 ? null : describeFailure(r, timeout);
  };
  const removed = (gone) => {
    drop(gone);
    deleted += gone.length;
  };
  const reportFailures = (remaining, error) => {
    failed += remaining.length;
    for (const id of remaining) out(`Failed to delete ${id}: ${error}`);
  };
  for (let i = 0; i < ids.length; i += 50) {
    const batch = eligible(ids.slice(i, i + 50));
    if (!batch.length) continue;
    const error = remove(batch);
    if (!error) { removed(batch); continue; }
    if (initial.ok) {
      const after = listAgyConversations(exe);
      if (after.ok) {
        removed(batch.filter((id) => !after.map.has(id)));
        reportFailures(batch.filter((id) => after.map.has(id)), error);
        continue;
      }
      out(`Note: ${describeListProblem(after)}`);
    }
    out(`agy's batch delete failed (${error}); trying eligible conversations individually.`);
    for (const id of batch) {
      if (!eligible([id]).length) continue;
      const error = remove([id]);
      if (error) reportFailures([id], error);
      else removed([id]);
    }
  }
  out(`Deleted ${deleted} agy conversation(s). Skipped ${skipped}. Failed ${failed}.`);
  return failed ? 1 : 0;
}

function shortIds(ids) {
  return ids.map((id) => id.slice(0, 8)).join(", ");
}

function showCandidates(selection, active, dropped) {
  if (dropped.length) out(`No longer in agy's history (dropped from the conversation ledger): ${shortIds(dropped)}`);
  const busy = selection.filter((c) => active.has(c.id));
  if (busy.length) out(`Not listed, a job is running: ${shortIds(busy.map((c) => c.id))}`);
  const candidates = selection.filter((c) => !active.has(c.id));
  if (!candidates.length) { out("No conversations to delete."); return 0; }
  out("Deletion candidates (deletion from agy's history is permanent):");
  for (const c of candidates) out(describeConversation(c, active, true));
  out(`Total candidates: ${candidates.length}.`);
  return 0;
}

function scopedEntries(flags, cwd) {
  const session = flags.session || currentClaudeSession();
  if (flags.all) return { entries: ledger.list(), scope: "all workspaces" };
  if (flags.workspace || !session) {
    const root = resolveWorkspaceRoot(cwd);
    return { entries: ledger.list({ workspace: root }), scope: `workspace ${root}` };
  }
  return { entries: ledger.list({ claudeSession: session }), scope: `Claude session ${session}` };
}

function cmdConversations(cwd, flags, positionals) {
  const [action = "list", ...ids] = positionals;
  if (!["list", "show", "clean", "release", "delete"].includes(action)) throw new ArgError(`Unknown action "${action}". Use list, show, clean or release.`);
  const scopes = ["session", "workspace", "all"].filter((scope) => flags[scope]);
  if (scopes.length > 1) throw new ArgError("Choose one scope: --session <id>, --workspace or --all.");
  if (action === "list" && ids.length) throw new ArgError("list takes scope options only.");
  if (action === "show" && (ids.length !== 1 || scopes.length)) throw new ArgError("show takes exactly one conversation id and no scope options.");
  if (["release", "delete"].includes(action) && (!ids.length || scopes.length)) {
    throw new ArgError(`${action} needs one or more conversation ids and no scope options.`);
  }
  if (action === "clean" && Boolean(ids.length) === Boolean(scopes.length)) {
    throw new ArgError("clean needs conversation ids or one scope: --session <id>, --workspace or --all.");
  }
  if (action === "delete") {
    if (!ids.every((id) => UUID_RE.test(id))) throw new ArgError("delete requires full conversation UUIDs.");
    return deleteConversations(requireAgy(), [...new Set(ids.map((id) => id.toLowerCase()))]);
  }
  let resolved = [];
  if (ids.length) {
    const r = ledger.resolveIds(ids);
    if (action === "clean" && r.errors.length && r.ids.length) {
      r.errors.push(`Not listed because other conversation ids could not be resolved: ${r.ids.join(", ")}`);
    }
    if (r.errors.length) throw new UserError(r.errors.join("\n"));
    resolved = r.ids;
  }
  if (action === "release") {
    ledger.remove(resolved);
    out(`Released ${resolved.length} conversation(s). Continue one in a terminal with:`);
    for (const id of resolved) out(`  agy --conversation ${id}`);
    return 0;
  }
  const exe = findAgy();
  const queriedAt = Date.now();
  const agyList = exe ? listAgyConversations(exe) : { ok: false, reason: "failed", detail: "agy was not found" };
  const problem = describeListProblem(agyList);
  const active = activeConversationIds();
  if (action === "show") {
    const entry = ledger.get(resolved[0]);
    if (!entry) throw new UserError(`No tracked conversation has id ${resolved[0]}.`);
    const [c] = ledger.annotate([entry], agyList, { queriedAt });
    if (problem) out(`Note: ${problem}\nThe times below are the plugin's own.\n`);
    out(`conversation ${c.id}${c.missing ? "  (no longer in agy's history)" : ""}`);
    out(`kind ${c.kind} · workspace ${c.workspace} · Claude session ${c.claudeSession || "unknown"}`);
    out(`created ${fmtTime(Date.parse(c.createdAt))} · last plugin use ${fmtTime(Date.parse(c.lastUsedAt))} · last active ${fmtTime(c.lastActiveAt)}${c.activeSource === "plugin" ? " (plugin)" : ""} · size ${c.size || "?"}`);
    if (c.continuedOutside) out("continued outside the plugin after its last run");
    out(`request: ${c.preview || "(none)"}`);
    const jobs = listAllJobs().filter((j) => j.conversationId === c.id).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    for (const j of jobs) out(`  job ${j.id}  ${j.kind}  ${j.status}`);
    out(`continue in a terminal: cd "${c.workspace}" && agy --conversation ${c.id}`);
    return 0;
  }

  const { entries, scope } = resolved.length
    ? { entries: resolved.map((id) => ledger.get(id)).filter(Boolean) }
    : scopedEntries(flags, cwd);
  const annotated = ledger.annotate(entries, agyList, { queriedAt });
  const dropped = ledger.reconcileMissing(annotated.filter((c) => !active.has(c.id)), { queriedAt });
  if (action === "clean") {
    if (problem) out(`Note: ${problem}\nThe candidates below come from the conversation ledger.`);
    if (resolved.length) {
      const readIds = new Set(entries.map((c) => c.id));
      const released = resolved.filter((id) => !readIds.has(id));
      if (released.length) out(`Not listed, no longer in the conversation ledger: ${shortIds(released)}`);
      if (agyList.ok) {
        const removed = new Set(dropped);
        const absent = annotated.filter((c) => !agyList.map.has(c.id) && !active.has(c.id) && !removed.has(c.id));
        if (absent.length) out(`Not listed, created or used while agy's list was being read: ${shortIds(absent.map((c) => c.id))}`);
      }
    }
    const selection = agyList.ok
      ? annotated.filter((c) => agyList.map.has(c.id) || (resolved.length && active.has(c.id)))
      : annotated;
    return showCandidates(selection, active, dropped);
  }
  const present = annotated.filter((c) => !c.missing || active.has(c.id));
  out(`agy conversations tracked by the plugin (${scope}):`);
  const shown = new Set(present.map((c) => c.id));
  const unread = agyList.ok ? agyList.unreadRows.filter((l) => shown.has(l.slice(0, 36).toLowerCase())) : [];
  if (problem) out(`Note: ${problem}\nThe times below are the plugin's own, and no entry is dropped.`);
  else if (unread.length) out(`Note: ${unread.length} row(s) of agy's list could not be read, so those conversations show the plugin's own times. agy printed:\n${unread.map((l) => `    ${l}`).join("\n")}`);
  if (dropped.length) out(`(${dropped.length} conversation(s) no longer in agy's history were dropped from the list)`);
  if (!present.length) { out("  none"); return 0; }
  const bySession = new Map();
  for (const c of present) {
    const k = c.claudeSession || null;
    if (!bySession.has(k)) bySession.set(k, []);
    bySession.get(k).push(c);
  }
  for (const [k, list] of bySession) {
    out(k ? `\nClaude Code session ${k}:` : "\nNo Claude Code session recorded:");
    for (const c of list) out(describeConversation(c, active));
  }
  out("\nActions: show <id> · clean <id…> · release <id…> (full UUID or unique 6 to 8 digit hexadecimal short id).");
  return 0;
}

function cmdCleanup(flags) {
  if (flags.all && flags["older-than"]) throw new ArgError("Choose --all or --older-than.");
  const exe = requireAgy();
  const maxAge = flags.all ? 0 : parseDuration(flags["older-than"] || "7d");
  if (maxAge === null) throw new UserError(`Cannot parse --older-than "${flags["older-than"]}" (use e.g. 7d, 12h, 2w).`);
  const queriedAt = Date.now();
  const agyList = listAgyConversations(exe);
  if (!agyList.ok) throw new UserError(`${describeListProblem(agyList)}\nWithout it the plugin cannot judge which conversations are inactive, so nothing was selected.`);
  const annotated = ledger.annotate(ledger.list(), agyList, { queriedAt });
  const active = activeConversationIds();
  const dropped = ledger.reconcileMissing(annotated.filter((c) => !active.has(c.id)), { queriedAt });
  const now = Date.now();
  const present = annotated.filter((c) => agyList.map.has(c.id));
  // Inactivity is judged only from agy's own modification time; --all selects regardless of age.
  const unknown = flags.all ? [] : present.filter((c) => !c.activityKnown);
  const candidates = flags.all ? present : present.filter((c) => c.activityKnown && now - c.lastActiveAt >= maxAge);
  out(flags.all ? "Selection: every conversation tracked by the plugin (no running job)." : `Selection: tracked conversations with no activity for ${flags["older-than"] || "7d"} (no running job).`);
  if (unknown.length) {
    const ids = new Set(unknown.map((c) => c.id));
    const rows = agyList.unreadRows.filter((l) => ids.has(l.slice(0, 36).toLowerCase()));
    out(`Not selected: ${unknown.length} conversation(s) whose row in agy's list could not be read, so their activity is unknown. agy printed:\n${rows.map((l) => `    ${l}`).join("\n")}`);
  }
  return showCandidates(candidates, active, dropped);
}

// ---------- models ----------

/** What a run without --model / --effort uses: "model … · effort …" and where it comes from. */
function describeDefaultRun(models = readModelCache()?.models || []) {
  const cfg = readConfig();
  let r;
  try { r = resolveModel(cfg.defaultModel || null, models, cfg.defaultEffort || null); } catch (e) {
    return `invalid plugin default. ${e.message} Set it again with /agy:model <slug>.`;
  }
  return modelEffortLabel({ model: r.model, effort: r.effort, agyModel: r.model ? null : currentAgyModel(), models,
    modelSource: cfg.defaultModel ? "plugin" : "agy", effortSource: "plugin" });
}

/** Why `agy models` gave no list: a failed command (often a missing sign-in) or output the plugin does not recognize. */
function modelListProblem(list) {
  if (list.state === "unrecognized") return `agy models printed output the plugin does not recognize, so the sign-in state is unknown. agy printed:\n${quoteOutput(list.raw)}`;
  return `agy models failed (${list.error}). If agy is not signed in, run \`agy\` once in a terminal to sign in.`;
}

function cmdModels(flags) {
  const exe = requireAgy();
  const list = listModels(exe, { force: Boolean(flags.refresh) });
  const { models } = list;
  out(`Runs without --model use: ${describeDefaultRun(models)}`);
  if (!models.length) {
    out(`\nCould not read the model list. ${modelListProblem(list)}`);
    return 1;
  }
  out(`\nModels available to this account${list.live ? "" : list.stale ? " (cached, because agy's list could not be read just now; see below)" : " (cached)"}:`);
  const w = Math.max(...models.map((m) => m.slug.length));
  for (const m of models) {
    const a = aliasesFor(m.slug, models);
    out(`  ${m.slug.padEnd(w)}  ${m.label}${a.length ? `   alias: ${a.join(", ")}` : ""}`);
  }
  out("\nThe first column is the slug; the second is agy's display name, shown for reference.");
  out("Pass --model <slug | alias> and --effort <low|medium|high|xhigh|max> to any run command.");
  out("Aliases follow the newest family on this account. A slug that ends in a tier (…-high) already fixes the effort.");
  if (list.stale) out(`\n${modelListProblem(list)}`);
  return 0;
}

function cmdModel(flags, positionals) {
  const cfg = readConfig();
  const value = positionals.join(" ").trim();
  if (!value && !flags.effort) {
    const exe = needsModelList(cfg.defaultModel, cfg.defaultEffort) ? findAgy() : null;
    out(`Runs without --model use: ${describeDefaultRun(exe ? listModels(exe).models : undefined)}`);
    out("Set a default with /agy:model <slug | alias> [--effort <level>]. Use /agy:model default to reset the model and effort.");
    return 0;
  }
  if (positionals.some((item) => item === "default" || item === "reset")) {
    if (positionals.length !== 1 || flags.effort) {
      throw new ArgError("default resets both model and effort. Set effort separately with /agy:model --effort <e>.");
    }
    delete cfg.defaultModel;
    delete cfg.defaultEffort;
    writeConfig(cfg);
    out(`Default reset. Runs without --model use: ${describeDefaultRun()}.`);
    return 0;
  }
  const next = { ...cfg };
  if (value) next.defaultModel = value;
  if (flags.effort) next.defaultEffort = String(flags.effort).toLowerCase();
  const input = next.defaultModel || null;
  const models = input && modelSlug(input) ? listModels(requireAgy()).models : readModelCache()?.models || [];
  let resolved;
  try { resolved = resolveModel(input, models, next.defaultEffort || null); } catch (e) {
    throw new UserError(e.message + (!value && input && !modelSlug(input) ? " Set the plugin default again with /agy:model <slug>." : ""));
  }
  writeConfig(next);
  const label = modelEffortLabel({ model: resolved.model, effort: resolved.effort, agyModel: resolved.model ? null : currentAgyModel(), models,
    modelSource: input ? "plugin" : "agy", effortSource: "plugin" });
  out(`Default set. Runs without --model use: ${label}.`);
  if (resolved.source === "passthrough" && models.length) out(`Note: "${resolved.model}" is not in this account's model list. agy validates it at run time. See /agy:models.`);
  return 0;
}

// ---------- maintenance ----------

function describeVersion(result) {
  if (result.state === "ok") return result.version;
  if (result.state === "failed") return `FAILED (${result.error})`;
  return `NOT RECOGNIZED. agy printed:\n${quoteOutput(result.raw)}`;
}

const PROBE_TOKEN = "CC_AGY_SANDBOX_OK";

async function probeSandbox(exe, root) {
  const settings = buildSettings({ level: "read", sandbox: true });
  const file = join(tmpdir(), `cc-agy-probe-${process.pid}.json`);
  writeJson(file, settings);
  try {
    const prompt = `${labelLine("probe", "sandbox check")}\nRun exactly this terminal command and reply with its output only: echo ${PROBE_TOKEN}`;
    const r = await runAgy(exe, { cwd: root, settingsPath: file, timeoutSec: 120, prompt });
    if (r.conversationId) ledger.track({ id: r.conversationId, workspace: root, claudeSession: currentClaudeSession(), kind: "probe", preview: "sandbox check" });
    const denied = r.result?.denied_actions || [];
    const ran = r.tools.some((t) => t.name === "run_command" && t.state === "DONE" && String(t.output || "").includes(PROBE_TOKEN));
    if (ran && !denied.length) return { available: true, detail: "the probe command ran in the sandbox" };
    if (denied.some((d) => d.action === "command")) return { available: false, detail: "the probe command was denied (no sandbox)" };
    return { available: null, detail: `inconclusive: ${(r.result?.error || r.result?.response || r.stderr || "no output").trim().slice(0, 200)}` };
  } finally {
    try { unlinkSync(file); } catch {}
  }
}

async function cmdSetup(cwd, flags) {
  const root = resolveWorkspaceRoot(cwd);
  out(`node: ${process.version}`);
  const exe = findAgy();
  out(`agy: ${exe || "NOT FOUND (run /agy:install, or set CC_AGY_BIN)"}`);
  if (!exe) return 1;
  const version = agyVersion(exe);
  const outdated = version.state === "ok" && compareSemver(version.version, MIN_AGY_VERSION) < 0;
  out(`agy version: ${describeVersion(version)}${outdated ? ` (older than ${MIN_AGY_VERSION}; run /agy:update)` : ""}`);
  // The sign-in is checked through `agy models`, which needs it; the line reports what was read.
  const list = listModels(exe, { force: true });
  const listed = list.state === "ok";
  const n = list.models.length;
  if (listed) out(`model list: OK (${n} models, agy signed in${n <= 6 ? "; a list this short can mean the sign-in is incomplete" : ""})`);
  else out(`model list: ${list.state === "failed" ? "FAILED" : "NOT RECOGNIZED"}. ${modelListProblem(list)}${list.stale ? "\nA cached model list from an earlier run exists." : ""}`);
  if (flags.probe) {
    out("sandbox: probing with one real agy run…");
    const p = await probeSandbox(exe, root);
    if (p.available !== null) saveSandboxProbe(p.available, p.detail, exe);
    out(`sandbox: ${p.available === null ? "UNKNOWN" : p.available ? "available" : "NOT available"} (${p.detail})`);
  } else {
    const s = sandboxStatus(exe);
    out(`sandbox: ${s.available ? "available" : "NOT available"} (${s.method}: ${s.detail})${s.method === "probe" ? "" : "; /agy:setup --probe checks with one real run"}`);
  }
  out(`runs without --model use: ${describeDefaultRun(list.models)}`);
  const session = claudeSessionInfo();
  out(session.id
    ? `Claude Code session: ${session.id} (from ${session.source}; runs and conversations are filed under it)`
    : "Claude Code session: not detected. Claude Code provides it to the commands it runs (CLAUDE_CODE_SESSION_ID); the plugin's SessionStart hook also exports it (CC_AGY_CLAUDE_SESSION_ID). Until then runs are not filed under a session, and --resume without an id uses the newest conversation in the workspace.");
  out(`data directory: ${dataDir()} (job records, prompts and outputs are kept here)`);
  out(`workspace: ${root}`);
  return listed && version.state === "ok" && !outdated ? 0 : 1;
}

function cmdInstall(flags) {
  const exe = findAgy();
  if (exe) { out(`agy is already installed: ${exe}`); return 0; }
  const cmd = IS_WIN ? 'powershell -NoProfile -Command "irm https://antigravity.google/cli/install.ps1 | iex"'
    : "curl -fsSL https://antigravity.google/cli/install.sh | bash";
  if (!flags.yes) {
    out(`agy is not installed. The official installer would run:\n  ${cmd}\nRe-run with --yes to install.`);
    return 2;
  }
  const shellExe = findInstallShell();
  if (!shellExe) {
    out(`Could not locate ${IS_WIN ? "powershell.exe" : "bash"} in trusted system directories or PATH. Run manually:\n  ${cmd}`);
    return 1;
  }
  const installEnv = envWithSanitizedPath();
  if (!installEnv) {
    out(`Could not build a safe PATH without relative entries. Run manually:\n  ${cmd}`);
    return 1;
  }
  let r;
  if (IS_WIN) {
    r = spawnSync(shellExe, ["-NoProfile", "-Command", "irm https://antigravity.google/cli/install.ps1 | iex"], { stdio: "inherit", env: installEnv });
  } else {
    const curlExe = findCurl();
    if (!curlExe) {
      out(`Could not locate curl in trusted system directories or PATH. Run manually:\n  ${cmd}`);
      return 1;
    }
    r = spawnSync(shellExe, ["-c", '"$1" -fsSL https://antigravity.google/cli/install.sh | "$2"', "_", curlExe, shellExe], { stdio: "inherit", env: installEnv });
  }
  const now = findAgy();
  if (now) { out(`\nagy installed: ${now}\nNext: run \`agy\` once in a terminal to sign in, then /agy:setup.`); return 0; }
  out(`\nThe installer finished (exit ${r.status}) but agy was not found. Open a new terminal (PATH may have changed) or set CC_AGY_BIN.`);
  return 1;
}

function cmdUpdate() {
  const exe = requireAgy();
  const before = agyVersion(exe);
  out(`Updating agy. Current version: ${describeVersion(before)}`);
  const r = agySync(exe, ["update"], { stdio: "inherit", timeout: 300000 });
  const after = agyVersion(exe);
  clearModelCache();
  if (r.error || r.status !== 0) {
    out(`agy update failed (${describeFailure(r, 300000)}). Try \`agy update\` in a terminal.`);
    out(`agy version after update: ${describeVersion(after)}`);
    return 1;
  }
  out(`agy version after update: ${describeVersion(after)}`);
  out("The model list will be re-read on next use.");
  if (after.version && before.version && after.version !== before.version) {
    const log = agySync(exe, ["changelog"], { encoding: "utf8", timeout: 30000 });
    if (!log.error && log.status === 0) {
      const head = (log.stdout || "").trim().split(/\r?\n/).slice(0, 40).join("\n");
      if (head) out(`\nRecent changes:\n${head}`);
    }
  }
  return 0;
}

function cmdNewInput() {
  const dir = mkdtempSync(join(tmpdir(), INPUT_DIR_PREFIX));
  out(join(dir, "input.txt"));
  return 0;
}

function cmdHelp() {
  out([
    "agy companion usage: node agy-companion.mjs <command> --input <file>",
    "Run input: options followed by --prompt <text>. Put --prompt last; all text after it is the literal request.",
    "In Claude Code, text after the options without --prompt instructs Claude to write the request.",
    "",
    "Run commands: ask | plan | research | rescue   (--read | --write | --auto)",
    "              review | adversarial-review      (read only; --base <ref>)",
    "              transfer                         (read only; --source <session .jsonl>)",
    "  options:  --model <slug|alias>  --effort <low|medium|high|xhigh|max>  --timeout <seconds>",
    "            --resume [conversation-id] (not for transfer)  --detach  --allow-unprotected-git (write level)",
    "            --prompt <text> (last option)",
    "",
    "Jobs:          status [--lines N] | status <job-id> [--wait] | result [job-id] | cancel <job-id> | cancel --all",
    "Conversations: conversations [list] [--session <id>|--workspace|--all] | conversations show <id>",
    "               conversations release <id…> | conversations clean <id…|--session <id>|--workspace|--all>",
    "               cleanup [--older-than 7d|--all]",
    "  Use a full UUID or a unique 6 to 8 digit hexadecimal short id for a managed conversation.",
    "  clean and cleanup list candidates. After user confirmation: conversations delete <full-UUID…> (internal).",
    "Models:        models [--refresh] | model [slug|alias] [--effort <level>] | model default",
    "Maintenance:   setup [--probe] | install [--yes] | update | new-input",
  ].join("\n"));
  return 0;
}

async function main() {
  const { sub, transport, tokens } = parseArgv(process.argv.slice(2));
  const cwd = transport.cwd ? resolve(transport.cwd) : process.cwd();
  if (sub === "_worker") return cmdWorker(transport);
  if (sub === undefined || sub === "--help") return cmdHelp();
  if (!SPECS[sub]) throw new UserError(`Unknown command "${sub}". Run with "help" for usage.`);
  if (RUN_KINDS.includes(sub)) {
    const { flags, text } = readRunInput(sub, transport, tokens);
    return cmdRun(sub, cwd, flags, text);
  }
  const { flags, positionals } = readAdminInput(sub, transport, tokens);
  switch (sub) {
    case "status": return cmdStatus(cwd, flags, positionals);
    case "result": return cmdResult(cwd, positionals);
    case "cancel": return cmdCancel(cwd, flags, positionals);
    case "conversations": return cmdConversations(cwd, flags, positionals);
    case "cleanup": return cmdCleanup(flags);
    case "models": return cmdModels(flags);
    case "model": return cmdModel(flags, positionals);
    case "setup": return cmdSetup(cwd, flags);
    case "install": return cmdInstall(flags);
    case "update": return cmdUpdate();
    case "new-input": return cmdNewInput();
    default: return cmdHelp();
  }
}

main().then((code) => { process.exitCode = code ?? 0; }).catch((e) => {
  if (e instanceof UserError || e instanceof ArgError) { out(e.message); process.exitCode = 2; }
  else { out(`agy companion error: ${e.stack || e.message}`); process.exitCode = 1; }
});
