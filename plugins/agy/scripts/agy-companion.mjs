#!/usr/bin/env node
// agy companion — the runtime behind the /agy:* slash commands.
//
//   run commands   ask | plan | research | review | adversarial-review | rescue | transfer
//   jobs           status | result | cancel
//   models         models | model
//   maintenance    setup | install | update | cleanup | new-input | help
//
// Run commands take `--input <file>`: a file holding the user's raw arguments (leading
// --flags, then the request text). The file is read and deleted.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgv, parseDuration, splitInput } from "./lib/args.mjs";
import { buildPolicy, buildSettings, protectsSensitive, resolveLevel } from "./lib/access.mjs";
import {
  MIN_AGY_VERSION, agySync, agyVersion, compareSemver, describeDefaultModel, findAgy, killTree, listModels, runAgy, saveSandboxProbe,
  sandboxStatus,
} from "./lib/agy.mjs";
import {
  appendLog, createJob, isActive, jobPaths, latestConversationJob, listAllJobs, listJobs, newJobId, pruneJobs, readJob, updateJob,
  JOB_ID_RE,
} from "./lib/jobs.mjs";
import { aliasesFor, clearModelCache, needsModelList, resolveModel } from "./lib/models.mjs";
import { IS_WIN, dataDir, readConfig, readJson, workspaceRoot, writeConfig, writeJson } from "./lib/paths.mjs";
import { ROLES, composeFollowUp, composePrompt, continuationRequest } from "./lib/prompts.mjs";
import { renderFooter, renderReview, structuredFrom } from "./lib/render.mjs";
import { describeSensitive, scanSensitive, sensitiveRules } from "./lib/sensitive.mjs";
import { copyTranscript, findLatestTranscript, validateSource } from "./lib/transcript.mjs";
import { collectReviewDiff, diffSnapshots, snapshot } from "./lib/workspace.mjs";

const SELF = fileURLToPath(import.meta.url);
const REVIEW_SCHEMA = join(dirname(SELF), "schemas", "review.schema.json");
const RUN_KINDS = ["ask", "plan", "research", "review", "adversarial-review", "rescue", "transfer"];
const DEFAULT_LEVEL = { ask: "read", plan: "read", research: "read", review: "read", "adversarial-review": "read", rescue: "write", transfer: "read" };
/** Foreground runs stay under Claude Code's 10-minute limit for one command. */
const FOREGROUND_TIMEOUT_SEC = 540;
const BACKGROUND_TIMEOUT_SEC = 3600;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const out = (s = "") => process.stdout.write(s.endsWith("\n") ? s : s + "\n");

class UserError extends Error {}

function requireAgy() {
  const exe = findAgy();
  if (!exe) throw new UserError("agy (Google Antigravity CLI) is not installed or not on PATH. Run /agy:install, or set AGY_BIN to the agy executable.");
  return exe;
}

/** Read --input (then delete it) and merge its leading flags with the command-line flags. */
function readInput(flags, positionals) {
  let fileFlags = {};
  let text = positionals.join(" ");
  if (flags.input) {
    const file = resolve(flags.input);
    let raw = "";
    try { raw = readFileSync(file, "utf8"); } catch (e) { throw new UserError(`Cannot read input file ${file}: ${e.message}`); }
    try { unlinkSync(file); } catch {}
    const split = splitInput(raw);
    fileFlags = split.flags;
    text = [split.text, text].filter(Boolean).join("\n");
  }
  const merged = { ...fileFlags, ...flags };
  delete merged.input;
  return { flags: merged, text: text.trim() };
}

function resolveConversation(root, flags) {
  if (!flags.resume) return { conversation: null, previous: null };
  if (typeof flags.resume === "string") {
    if (UUID_RE.test(flags.resume)) return { conversation: flags.resume, previous: listJobs(root).find((j) => j.conversationId === flags.resume) || null };
    if (JOB_ID_RE.test(flags.resume)) {
      const job = readJob(root, flags.resume);
      if (!job || !job.conversationId) throw new UserError(`Job ${flags.resume} has no agy conversation to resume.`);
      return { conversation: job.conversationId, previous: job };
    }
    throw new UserError(`--resume expects a conversation id or a job id, got "${flags.resume}".`);
  }
  const job = latestConversationJob(root);
  if (!job) throw new UserError("There is no earlier agy conversation in this workspace to resume. Run without --resume.");
  return { conversation: job.conversationId, previous: job };
}

function resolveModelFor(exe, flags, notes) {
  const cfg = readConfig();
  const input = flags.model || cfg.defaultModel || null;
  const effort = flags.effort || (!flags.model ? cfg.defaultEffort : null) || null;
  let models = [];
  if (needsModelList(input, effort)) {
    const list = listModels(exe);
    models = list.models;
    if (list.stale) notes.push("model list is stale (agy models failed); using the cached list");
  }
  try {
    return resolveModel(input, models, effort);
  } catch (e) {
    throw new UserError(e.message);
  }
}

/** Build everything a run needs and record it as a job. Returns { root, id, spec }. */
function prepareRun(kind, cwd, rawFlags, positionals) {
  const exe = requireAgy();
  const root = workspaceRoot(cwd);
  const { flags, text } = readInput(rawFlags, positionals);
  const notes = [];

  const version = agyVersion(exe);
  if (version && compareSemver(version, MIN_AGY_VERSION) < 0) notes.push(`agy ${version} is older than ${MIN_AGY_VERSION}; run /agy:update`);

  const level = kind === "transfer" ? "read" : resolveLevel(flags, DEFAULT_LEVEL[kind]);
  const sandbox = sandboxStatus();
  if (!sandbox.available && level !== "auto") notes.push(`terminal sandbox not available (${sandbox.method}: ${sandbox.detail}); commands are disabled for this run`);

  const cfg = readConfig();
  let sensitive = null;
  let rules = [];
  if (protectsSensitive(level, flags)) {
    const scan = scanSensitive(root, cfg.sensitive || {});
    const conv = sensitiveRules(scan);
    rules = conv.rules;
    sensitive = describeSensitive(scan, root);
    if (conv.skipped.length) notes.push(`could not protect ${conv.skipped.length} secret path(s) with glob characters in their names: ${conv.skipped.slice(0, 3).join(", ")}`);
  }

  let settings;
  try { settings = buildSettings({ level, root, sandbox: sandbox.available, sensitiveRules: rules }); } catch (e) { throw new UserError(e.message); }
  const { conversation, previous } = resolveConversation(root, flags);
  const policy = buildPolicy({ level, root, sandbox: sandbox.available, sensitive, replaces: Boolean(previous && previous.level && previous.level !== level) });
  const model = resolveModelFor(exe, flags, notes);

  const id = newJobId();
  const paths = jobPaths(root, id);
  let material = [];
  let request = text;
  let addDirs = [];
  let jsonSchemaPath = null;
  let preview = text;

  if (kind === "review" || kind === "adversarial-review") {
    let change;
    try { change = collectReviewDiff(root, { base: flags.base || null, sensitiveCfg: cfg.sensitive || {} }); } catch (e) { throw new UserError(e.message); }
    if (!change.diff) throw new UserError(flags.base ? `Nothing to review: no committed changes since ${flags.base}.` : "Nothing to review: no uncommitted changes. Use --base <ref> to review a branch.");
    const head = [`Scope: ${change.label}`, `Files: ${change.files.join(", ") || "(none listed)"}`];
    if (change.skipped.length) head.push(`Not included: ${change.skipped.join(", ")}`);
    if (change.truncated) head.push("The diff was truncated; read the files for the rest.");
    material = [{ title: "Change under review", body: `${head.join("\n")}\n\n\`\`\`diff\n${change.diff}\n\`\`\`` }];
    request = text ? `Review the change above. Focus on: ${text}` : "Review the change above.";
    jsonSchemaPath = REVIEW_SCHEMA;
    preview = `${change.label}${text ? ` — ${text}` : ""}`;
  } else if (kind === "plan") {
    if (!text) throw new UserError("plan needs a problem brief.");
    material = [{ title: "Problem brief", body: text }];
    request = "Write your independent plan for the task in the brief.";
  } else if (kind === "transfer") {
    if (!text) throw new UserError("transfer needs a handoff brief.");
    let src;
    try { src = flags.source ? validateSource(flags.source) : findLatestTranscript([cwd, root]); } catch (e) { throw new UserError(e.message); }
    if (!src) throw new UserError("Could not find this project's Claude Code session transcript. Pass it with --source <path to .jsonl>.");
    const dest = copyTranscript(src, paths.transcriptDir);
    addDirs = [paths.transcriptDir];
    material = [{ title: "Handoff brief", body: text },
      { title: "Session transcript", body: `Full Claude Code session transcript (a copy, JSONL): ${dest}` }];
    request = "Read the brief (and the transcript where you need details). Reply with the goal, the current state, the decisions already made and the next steps you propose. Do not start the work yet.";
  } else if (!text) {
    throw new UserError(`${kind} needs a request.`);
  }

  // A follow-up turn carries the policy and the user's message. Reviews also resend the
  // current diff, since re-reviewing after fixes is the usual reason to resume one.
  let prompt;
  if (conversation) {
    const isReview = kind === "review" || kind === "adversarial-review";
    if (!isReview && !text) throw new UserError("--resume needs a follow-up message.");
    const body = isReview ? [material.map((m) => `## ${m.title}\n${m.body}`).join("\n\n"), request].join("\n\n") : text;
    prompt = composeFollowUp({ policy, request: body });
  } else {
    prompt = composePrompt({ policy, role: ROLES[kind], material, request });
  }
  const background = Boolean(flags.background);
  const timeoutSec = flags.timeout ? Math.max(30, Number(flags.timeout) || 0) : (background ? BACKGROUND_TIMEOUT_SEC : FOREGROUND_TIMEOUT_SEC);

  createJob(root, {
    id, kind, level, status: "queued", background,
    requestedModel: flags.model || null, model: model.model, effort: model.effort,
    resumedFrom: previous ? previous.id : null, conversationId: conversation,
    preview: String(preview).replace(/\s+/g, " ").slice(0, 120),
  });
  writeJson(paths.settings, settings);
  writeJson(paths.spec, {
    exe, kind, level, root, prompt, policy, model: model.model, effort: model.effort, conversation, addDirs, timeoutSec,
    jsonSchemaPath, notes, transcriptDir: kind === "transfer" ? paths.transcriptDir : null,
  });
  pruneJobs(root);
  return { root, id, background };
}

function answerFrom(kind, r) {
  if (r.spawnError) return `agy could not be started: ${r.spawnError}`;
  const res = r.result;
  if (!res) {
    const tail = (r.stderr || "").trim().split(/\r?\n/).slice(-8).join("\n");
    return `agy finished without a result (exit ${r.exitCode}).${tail ? `\n\n${tail}` : ""}`;
  }
  if (res.status !== "SUCCESS") return `agy reported ${res.status}${res.error ? `: ${res.error}` : ""}`;
  if (kind === "review" || kind === "adversarial-review") {
    const md = renderReview(structuredFrom(res));
    if (md) return md;
  }
  const text = String(res.response || r.text || "").trim();
  if (text) return text;
  const tail = (r.stderr || "").trim().split(/\r?\n/).slice(-4).join("\n");
  return `agy returned no answer.${tail ? `\n\n${tail}` : ""}`;
}

/** Execute a prepared job (in this process, or in a background worker). Returns the output text. */
async function executeJob(root, id) {
  const paths = jobPaths(root, id);
  const spec = readJson(paths.spec, null);
  if (!spec) throw new UserError(`Job ${id} has no run spec.`);
  updateJob(root, id, { status: "running", startedAt: new Date().toISOString(), workerPid: process.pid });
  appendLog(root, id, `start ${spec.kind} (level ${spec.level}${spec.model ? `, model ${spec.model}` : ""})`);
  const hooks = {
    onEvent: (e) => {
      if (e.kind === "init") appendLog(root, id, `model ${e.model || describeDefaultModel()}`);
      else if (e.kind === "tool") appendLog(root, id, `${e.name} ${e.state}${e.error ? `: ${String(e.error).split("\n")[0].slice(0, 160)}` : ""}`);
      else if (e.kind === "retry") appendLog(root, id, `retry ${e.attempt}: ${e.reason}`);
      else if (e.kind === "result") appendLog(root, id, `result ${e.status}`);
    },
    onSpawn: (pid) => updateJob(root, id, { agyPid: pid }),
  };
  const before = snapshot(root);
  const base = { cwd: root, settingsPath: paths.settings, model: spec.model, effort: spec.effort, addDirs: spec.addDirs,
    timeoutSec: spec.timeoutSec, jsonSchemaPath: spec.jsonSchemaPath };
  let r = await runAgy(spec.exe, { ...base, prompt: spec.prompt, conversation: spec.conversation }, hooks);
  let denied = [...(r.result?.denied_actions || [])];
  let continued = false;
  const empty = r.result && r.result.status === "SUCCESS" && !String(r.result.response || "").trim();
  const convId = r.conversationId || spec.conversation;
  if (empty && denied.length && convId && !r.timedOut) {
    appendLog(root, id, "agy stopped after a blocked tool call; resuming once");
    const prompt = composeFollowUp({ policy: spec.policy, request: continuationRequest(denied) });
    const r2 = await runAgy(spec.exe, { ...base, jsonSchemaPath: null, prompt, conversation: convId }, hooks);
    denied = [...denied, ...(r2.result?.denied_actions || [])];
    continued = true;
    if (r2.result) r = { ...r2, init: r2.init || r.init, conversationId: r2.conversationId || convId };
  }
  const changes = diffSnapshots(before, snapshot(root)) || [];
  const status = r.result?.status || (r.spawnError ? "SPAWN_ERROR" : "NO_RESULT");
  const ok = status === "SUCCESS" && !r.timedOut;
  const notes = [...(spec.notes || [])];
  let body = answerFrom(spec.kind, r);
  if (spec.kind === "transfer" && ok && (r.conversationId || convId)) {
    const cid = r.conversationId || convId;
    body += `\n\n---\nContinue with agy in a terminal, from ${root}:\n\n    agy --conversation ${cid} --add-dir "${spec.transcriptDir}"\n\n` +
      "That interactive session uses your own agy settings; the plugin's access level applied only to this first turn.";
  }
  const footer = renderFooter({
    model: r.init?.model || spec.model || describeDefaultModel(), level: spec.level, conversationId: r.conversationId || convId, jobId: id,
    denied, changes, continued, timedOut: r.timedOut, status, notes,
  });
  const text = `${body}\n\n${footer}`.trim();
  writeFileSync(paths.out, text + "\n", "utf8");
  updateJob(root, id, {
    status: ok ? "done" : "failed", endedAt: new Date().toISOString(), conversationId: r.conversationId || convId,
    actualModel: r.init?.model || null, resultStatus: status, timedOut: Boolean(r.timedOut), denied, changes: changes.length,
    continued, summary: body.split(/\r?\n/).find((l) => l.trim())?.slice(0, 160) || "",
  });
  appendLog(root, id, `end ${ok ? "done" : "failed"}`);
  return { text, ok };
}

async function cmdRun(kind, cwd, flags, positionals) {
  const { root, id, background } = prepareRun(kind, cwd, flags, positionals);
  if (background) {
    const child = spawn(process.execPath, [SELF, "_worker", "--cwd", root, "--job", id], { detached: true, stdio: "ignore", windowsHide: true });
    child.unref();
    updateJob(root, id, { workerPid: child.pid });
    out(`Started background job ${id} (${kind}).\nCheck progress with /agy:status ${id}; get the answer with /agy:result ${id}.`);
    return 0;
  }
  const { text, ok } = await executeJob(root, id);
  out(text);
  return ok ? 0 : 1;
}

async function cmdWorker(flags) {
  const root = resolve(flags.cwd || process.cwd());
  const id = flags.job;
  try {
    await executeJob(root, id);
  } catch (e) {
    updateJob(root, id, { status: "failed", endedAt: new Date().toISOString(), summary: e.message });
    try { writeFileSync(jobPaths(root, id).out, `The background job failed: ${e.message}\n`, "utf8"); } catch {}
  }
  return 0;
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

/** Mark jobs whose worker died without finishing. */
function reconcile(root, job) {
  if (job.status === "running" && job.background && job.workerPid && !pidAlive(job.workerPid)) {
    return updateJob(root, job.id, { status: "failed", endedAt: new Date().toISOString(), summary: "the background worker exited unexpectedly" });
  }
  return job;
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
  const root = workspaceRoot(cwd);
  const id = positionals[0];
  if (id) {
    if (!JOB_ID_RE.test(id)) throw new UserError(`Not a job id: ${id}`);
    let job = readJob(root, id);
    if (!job) throw new UserError(`No job ${id} in this workspace.`);
    if (flags.wait) {
      const deadline = Date.now() + FOREGROUND_TIMEOUT_SEC * 1000;
      while (isActive(reconcile(root, job)) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 3000));
        job = readJob(root, id);
      }
    }
    job = reconcile(root, job);
    out(`${job.id}  ${job.kind}  level ${job.level}  ${job.status}  ${elapsed(job)}`);
    if (job.preview) out(`request: ${job.preview}`);
    if (job.actualModel || job.model) out(`model: ${job.actualModel || job.model}`);
    if (job.conversationId) out(`conversation: ${job.conversationId}`);
    if (isActive(job)) out(`latest: ${lastLogLine(root, id)}`);
    else out(`answer: /agy:result ${job.id}`);
    return 0;
  }
  const jobs = listJobs(root).slice(0, Number(flags.lines) || 10).map((j) => reconcile(root, j));
  if (!jobs.length) { out("No agy jobs in this workspace yet."); return 0; }
  for (const j of jobs) {
    out(`${j.id}  ${j.kind.padEnd(18)} ${j.level.padEnd(5)} ${j.status.padEnd(9)} ${elapsed(j).padStart(7)}  ${j.preview || ""}`);
    if (isActive(j)) out(`    latest: ${lastLogLine(root, j.id)}`);
  }
  return 0;
}

function cmdResult(cwd, positionals) {
  const root = workspaceRoot(cwd);
  let id = positionals[0];
  if (id && !JOB_ID_RE.test(id)) throw new UserError(`Not a job id: ${id}`);
  if (!id) {
    const job = listJobs(root).find((j) => !isActive(j));
    if (!job) { out("No finished agy jobs in this workspace."); return 0; }
    id = job.id;
  }
  const job = readJob(root, id);
  if (!job) throw new UserError(`No job ${id} in this workspace.`);
  if (isActive(reconcile(root, job))) { out(`Job ${id} is still ${job.status}. Check /agy:status ${id}.`); return 0; }
  const file = jobPaths(root, id).out;
  out(existsSync(file) ? readFileSync(file, "utf8") : `Job ${id} produced no output.`);
  return 0;
}

function cmdCancel(cwd, positionals) {
  const root = workspaceRoot(cwd);
  const id = positionals[0];
  if (id && !JOB_ID_RE.test(id)) throw new UserError(`Not a job id: ${id}`);
  const targets = listJobs(root).filter((j) => isActive(j) && (!id || j.id === id));
  if (!targets.length) { out(id ? `Job ${id} is not running.` : "No running agy jobs in this workspace."); return 0; }
  for (const j of targets) {
    killTree(j.agyPid);
    if (j.workerPid && j.workerPid !== process.pid) killTree(j.workerPid);
    updateJob(root, j.id, { status: "cancelled", endedAt: new Date().toISOString(), summary: "cancelled by the user" });
    out(`Cancelled ${j.id} (${j.kind}).`);
  }
  return 0;
}

function cmdModels(flags) {
  const exe = requireAgy();
  const { models, cached, stale, error } = listModels(exe, { force: Boolean(flags.refresh) });
  const cfg = readConfig();
  out(`Default model: ${cfg.defaultModel ? `${cfg.defaultModel} (set with /agy:model)` : "agy's own default"}${cfg.defaultEffort ? `, effort ${cfg.defaultEffort}` : ""}`);
  if (!models.length) {
    out(`\nCould not read the model list${error ? `: ${error}` : ""}. Sign in by running \`agy\` once in a terminal.`);
    return 1;
  }
  out(`\nModels available to this account${cached ? (stale ? " (cached, stale)" : " (cached)") : ""}:`);
  const w = Math.max(...models.map((m) => m.slug.length));
  for (const m of models) {
    const a = aliasesFor(m.slug, models);
    out(`  ${m.slug.padEnd(w)}  ${m.label}${a.length ? `   alias: ${a.join(", ")}` : ""}`);
  }
  out("\nPass --model <slug | label | alias> and --effort <low|medium|high|xhigh|max> to any run command.");
  out("Aliases follow the newest family on this account. A slug that ends in a tier (…-high) already fixes the effort.");
  return 0;
}

function cmdModel(flags, positionals) {
  const cfg = readConfig();
  const value = (flags.model || positionals.join(" ")).trim();
  if (!value && !flags.effort) {
    out(`Default model: ${cfg.defaultModel || "agy's own default"}${cfg.defaultEffort ? `, effort ${cfg.defaultEffort}` : ""}`);
    out("Set it with /agy:model <slug | label | alias> [--effort <level>]; reset with /agy:model default.");
    return 0;
  }
  if (value === "default" || value === "reset") {
    delete cfg.defaultModel;
    delete cfg.defaultEffort;
    writeConfig(cfg);
    out("Default reset: runs use agy's own default model.");
    return 0;
  }
  const exe = requireAgy();
  const { models } = listModels(exe);
  let resolved;
  try { resolved = resolveModel(value || cfg.defaultModel, models, flags.effort || null); } catch (e) { throw new UserError(e.message); }
  if (value) cfg.defaultModel = value;
  if (flags.effort) cfg.defaultEffort = String(flags.effort).toLowerCase();
  writeConfig(cfg);
  out(`Default model set to "${cfg.defaultModel}"${cfg.defaultEffort ? ` with effort ${cfg.defaultEffort}` : ""} → currently ${resolved.model}${resolved.effort ? ` --effort ${resolved.effort}` : ""}.`);
  if (resolved.source === "passthrough" && models.length && !models.some((m) => m.slug === value || m.label === value)) {
    out(`Note: "${value}" is not in this account's model list; agy will reject it until it is available. See /agy:models.`);
  }
  return 0;
}

async function probeSandbox(exe, root) {
  const settings = buildSettings({ level: "read", root, sandbox: true, sensitiveRules: [] });
  const file = join(tmpdir(), `agy-cc-probe-${process.pid}.json`);
  writeJson(file, settings);
  try {
    const r = await runAgy(exe, { cwd: root, settingsPath: file, timeoutSec: 120,
      prompt: "Run exactly this terminal command and reply with its output only: echo AGY_SANDBOX_OK" });
    const resp = String(r.result?.response || "");
    const denied = r.result?.denied_actions || [];
    if (resp.includes("AGY_SANDBOX_OK") && !denied.length) return { available: true, detail: "probe command ran in the sandbox" };
    if (denied.some((d) => d.action === "command")) return { available: false, detail: "probe command was denied (no sandbox)" };
    return { available: null, detail: `inconclusive: ${(r.result?.error || resp || r.stderr || "no output").trim().slice(0, 200)}` };
  } finally {
    try { unlinkSync(file); } catch {}
  }
}

async function cmdSetup(cwd, flags) {
  const root = workspaceRoot(cwd);
  out(`node: ${process.version}`);
  const exe = findAgy();
  out(`agy: ${exe || "NOT FOUND — run /agy:install, or set AGY_BIN"}`);
  if (!exe) return 1;
  const version = agyVersion(exe);
  const old = version && compareSemver(version, MIN_AGY_VERSION) < 0;
  out(`agy version: ${version || "unknown"}${old ? ` — older than ${MIN_AGY_VERSION}, run /agy:update` : ""}`);
  const list = listModels(exe, { force: true });
  if (list.models.length) out(`sign-in: OK (${list.models.length} models available${list.models.length <= 6 ? "; a list this short can mean the sign-in is incomplete" : ""})`);
  else out(`sign-in: FAILED — run \`agy\` once in a terminal to sign in${list.error ? ` (${list.error.split("\n")[0]})` : ""}`);
  if (flags.probe) {
    out("sandbox: probing with one real agy run…");
    const p = await probeSandbox(exe, root);
    if (p.available !== null) saveSandboxProbe(p.available, p.detail);
    out(`sandbox: ${p.available === null ? "UNKNOWN" : p.available ? "available" : "NOT available"} (${p.detail})`);
  } else {
    const s = sandboxStatus();
    out(`sandbox: ${s.available ? "available" : "NOT available"} (${s.method}: ${s.detail})${s.method === "probe" ? "" : " — /agy:setup --probe checks with one real run"}`);
  }
  const cfg = readConfig();
  out(`default model: ${cfg.defaultModel || "agy's own default"}${cfg.defaultEffort ? `, effort ${cfg.defaultEffort}` : ""}`);
  out(`data directory: ${dataDir()}`);
  out(`workspace: ${root}`);
  return list.models.length && !old ? 0 : 1;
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
  const r = IS_WIN
    ? spawnSync("powershell", ["-NoProfile", "-Command", "irm https://antigravity.google/cli/install.ps1 | iex"], { stdio: "inherit" })
    : spawnSync("bash", ["-c", "curl -fsSL https://antigravity.google/cli/install.sh | bash"], { stdio: "inherit" });
  const now = findAgy();
  if (now) { out(`\nagy installed: ${now}\nNext: run \`agy\` once in a terminal to sign in, then /agy:setup.`); return 0; }
  out(`\nThe installer finished (exit ${r.status}) but agy was not found. Open a new terminal (PATH may have changed) or set AGY_BIN.`);
  return 1;
}

function cmdUpdate() {
  const exe = requireAgy();
  const before = agyVersion(exe);
  out(`Updating agy (current ${before || "unknown"})…`);
  agySync(exe, ["update"], { stdio: "inherit", timeout: 300000 });
  const after = agyVersion(exe);
  clearModelCache();
  out(`agy version: ${before || "?"} → ${after || "?"}. The model list will be re-read on next use.`);
  if (after && before && after !== before) {
    const log = agySync(exe, ["changelog"], { encoding: "utf8", timeout: 30000 }).stdout || "";
    const head = log.trim().split(/\r?\n/).slice(0, 40).join("\n");
    if (head) out(`\nRecent changes:\n${head}`);
  }
  return 0;
}

function cmdCleanup(flags) {
  const exe = requireAgy();
  const maxAge = flags.all ? 0 : parseDuration(flags["older-than"] || "7d");
  if (maxAge === null) throw new UserError(`Cannot parse --older-than "${flags["older-than"]}" (use e.g. 7d, 12h, 2w).`);
  const now = Date.now();
  const jobs = listAllJobs().filter((j) => j.conversationId && !j.conversationCleaned && !isActive(j) &&
    (flags.all || j.kind !== "transfer") && now - Date.parse(j.endedAt || j.createdAt) >= maxAge);
  const ids = [...new Set(jobs.map((j) => j.conversationId))];
  if (!ids.length) { out("No plugin-created agy conversations match."); return 0; }
  out(`${flags["dry-run"] ? "Would delete" : "Deleting"} ${ids.length} agy conversation(s) created by this plugin${flags.all ? "" : ` (older than ${flags["older-than"] || "7d"}; handoff conversations kept)`}.`);
  if (flags["dry-run"]) { for (const id of ids) out(`  ${id}`); return 0; }
  let failed = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const r = agySync(exe, ["conversations", "clean", "--yes", ...ids.slice(i, i + 50)], { encoding: "utf8", timeout: 120000 });
    if (r.status !== 0) { failed++; out((r.stderr || r.stdout || "").trim()); }
  }
  if (!failed) for (const j of jobs) { try { writeJson(j._metaPath, { ...readJson(j._metaPath, {}), conversationCleaned: true }); } catch {} }
  out(failed ? "Some deletions failed; see above." : "Done.");
  return failed ? 1 : 0;
}

function cmdNewInput() {
  out(join(tmpdir(), `agy-input-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.txt`));
  return 0;
}

function cmdHelp() {
  out([
    "agy companion — usage: node agy-companion.mjs <command> [flags]",
    "",
    "Run commands (input via --input <file>: leading flags, then the request text):",
    "  ask | plan | research | review | adversarial-review | rescue | transfer",
    "  level:   --read | --write | --auto        (default: rescue → write, others → read)",
    "  model:   --model <slug|label|alias>  --effort <low|medium|high|xhigh|max>",
    "  session: --resume [conversation-id|job-id]   --background   --timeout <seconds>",
    "  secrets: --allow-sensitive (read level)   --protect-sensitive (write/auto)",
    "  review:  --base <ref>      transfer: --source <session .jsonl>",
    "",
    "Jobs:        status [id] [--wait] | result [id] | cancel [id]",
    "Models:      models [--refresh] | model [value|default] [--effort <level>]",
    "Maintenance: setup [--probe] | install [--yes] | update | cleanup [--older-than 7d|--all] [--dry-run] | new-input",
  ].join("\n"));
  return 0;
}

async function main() {
  const { sub, flags, positionals } = parseArgv(process.argv.slice(2));
  const cwd = flags.cwd ? resolve(flags.cwd) : process.cwd();
  if (RUN_KINDS.includes(sub)) return cmdRun(sub, cwd, flags, positionals);
  switch (sub) {
    case "_worker": return cmdWorker(flags);
    case "status": return cmdStatus(cwd, flags, positionals);
    case "result": return cmdResult(cwd, positionals);
    case "cancel": return cmdCancel(cwd, positionals);
    case "models": return cmdModels(flags);
    case "model": return cmdModel(flags, positionals);
    case "setup": return cmdSetup(cwd, flags);
    case "install": return cmdInstall(flags);
    case "update": return cmdUpdate();
    case "cleanup": return cmdCleanup(flags);
    case "new-input": return cmdNewInput();
    case undefined: case "help": case "--help": return cmdHelp();
    default: throw new UserError(`Unknown command "${sub}". Run with "help" for usage.`);
  }
}

main().then((code) => { process.exitCode = code ?? 0; }).catch((e) => {
  if (e instanceof UserError) { out(e.message); process.exitCode = 2; }
  else { out(`agy companion error: ${e.stack || e.message}`); process.exitCode = 1; }
});
