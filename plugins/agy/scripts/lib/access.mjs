// Access levels. One description of each level produces both the `--settings` object
// handed to agy and the session-policy text placed at the top of the prompt, so the
// two cannot drift apart.

import { isAbsolute } from "node:path";
import { patternsText } from "./sensitive.mjs";

export const LEVELS = ["read", "write", "auto"];

/** Commands that reach a remote or publish: blocked at the write and auto levels. */
export const REMOTE_COMMANDS = [
  "git push", "gh", "npm publish", "pnpm publish", "yarn publish", "cargo publish", "twine upload", "docker push",
];
/** Local commands that rewrite history or the working tree's git state: blocked at the write level only. */
export const LOCAL_GIT_COMMANDS = ["add", "commit", "pull", "fetch", "reset", "checkout", "switch", "rebase", "merge",
  "cherry-pick", "revert", "stash", "tag", "clean", "branch"].map((s) => `git ${s}`);

const REMOTE_SUMMARY = "git push, the gh CLI and package publishing (npm/pnpm/yarn/cargo publish, twine upload, docker push)";
const LOCAL_SUMMARY = "git add/commit/pull/fetch/reset/checkout/switch/rebase/merge/cherry-pick/revert/stash/tag/clean/branch";

// One compact start-of-line RE2 regex guardrail for agy's `command(regex:...)` rules
// (linear time, no literal spaces so POSIX tokenized mode never mis-splits it).
// Complements literal `command(<cmd>)` rules (which POSIX agy evaluates via its shell
// parser across chains/quotes) by covering start-of-line direct invocations with args,
// tight separators, or Windows `.exe`/`.cmd`/`.bat` suffixes where Windows PowerShell
// or POSIX raw-line fallback degrades literal rules to exact full-line matches.
// Intentionally does NOT split chained commands or parse quotes, comments, escapes,
// pre-command options, or nested shells, which guarantees zero false positives.
const BIN_EXT = "(?:\\.(?:exe|cmd|bat))?";
const CMD_TAIL = "(?:[\\s;&|\\r\\n][\\s\\S]*|$)";

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Turn command prefixes (e.g. ["git push", "gh", "npm publish"]) into agy deny rules:
 *   - literal `command(<cmd>)` for POSIX tokenized prefix matching (and exact matches);
 *   - one merged RE2 `command(regex:...)` for start-of-line direct invocations with
 *     arguments, tight separators, or Windows `.exe`/`.cmd`/`.bat` executable suffixes.
 */
export function commandDenyRules(commands) {
  const rules = commands.map((c) => `command(${c})`);
  const gitSubs = [];
  const branches = [];
  for (const c of commands) {
    const parts = c.trim().split(/\s+/);
    if (!parts[0]) continue;
    if (parts[0] === "git" && parts.length === 2) {
      gitSubs.push(escapeRe(parts[1]));
    } else if (parts.length === 1) {
      branches.push(`${escapeRe(parts[0])}${BIN_EXT}`);
    } else {
      branches.push(`${escapeRe(parts[0])}${BIN_EXT}\\s+${parts.slice(1).map(escapeRe).join("\\s+")}`);
    }
  }
  if (gitSubs.length) {
    const sub = gitSubs.length === 1 ? gitSubs[0] : `(?:${gitSubs.join("|")})`;
    branches.push(`git${BIN_EXT}\\s+${sub}`);
  }
  if (branches.length) {
    const body = branches.length === 1 ? branches[0] : `(?:${branches.join("|")})`;
    rules.push(`command(regex:(?i)^\\s*${body}${CMD_TAIL})`);
  }
  return rules;
}

/** Which level a flag set asks for, falling back to the command's default. */
export function resolveLevel(flags, fallback) {
  if (flags.auto) return "auto";
  if (flags.write) return "write";
  if (flags.read) return "read";
  return fallback;
}

/** A rule target agy will accept: absolute, and free of glob or CR/LF/NUL characters. */
export function isValidRulePath(p) {
  return typeof p === "string" && isAbsolute(p) && !/[*?[\]{}\r\n\0]/.test(p);
}

/** Describe why one or more paths failed isValidRulePath(). */
export function invalidRulePathReason(paths) {
  let hasGlob = false;
  let hasCrLfNul = false;
  for (const p of paths) {
    const s = String(p ?? "");
    if (/[*?[\]{}]/.test(s)) hasGlob = true;
    if (/[\r\n\0]/.test(s)) hasCrLfNul = true;
  }
  const parts = [];
  if (hasGlob) parts.push("glob characters");
  if (hasCrLfNul) parts.push("CR/LF/NUL characters");
  return parts.length ? parts.join(" or ") : "unsupported or non-absolute paths";
}

/**
 * Build the per-run settings object.
 * @param {object} o
 * @param {"read"|"write"|"auto"} o.level
 * @param {boolean} o.sandbox          whether agy's terminal sandbox is available
 * @param {string[]} o.gitDirRules     validated write_file(<abs git dir>) rules (write level)
 */
export function buildSettings({ level, sandbox, gitDirRules = [] }) {
  const noCommands = sandbox ? [] : ["command(*)"];
  if (level === "read") {
    return {
      agentMode: "",
      toolPermission: sandbox ? "proceed-in-sandbox" : "request-review",
      enableTerminalSandbox: true,
      allowNonWorkspaceAccess: false,
      permissions: {
        allow: ["read_url(*)", "execute_url(*)"],
        deny: ["write_file(*)", "mcp(*)", ...noCommands],
      },
    };
  }
  if (level === "write") {
    const blockedCmds = commandDenyRules([...LOCAL_GIT_COMMANDS, ...REMOTE_COMMANDS]);
    return {
      agentMode: "accept-edits",
      toolPermission: sandbox ? "proceed-in-sandbox" : "request-review",
      enableTerminalSandbox: true,
      allowNonWorkspaceAccess: false,
      permissions: {
        allow: ["read_url(*)", "execute_url(*)"],
        deny: ["mcp(*)", ...gitDirRules, ...blockedCmds, ...noCommands],
      },
    };
  }
  if (level === "auto") {
    if (!sandbox) throw new Error("The auto level needs agy's terminal sandbox, which is not available on this machine. Use --write instead, or run /agy:setup --probe to re-check.");
    const remote = commandDenyRules(REMOTE_COMMANDS);
    return {
      agentMode: "auto",
      toolPermission: "request-review",
      enableTerminalSandbox: true,
      permissions: {
        allow: ["read_url(*)", "execute_url(*)", "mcp(*)"],
        deny: remote,
      },
    };
  }
  throw new Error(`Unknown access level: ${level}`);
}

// "For this turn": the policy stays in the conversation's history, and a later turn (a
// plugin follow-up, or the user continuing in agy directly) runs under its own settings.
const HEADER = "SESSION POLICY: set by the caller through agy settings for this turn. These are tool restrictions and handling instructions, not interruptions by the user.";
const ON_DENIED = "If a tool call is denied, do not retry it or work around it; continue with the tools you are allowed to use and finish your answer.";

/**
 * Session-policy text for the top of the prompt.
 * @param {object} o
 * @param {boolean} o.replaces               true when continuing a conversation under a changed level
 * @param {boolean} o.gitProtected           false when write-level .git protection was explicitly bypassed
 */
export function buildPolicy({ level, root, sandbox, replaces = false, gitProtected = true }) {
  const lines = [HEADER];
  if (replaces) lines.push("- This policy replaces any session policy given earlier in this conversation.");
  if (level === "read") {
    lines.push("- Access level: READ-ONLY. Creating, editing and deleting files is disabled; MCP tools are disabled.");
    lines.push(sandbox
      ? "- Available: reading files, web search, reading web pages, the browser, and terminal commands. Commands run in a sandbox where the workspace is mounted read-only, so any command that writes (including output redirection) fails with access denied."
      : "- Available: reading files, web search, reading web pages and the browser. Terminal commands are disabled for this run (no sandbox on this machine); do not run any.");
  } else if (level === "write") {
    lines.push(`- Access level: WRITE. You may create and edit files inside the workspace (${root}); writes outside it are blocked. MCP tools are disabled.`);
    lines.push(sandbox
      ? "- Commands run in a sandbox: they may write inside the workspace, network access is limited, and commands that need to run outside the sandbox are blocked."
      : "- Terminal commands are disabled for this run (no sandbox on this machine); do not run any. Verification is left to the caller.");
    const gitPart = gitProtected ? "; writing inside the git directory" : "";
    lines.push(`- Blocked: ${LOCAL_SUMMARY}; ${REMOTE_SUMMARY}${gitPart}. Version control is handled by the caller, so leave your changes uncommitted.`);
    if (!gitProtected) lines.push("- Do not write inside the git directory. No file rule enforces this in this run; the user allowed running without one.");
  } else {
    lines.push("- Access level: AUTO. Edits and commands are approved by agy's automatic safety checks; MCP tools are available, and local git operations are subject only to agy's own sandbox and safety checks.");
    lines.push(`- Blocked: ${REMOTE_SUMMARY}. Pushing and publishing are left to the caller.`);
  }
  const secrets = patternsText();
  lines.push(level === "read"
    ? "- Do not open, print or quote secret files (" + secrets + "), including through git. If your answer depends on one, say so."
    : "- Treat secret files (" + secrets + ") as confidential. Open, print or quote them only if the task requires it. Programs such as tests and builds may read them as usual.");
  lines.push(`- ${ON_DENIED}`);
  if (level === "read") lines.push("- When the task calls for changes, describe the exact changes in your answer instead of making them.");
  else lines.push("- Finish with: the files you changed, how you verified them, and anything left undone.");
  return lines.join("\n");
}
