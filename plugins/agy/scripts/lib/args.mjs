// Argument handling. Slash commands hand the companion one input file that holds the
// user's raw arguments (or a brief Claude wrote) — leading `--flags` are parsed out of
// it here, so nothing user-supplied ever goes through a shell command line.

/** Flags that take no value. */
export const BOOLEAN_FLAGS = new Set([
  "read", "write", "auto", "background", "fresh", "allow-sensitive", "protect-sensitive",
  "json", "refresh", "yes", "probe", "dry-run", "all", "wait",
]);
/** Flags that take a value. */
export const VALUE_FLAGS = new Set([
  "model", "effort", "timeout", "base", "source", "cwd", "input", "older-than", "lines", "job",
]);
/** Flags whose value is optional (consumed only when it looks like an id). */
export const OPTIONAL_VALUE_FLAGS = new Set(["resume"]);

const ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{8}-\d{6}-[a-z0-9]{4})$/i;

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
  if (has || cur) tokens.push(cur);
  return tokens;
}

function setFlag(out, name, value) {
  out.flags[name] = value;
}

/**
 * Parse argv-style tokens. Unknown `--flags` are kept as text (they may be part of the
 * request). Returns { flags, positionals }.
 */
export function parseTokens(tokens) {
  const out = { flags: {}, positionals: [] };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const m = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/.exec(t);
    if (!m) { out.positionals.push(t); continue; }
    const [, name, inline] = m;
    if (BOOLEAN_FLAGS.has(name)) { setFlag(out, name, true); continue; }
    if (VALUE_FLAGS.has(name)) {
      if (inline !== undefined) setFlag(out, name, inline);
      else if (i + 1 < tokens.length) setFlag(out, name, tokens[++i]);
      continue;
    }
    if (OPTIONAL_VALUE_FLAGS.has(name)) {
      if (inline !== undefined) setFlag(out, name, inline);
      else if (i + 1 < tokens.length && ID_LIKE.test(tokens[i + 1])) setFlag(out, name, tokens[++i]);
      else setFlag(out, name, true);
      continue;
    }
    out.positionals.push(t);
  }
  return out;
}

/**
 * Split an input file into leading flags and the request text. Flags are only read
 * from the beginning; everything after the first non-flag token is the request,
 * kept verbatim (including newlines and any later `--words`).
 */
export function splitInput(text) {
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
    return tok;
  };
  for (;;) {
    skipWs();
    if (!src.startsWith("--", pos)) break;
    const save = pos;
    const tok = readToken();
    const m = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/.exec(tok);
    const name = m && m[1];
    if (!name || !(BOOLEAN_FLAGS.has(name) || VALUE_FLAGS.has(name) || OPTIONAL_VALUE_FLAGS.has(name))) {
      pos = save;
      break;
    }
    flagTokens.push(tok);
    if (m[2] === undefined && (VALUE_FLAGS.has(name) || OPTIONAL_VALUE_FLAGS.has(name))) {
      skipWs();
      const save2 = pos;
      const val = readToken();
      if (VALUE_FLAGS.has(name) || ID_LIKE.test(val)) flagTokens.push(val);
      else pos = save2;
    }
  }
  const { flags } = parseTokens(flagTokens);
  return { flags, text: src.slice(pos).trim() };
}

/** Parse the companion's own argv: subcommand, flags, positionals. */
export function parseArgv(argv) {
  const [sub, ...rest] = argv;
  const { flags, positionals } = parseTokens(rest);
  return { sub, flags, positionals };
}

/** Parse "7d", "12h", "30m", "2w" into milliseconds; null when invalid. */
export function parseDuration(s) {
  const m = /^(\d+)\s*([smhdw])$/i.exec(String(s ?? "").trim());
  if (!m) return null;
  const n = Number(m[1]);
  const unit = { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7, w: 6.048e8 }[m[2].toLowerCase()];
  return n * unit;
}
