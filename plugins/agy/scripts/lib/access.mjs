// Access levels. One description of each level produces both the `--settings` object
// handed to agy and the session-policy text placed at the top of the prompt, so the
// two cannot drift apart.
import { join } from "node:path";

export const LEVELS = ["read", "write", "auto"];

/** Commands that rewrite history, touch remotes or publish — left to the caller. */
export const DANGEROUS_COMMANDS = [
  ...["commit", "push", "pull", "fetch", "reset", "checkout", "switch", "rebase", "merge",
    "cherry-pick", "revert", "stash", "tag", "clean", "branch"].map((s) => `git ${s}`),
  "npm publish", "pnpm publish", "yarn publish", "cargo publish", "twine upload", "docker push", "gh",
];

const DANGEROUS_SUMMARY =
  "git commit/push/pull/fetch/reset/checkout/switch/rebase/merge/cherry-pick/revert/stash/tag/clean/branch, " +
  "package publishing (npm/pnpm/yarn/cargo publish, twine upload, docker push) and the gh CLI";

/** Which level a flag set asks for, falling back to the command's default. */
export function resolveLevel(flags, fallback) {
  if (flags.auto) return "auto";
  if (flags.write) return "write";
  if (flags.read) return "read";
  return fallback;
}

/** Whether secret files are denied for this run. */
export function protectsSensitive(level, flags) {
  if (level === "read") return !flags["allow-sensitive"];
  return Boolean(flags["protect-sensitive"]);
}

/**
 * Build the per-run settings object.
 * @param {object} o
 * @param {"read"|"write"|"auto"} o.level
 * @param {string} o.root           workspace root (absolute)
 * @param {boolean} o.sandbox       whether agy's terminal sandbox is available
 * @param {string[]} o.sensitiveRules  read_file(<abs>) rules (already validated), or []
 */
export function buildSettings({ level, root, sandbox, sensitiveRules = [] }) {
  const gitDir = `write_file(${join(root, ".git")})`;
  const dangerous = DANGEROUS_COMMANDS.map((c) => `command(${c})`);
  const noCommands = sandbox ? [] : ["command(*)"];
  if (level === "read") {
    return {
      agentMode: "",
      toolPermission: sandbox ? "proceed-in-sandbox" : "request-review",
      enableTerminalSandbox: true,
      allowNonWorkspaceAccess: false,
      permissions: {
        allow: ["read_url(*)", "execute_url(*)"],
        deny: ["write_file(*)", "mcp(*)", ...noCommands, ...sensitiveRules],
      },
    };
  }
  if (level === "write") {
    return {
      agentMode: "accept-edits",
      toolPermission: sandbox ? "proceed-in-sandbox" : "request-review",
      enableTerminalSandbox: true,
      allowNonWorkspaceAccess: false,
      permissions: {
        allow: ["read_url(*)", "execute_url(*)"],
        deny: ["mcp(*)", gitDir, ...dangerous, ...noCommands, ...sensitiveRules],
      },
    };
  }
  if (level === "auto") {
    if (!sandbox) throw new Error("The auto level needs agy's terminal sandbox, which is not available on this machine. Use --write instead, or run /agy:setup --probe to re-check.");
    return {
      agentMode: "auto",
      toolPermission: "request-review",
      permissions: {
        allow: ["read_url(*)", "execute_url(*)", "mcp(*)"],
        deny: [gitDir, ...dangerous, ...sensitiveRules],
      },
    };
  }
  throw new Error(`Unknown access level: ${level}`);
}

const HEADER = "SESSION POLICY — set by the caller through agy settings for this run. These are tool restrictions, not interruptions by the user.";
const ON_DENIED = "If a tool call is denied, do not retry it or work around it; continue with the tools you are allowed to use and finish your answer.";

function secretLine(sensitive, sandbox) {
  if (!sensitive) return null;
  const where = sandbox ? "for your file tools and inside the command sandbox" : "for your file tools";
  return `Reading these secret files is disabled at the file-system level ${where}: ${sensitive}. ` +
    "Do not try to read them. Commands that touch them — for example test runners or tools that scan the whole directory — " +
    "may fail with EPERM / access denied because of this restriction.";
}

/**
 * Session-policy text for the top of the prompt.
 * @param {object} o
 * @param {string|null} o.sensitive  short description of denied secret files, or null
 * @param {boolean} o.replaces       true when continuing a conversation under a changed level
 */
export function buildPolicy({ level, root, sandbox, sensitive = null, replaces = false }) {
  const lines = [HEADER];
  if (replaces) lines.push("- This policy replaces any session policy given earlier in this conversation.");
  if (level === "read") {
    lines.push("- Access level: READ-ONLY. Creating, editing and deleting files is disabled; MCP tools are disabled.");
    if (sandbox) {
      lines.push("- Available: reading files, web search, reading web pages, the browser, and terminal commands. " +
        "Commands run in a sandbox where the workspace is mounted read-only, so any command that writes " +
        "(including output redirection) fails with access denied.");
    } else {
      lines.push("- Available: reading files, web search, reading web pages and the browser. " +
        "Terminal commands are disabled for this run (no sandbox on this machine); do not run any.");
    }
  } else if (level === "write") {
    lines.push(`- Access level: WRITE. You may create and edit files inside the workspace (${root}); writes outside it are blocked. MCP tools are disabled.`);
    if (sandbox) {
      lines.push("- Commands run in a sandbox: they may write inside the workspace, network access is limited, " +
        "and commands that need to run outside the sandbox are blocked.");
    } else {
      lines.push("- Terminal commands are disabled for this run (no sandbox on this machine); do not run any. Verification is left to the caller.");
    }
    lines.push(`- Blocked commands: ${DANGEROUS_SUMMARY}. Writing inside .git is blocked. Version control is handled by the caller — leave your changes uncommitted.`);
  } else {
    lines.push("- Access level: AUTO. Edits and commands are approved by agy's automatic safety checks; MCP tools are available.");
    lines.push(`- Blocked commands: ${DANGEROUS_SUMMARY}. Writing inside .git is blocked. Version control is handled by the caller — leave your changes uncommitted.`);
  }
  const secret = secretLine(sensitive, sandbox);
  if (secret) lines.push(`- ${secret}`);
  lines.push(`- ${ON_DENIED}`);
  if (level === "read") lines.push("- When the task calls for changes, describe the exact changes in your answer instead of making them.");
  else lines.push("- Finish with: the files you changed, how you verified them, and anything left undone.");
  return lines.join("\n");
}
