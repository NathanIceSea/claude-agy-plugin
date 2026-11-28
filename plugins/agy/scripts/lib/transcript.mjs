// Locating the current Claude Code session transcript for /agy:transfer.
// Claude Code stores sessions as JSONL under <config>/projects/<encoded cwd>/, where the
// encoded name replaces every character other than ASCII letters and digits with "-".
import { copyFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { ensureDir } from "./paths.mjs";

export function claudeConfigDir() {
  return process.env.CLAUDE_CONFIG_DIR ? resolve(process.env.CLAUDE_CONFIG_DIR) : join(homedir(), ".claude");
}

export function encodeProjectDir(cwd) {
  return resolve(cwd).replace(/[^A-Za-z0-9]/g, "-");
}

/** Newest *.jsonl for any of the given directories; null when none is found. */
export function findLatestTranscript(dirs) {
  const projects = join(claudeConfigDir(), "projects");
  let best = null;
  for (const d of dirs) {
    const dir = join(projects, encodeProjectDir(d));
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".jsonl")) continue;
      const full = join(dir, name);
      let mtime = 0;
      try { mtime = statSync(full).mtimeMs; } catch { continue; }
      if (!best || mtime > best.mtime) best = { path: full, mtime };
    }
  }
  return best ? best.path : null;
}

/** Validate an explicit --source: must be a .jsonl inside <config>/projects. */
export function validateSource(src) {
  const full = isAbsolute(src) ? src : resolve(src);
  const projects = resolve(join(claudeConfigDir(), "projects"));
  const rel = relative(projects, full);
  const inside = Boolean(rel) && !rel.startsWith("..") && !isAbsolute(rel);
  if (!full.endsWith(".jsonl") || !existsSync(full)) throw new Error(`Transcript not found or not a .jsonl file: ${full}`);
  if (!inside) throw new Error(`The transcript must be inside ${projects}.`);
  return full;
}

/** Copy the transcript into its own directory, which is then given to agy with --add-dir. */
export function copyTranscript(src, destDir) {
  ensureDir(destDir);
  const dest = join(destDir, basename(src));
  copyFileSync(src, dest);
  return dest;
}
