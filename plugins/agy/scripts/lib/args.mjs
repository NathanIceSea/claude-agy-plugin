// Argument handling. Every slash command hands the companion one input file holding the
// user's raw arguments, so nothing user-supplied goes through a shell command line.
// Each subcommand declares the flags it accepts; anything else is an error, so a typo
// can neither widen a run's permissions nor change what a command acts on.

export class ArgError extends Error {}

const ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{8}-\d{6}-[a-z0-9]{4})$/i;
const FLAG_RE = /^--([a-z][a-z0-9-]*)(?:=([\s\S]*))?$/;

const LEVEL = ["read", "write", "auto"];
const RUN_COMMON = { bool: ["background"], value: ["model", "effort", "timeout"], optional: ["resume"] };

/**
 * Accepted flags per subcommand. `levels` lists the access levels a run command allows;
 * `positionals` says whether bare words are accepted (admin commands).
 */
export const SPECS = {
  ask: { ...RUN_COMMON, bool: [...RUN_COMMON.bool, ...LEVEL, "allow-sensitive", "protect-sensitive", "allow-unprotected-git"], levels: LEVEL },
  plan: { ...RUN_COMMON, bool: [...RUN_COMMON.bool, ...LEVEL, "allow-sensitive", "protect-sensitive", "allow-unprotected-git"], levels: LEVEL },
  research: { ...RUN_COMMON, bool: [...RUN_COMMON.bool, ...LEVEL, "allow-sensitive", "protect-sensitive", "allow-unprotected-git"], levels: LEVEL },
  rescue: { ...RUN_COMMON, bool: [...RUN_COMMON.bool, ...LEVEL, "allow-sensitive", "protect-sensitive", "allow-unprotected-git"], levels: LEVEL },
  review: { ...RUN_COMMON, bool: [...RUN_COMMON.bool, "read", "allow-sensitive"], value: [...RUN_COMMON.value, "base"], levels: ["read"] },
  "adversarial-review": { ...RUN_COMMON, bool: [...RUN_COMMON.bool, "read", "allow-sensitive"], value: [...RUN_COMMON.value, "base"], levels: ["read"] },
  // transfer runs in the background by default (reading a whole transcript can take long);
  // --foreground waits for it. It never continues an earlier conversation.
  transfer: { bool: ["read", "allow-sensitive", "background", "foreground"], value: ["model", "effort", "timeout", "source"], optional: [], levels: ["read"] },
  status: { bool: ["wait"], value: ["lines"], positionals: 1 },
  result: { bool: [], value: [], positionals: 1 },
  cancel: { bool: ["all"], value: [], positionals: 1 },
  models: { bool: ["refresh"], value: [], positionals: 0 },
  model: { bool: [], value: ["effort"], positionals: Infinity },
  setup: { bool: ["probe"], value: [], positionals: 0 },
  install: { bool: ["yes"], value: [], positionals: 0 },
  update: { bool: [], value: [], positionals: 0 },
  cleanup: { bool: ["all"], value: ["older-than", "confirm"], positionals: 0 },
  conversations: { bool: ["all", "workspace"], value: ["session", "confirm"], positionals: Infinity },
  "new-input": { bool: [], value: [], positionals: 0 },
  help: { bool: [], value: [], positionals: Infinity },
};

/** Split a string into shell-like tokens, honouring "double" and 'single' quotes. */
export function tokenize(text) {
  const tokens = [];
  let cur = "";
  let quote = null;
  let has = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) { quote = null; continue; }
      if (ch === "\\" && quote === '"' && text[i + 1] === '"') { cur += '"'; i++; continue; }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (/\s/.test(ch)) {
      if (has || cur) { tokens.push(cur); cur = ""; has = false; }
      continue;
    }
    cur += ch;
    has = true;
  }
  if (quote) throw new ArgError("Unterminated quote in arguments.");
  if (has || cur) tokens.push(cur);
  return tokens;
}

function kindOf(spec, name) {
  if (spec.bool.includes(name)) return "bool";
  if (spec.value.includes(name)) return "value";
  if ((spec.optional || []).includes(name)) return "optional";
  return null;
}

/**
 * Parse tokens against a spec. With `stopAtText`, parsing ends at the first token that
 * is not a flag and the rest is returned as text (run commands); otherwise bare words
 * are positionals (admin commands).
 */
export function parseWithSpec(tokens, spec, { stopAtText = false } = {}) {
  const flags = {};
  const positionals = [];
  let i = 0;
  for (; i < tokens.length; i++) {
    const t = tokens[i];
    const m = FLAG_RE.exec(t);
    if (!m) {
      if (stopAtText) break;
      positionals.push(t);
      continue;
    }
    const [, name, inline] = m;
    const kind = kindOf(spec, name);
    if (!kind) throw new ArgError(`Unknown option --${name}.`);
    if (name in flags) throw new ArgError(`--${name} was given more than once.`);
    if (kind === "bool") {
      if (inline !== undefined) throw new ArgError(`--${name} takes no value.`);
      flags[name] = true;
    } else if (kind === "value") {
      const v = inline !== undefined ? inline : tokens[i + 1];
      if (v === undefined || (inline === undefined && v.startsWith("--")) || v === "") throw new ArgError(`--${name} needs a value.`);
      if (inline === undefined) i++;
      flags[name] = v;
    } else {
      if (inline !== undefined) {
        if (!ID_LIKE.test(inline)) throw new ArgError(`--${name} expects a conversation id or a job id.`);
        flags[name] = inline;
      } else if (i + 1 < tokens.length && ID_LIKE.test(tokens[i + 1])) {
        flags[name] = tokens[++i];
      } else {
        flags[name] = true;
      }
    }
  }
  const limit = spec.positionals ?? 0;
  if (!stopAtText && positionals.length > limit) throw new ArgError(`Unexpected argument: ${positionals[limit]}`);
  if (spec.levels) {
    const given = LEVEL.filter((l) => flags[l]);
    if (given.length > 1) throw new ArgError(`Choose one access level, not ${given.map((l) => `--${l}`).join(" and ")}.`);
  }
  if (flags["allow-sensitive"] && flags["protect-sensitive"]) {
    throw new ArgError("Choose either --allow-sensitive or --protect-sensitive, not both.");
  }
  if (flags.background && flags.foreground) {
    throw new ArgError("Choose either --background or --foreground, not both.");
  }
  return { flags, positionals, rest: tokens.slice(i) };
}

/**
 * Split a run command's input into leading flags and the request text. Flags are read
 * only from the beginning; the request after them is kept verbatim (newlines included).
 */
export function splitInput(text, spec) {
  const src = String(text ?? "").replace(/^﻿/, "");
  let pos = 0;
  const flagTokens = [];
  const skipWs = () => { while (pos < src.length && /\s/.test(src[pos])) pos++; };
  const readToken = () => {
    let tok = "";
    let quote = null;
    while (pos < src.length) {
      const ch = src[pos];
      if (quote) {
        pos++;
        if (ch === quote) { quote = null; continue; }
        tok += ch;
        continue;
      }
      if (/\s/.test(ch)) break;
      if (ch === '"' || ch === "'") { quote = ch; pos++; continue; }
      tok += ch;
      pos++;
    }
    if (quote) throw new ArgError("Unterminated quote in arguments.");
    return tok;
  };
  for (;;) {
    skipWs();
    if (!src.startsWith("--", pos)) break;
    const tok = readToken();
    const m = FLAG_RE.exec(tok);
    if (!m) throw new ArgError(`Cannot read option "${tok}".`);
    const name = m[1];
    const kind = kindOf(spec, name);
    if (!kind) throw new ArgError(`Unknown option --${name}.`);
    flagTokens.push(tok);
    if (m[2] === undefined && kind !== "bool") {
      skipWs();
      if (kind === "value") {
        const val = src.startsWith("--", pos) ? "" : readToken();
        if (val) flagTokens.push(val);
      } else {
        // Optional-value flags (e.g. --resume): peek for a bare id without running the
        // quote reader on ordinary request text (which may start with e.g. "What's").
        const peek = /^([^\s"'`]+)/.exec(src.slice(pos));
        if (peek && ID_LIKE.test(peek[1])) {
          flagTokens.push(peek[1]);
          pos += peek[1].length;
        }
      }
    }
  }
  const { flags } = parseWithSpec(flagTokens, spec);
  return { flags, text: src.slice(pos).trim() };
}

/** Read the companion's own argv: subcommand plus raw tokens (parsed later per spec). */
export function parseArgv(argv) {
  const [sub, ...rest] = argv;
  // --cwd, --input, --preview and the worker's --job are transport options.
  const transport = {};
  const tokens = [];
  for (let i = 0; i < rest.length; i++) {
    const m = FLAG_RE.exec(rest[i]);
    if (m && m[1] === "preview") {
      if (m[2] !== undefined) throw new ArgError("--preview takes no value.");
      transport.preview = true;
    } else if (m && ["cwd", "input", "job"].includes(m[1])) {
      const v = m[2] !== undefined ? m[2] : rest[i + 1];
      if (v === undefined || v === "" || (m[2] === undefined && v.startsWith("--"))) throw new ArgError(`--${m[1]} needs a value.`);
      if (m[2] === undefined) i++;
      transport[m[1]] = v;
    } else {
      tokens.push(rest[i]);
    }
  }
  return { sub, transport, tokens };
}

/** Parse "7d", "12h", "30m", "2w" into milliseconds; null when invalid. */
export function parseDuration(s) {
  const m = /^(\d+)\s*([smhdw])$/i.exec(String(s ?? "").trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7, w: 6.048e8 }[m[2].toLowerCase()];
  return n * unit;
}

/** Strictly positive whole number (e.g. seconds or line count), or an ArgError. */
export function parseSeconds(s, name = "timeout", unit = " of seconds") {
  if (!/^\d+$/.test(String(s ?? "").trim())) throw new ArgError(`--${name} must be a whole number${unit}.`);
  const n = Number(s);
  if (n <= 0) throw new ArgError(`--${name} must be greater than zero.`);
  return n;
}
