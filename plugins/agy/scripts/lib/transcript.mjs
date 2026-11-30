// Locating the current Claude Code session transcript for /agy:transfer.
// The session hook exports the transcript path of the running session; without it the
// newest transcript of the project is used, but only when it is unambiguous.
// Claude Code stores sessions as JSONL under <config>/projects/<encoded cwd>/, where the
// encoded name replaces every character other than ASCII letters and digits with "-".
import { chmodSync, copyFileSync, existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { ensureDir } from "./paths.mjs";

/** Other transcripts written this recently make "the newest one" ambiguous. */
export const AMBIGUITY_WINDOW_MS = 2 * 60 * 60 * 1000;

export function claudeConfigDir() {
  return process.env.CLAUDE_CONFIG_DIR ? resolve(process.env.CLAUDE_CONFIG_DIR) : join(homedir(), ".claude");
}

export function encodeProjectDir(cwd) {
  return resolve(cwd).replace(/[^A-Za-z0-9]/g, "-");
}

/** The Claude session this process runs in, when the session hook provided it. */
export function currentClaudeSession() {
  return process.env.AGY_CC_CLAUDE_SESSION || null;
}

/** Every *.jsonl transcript of the given project directories, newest first (deduplicated). */
export function transcriptCandidates(dirs) {
  const projects = join(claudeConfigDir(), "projects");
  const seenDirs = new Set();
  const seenFiles = new Set();
  const out = [];
  for (const d of dirs) {
    const dir = join(projects, encodeProjectDir(d));
    const dirKey = process.platform === "win32" ? dir.toLowerCase() : dir;
    if (seenDirs.has(dirKey) || !existsSync(dir)) continue;
    seenDirs.add(dirKey);
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const full = join(dir, name);
      try {
        const st = lstatSync(full);
        if (!st.isFile()) continue;
        const real = realpathSync(full);
        const key = process.platform === "win32" ? real.toLowerCase() : real;
        if (seenFiles.has(key)) continue;
        seenFiles.add(key);
        out.push({ path: full, mtime: st.mtimeMs });
      } catch {}
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** Validate a transcript path: a regular .jsonl file whose real path is inside <config>/projects. */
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
 * Pick the transcript to hand over: --source, else the session hook's path, else the
 * newest transcript of this project when no other one was written recently.
 */
export function pickTranscript({ source = null, dirs = [] } = {}) {
  if (source) return { path: validateSource(source), how: "given with --source" };
  if (process.env.AGY_CC_TRANSCRIPT) return { path: validateSource(process.env.AGY_CC_TRANSCRIPT), how: "this Claude Code session" };
  const cands = transcriptCandidates(dirs);
  if (!cands.length) throw new Error("Could not find this project's Claude Code session transcript. Pass it with --source <path to .jsonl>.");
  const recent = cands.filter((c) => cands[0].mtime - c.mtime < AMBIGUITY_WINDOW_MS);
  if (recent.length > 1) {
    const list = recent.slice(0, 5).map((c) => `  ${c.path}`).join("\n");
    throw new Error(`Several Claude Code sessions of this project were active recently, so the current one is unclear. Pass one with --source:\n${list}`);
  }
  return { path: validateSource(cands[0].path), how: "the project's newest transcript" };
}

/** Copy the transcript into its own private directory, given to agy with --add-dir. */
export function copyTranscript(src, destDir) {
  ensureDir(destDir);
  const dest = join(destDir, basename(src));
  copyFileSync(src, dest);
  try { chmodSync(dest, 0o600); } catch {}
  return dest;
}
