// The current Claude Code session, and its transcript for /agy:transfer.
// The session id comes from Claude Code (CLAUDE_CODE_SESSION_ID), else from the plugin's
// SessionStart hook. The transcript is the one given with --source, else the path Claude
// Code reported to the hook (transcript_path, exported as AGY_CC_TRANSCRIPT); the plugin
// never guesses one, since a guess could hand over another session.
import { chmodSync, copyFileSync, existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { ensureDir } from "./paths.mjs";

export function claudeConfigDir() {
  return process.env.CLAUDE_CONFIG_DIR ? resolve(process.env.CLAUDE_CONFIG_DIR) : join(homedir(), ".claude");
}

/**
 * The Claude Code session this process runs in, and where its id came from: Claude Code
 * sets CLAUDE_CODE_SESSION_ID for the commands it runs (it follows /clear and needs no
 * hook); the plugin's SessionStart hook exports the same id for Claude Code versions
 * without it. Returns { id, source } with id null when neither is set.
 */
export function claudeSessionInfo() {
  if (process.env.CLAUDE_CODE_SESSION_ID) return { id: process.env.CLAUDE_CODE_SESSION_ID, source: "Claude Code" };
  if (process.env.AGY_CC_CLAUDE_SESSION_ID) return { id: process.env.AGY_CC_CLAUDE_SESSION_ID, source: "the plugin's SessionStart hook" };
  return { id: null, source: null };
}

export function currentClaudeSession() {
  return claudeSessionInfo().id;
}

/** Validate a path the user typed: a regular .jsonl file whose real path is inside <config>/projects. */
export function validateSource(src) {
  const full = isAbsolute(src) ? src : resolve(src);
  if (!full.endsWith(".jsonl")) throw new Error(`Not a .jsonl transcript: ${full}`);
  let st;
  try { st = lstatSync(full); } catch { throw new Error(`Transcript not found: ${full}`); }
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`The transcript must be a regular file, not a link: ${full}`);
  const projectsDir = resolve(join(claudeConfigDir(), "projects"));
  if (!existsSync(projectsDir)) throw new Error(`Claude Code's projects folder was not found: ${projectsDir}`);
  const projects = realpathSync(projectsDir);
  const rel = relative(projects, realpathSync(full));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`The transcript must be inside ${projects}.`);
  return full;
}

/**
 * The transcript to hand over: --source (validated; an invalid one is an error), else the
 * hook's path when it is a regular .jsonl file. Returns { path, how }, or { path: null, why }
 * when there is none, and the handoff then relies on the brief alone.
 */
export function pickTranscript({ source = null } = {}) {
  if (source) return { path: validateSource(source), how: "given with --source" };
  const hookPath = process.env.AGY_CC_TRANSCRIPT;
  if (!hookPath) return { path: null, why: "the plugin's SessionStart hook did not report this session's transcript" };
  let st = null;
  try { st = lstatSync(hookPath); } catch {}
  if (!st) return { path: null, why: `this session's transcript was not found at ${hookPath}` };
  if (!hookPath.endsWith(".jsonl") || st.isSymbolicLink() || !st.isFile()) return { path: null, why: `${hookPath} is not a regular .jsonl file` };
  return { path: hookPath, how: "this Claude Code session" };
}

/** Copy the transcript into its own private directory, given to agy with --add-dir. */
export function copyTranscript(src, destDir) {
  ensureDir(destDir);
  const dest = join(destDir, basename(src));
  copyFileSync(src, dest);
  try { chmodSync(dest, 0o600); } catch {}
  return dest;
}
