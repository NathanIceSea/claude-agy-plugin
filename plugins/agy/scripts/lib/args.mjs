// Argument handling. Every slash command hands the companion one input file holding the
// user's raw arguments, so nothing user-supplied goes through a shell command line.
// Each subcommand declares the flags it accepts; anything else is an error, so a typo
// can neither widen a run's permissions nor change what a command acts on.

export class ArgError extends Error {}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_ID_RE = /^[0-9a-f]{6,8}$/i;
export const CONVERSATION_ID_FORMS = "a full UUID or a 6 to 8 digit hexadecimal short id";
export const isConversationId = (id) => UUID_RE.test(id) || SHORT_ID_RE.test(id);
const FLAG_RE = /^--([a-z][a-z0-9-]*)(?:=([\s\S]*))?$/;

const LEVEL = ["read", "write", "auto"];
const RUN_COMMON = { bool: ["detach"], value: ["model", "effort", "timeout"], optional: ["resume"] };

/**
 * Accepted flags per subcommand. `levels` lists the access levels a run command allows;
 * `positionals` says whether bare words are accepted (admin commands).
 */
export const SPECS = {
  ask: { ...RUN_COMMON, bool: [...RUN_COMMON.bool, ...LEVEL, "allow-unprotected-git"], levels: LEVEL },
  plan: { ...RUN_COMMON, bool: [...RUN_COMMON.bool, ...LEVEL, "allow-unprotected-git"], levels: LEVEL },
  research: { ...RUN_COMMON, bool: [...RUN_COMMON.bool, ...LEVEL, "allow-unprotected-git"], levels: LEVEL },
  rescue: { ...RUN_COMMON, bool: [...RUN_COMMON.bool, ...LEVEL, "allow-unprotected-git"], levels: LEVEL },
  review: { ...RUN_COMMON, bool: [...RUN_COMMON.bool, "read"], value: [...RUN_COMMON.value, "base"], levels: ["read"] },
  "adversarial-review": { ...RUN_COMMON, bool: [...RUN_COMMON.bool, "read"], value: [...RUN_COMMON.value, "base"], levels: ["read"] },
  // transfer never continues an earlier conversation.
  transfer: { bool: ["read", "detach"], value: ["model", "effort", "timeout", "source"], optional: [], levels: ["read"] },
  status: { bool: ["wait"], value: ["lines"], positionals: 1 },
  result: { bool: [], value: [], positionals: 1 },
  cancel: { bool: ["all"], value: [], positionals: 1 },
  models: { bool: ["refresh"], value: [], positionals: 0 },
  model: { bool: [], value: ["effort"], positionals: Infinity },
  setup: { bool: ["probe"], value: [], positionals: 0 },
  install: { bool: ["yes"], value: [], positionals: 0 },
  update: { bool: [], value: [], positionals: 0 },
  cleanup: { bool: ["all"], value: ["older-than"], positionals: 0 },
  conversations: { bool: ["all", "workspace"], value: ["session"], positionals: Infinity },
  "new-input": { bool: [], value: [], positionals: 0 },
  help: { bool: [], value: [], positionals: Infinity },
};

/** Read shell-like tokens and their end offsets without touching any unread text. */
function* readTokens(text) {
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
      if (has) { yield { token: cur, end: i }; cur = ""; has = false; }
      continue;
    }
    cur += ch;
    has = true;
  }
  if (quote) throw new ArgError("Unterminated quote in arguments.");
  if (has) yield { token: cur, end: text.length };
}

export function tokenize(text) {
  return [...readTokens(text)].map(({ token }) => token);
}

function kindOf(spec, name) {
  if (spec.bool.includes(name)) return "bool";
  if (spec.value.includes(name)) return "value";
  if ((spec.optional || []).includes(name)) return "optional";
  return null;
}

/** Parse options and positionals against a command specification. */
export function parseWithSpec(tokens, spec) {
  const flags = {};
  const positionals = [];
  let i = 0;
  for (; i < tokens.length; i++) {
    const t = tokens[i];
    const m = FLAG_RE.exec(t);
    if (!m) {
      if (spec.levels) throw new ArgError("Put request text after the final --prompt option.");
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
      const v = inline ?? tokens[i + 1];
      if (inline === undefined && (v === undefined || v.startsWith("--"))) {
        flags[name] = true;
      } else {
        if (!isConversationId(v)) throw new ArgError("--resume expects " + CONVERSATION_ID_FORMS + ".");
        flags[name] = v;
        if (inline === undefined) i++;
      }
    }
  }
  const limit = spec.positionals ?? 0;
  if (positionals.length > limit) throw new ArgError(`Unexpected argument: ${positionals[limit]}`);
  if (spec.levels) {
    const given = LEVEL.filter((l) => flags[l]);
    if (given.length > 1) throw new ArgError(`Choose one access level, not ${given.map((l) => `--${l}`).join(" and ")}.`);
  }
  return { flags, positionals };
}

function runInput(tokens, spec, prompt) {
  const text = prompt?.trim() || "";
  if (prompt !== undefined && !text) throw new ArgError("--prompt needs request text.");
  return { flags: parseWithSpec(tokens, spec).flags, text };
}

/** Options followed by a literal request. Its whitespace and quotes are never tokenized. */
export function splitInput(text, spec) {
  const src = String(text ?? "");
  const tokens = [];
  let end = 0;
  const reader = readTokens(src);
  for (;;) {
    let next;
    try { next = reader.next(); } catch (e) {
      // Unquoted request text may include apostrophes. Report where it belongs, while
      // retaining the quote error for malformed option values.
      const last = FLAG_RE.exec(tokens.at(-1) || "");
      if (last?.[1] === "resume" && last[2] === undefined) {
        throw new ArgError("--resume expects " + CONVERSATION_ID_FORMS + ".");
      }
      const tail = src.slice(end).trimStart();
      if (tail.startsWith("--") || (last && last[2] === undefined && kindOf(spec, last[1]) === "value")) throw e;
      throw new ArgError("Put request text after the final --prompt option.");
    }
    if (next.done) return runInput(tokens, spec);
    const { token, end: offset } = next.value;
    end = offset;
    if (token === "--prompt") return runInput(tokens, spec, src.slice(end));
    if (token.startsWith("--prompt=")) throw new ArgError("Use --prompt followed by text, without =.");
    tokens.push(token);
  }
}

export function splitRunArgv(tokens, spec) {
  const i = tokens.findIndex((t) => t === "--prompt" || t.startsWith("--prompt="));
  if (i < 0) return runInput(tokens, spec);
  if (tokens[i] !== "--prompt") throw new ArgError("Use --prompt followed by text, without =.");
  return runInput(tokens.slice(0, i), spec, tokens.slice(i + 1).join(" "));
}

/** Read the companion's own argv: subcommand plus raw tokens (parsed later per spec). */
export function parseArgv(argv) {
  const [sub, ...rest] = argv;
  // --cwd, --input and the worker's --job are transport options.
  const transport = {};
  const tokens = [];
  for (let i = 0; i < rest.length; i++) {
    const m = FLAG_RE.exec(rest[i]);
    if (SPECS[sub]?.levels && (rest[i] === "--prompt" || rest[i].startsWith("--prompt="))) {
      tokens.push(...rest.slice(i));
      break;
    }
    if (m && ["cwd", "input", "job"].includes(m[1])) {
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
