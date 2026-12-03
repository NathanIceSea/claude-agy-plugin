#!/usr/bin/env node
// SessionStart hook: tells later /agy:* runs where the Claude Code session's transcript is
// (for /agy:transfer) and which session they belong to, by exporting two variables through
// CLAUDE_ENV_FILE. The session id is a fallback for Claude Code versions that do not set
// CLAUDE_CODE_SESSION_ID themselves. It prints nothing (SessionStart output would be added
// to Claude's context) and never fails the session.
import { appendFileSync, readFileSync } from "node:fs";

try {
  const input = JSON.parse(readFileSync(0, "utf8") || "{}");
  const envFile = process.env.CLAUDE_ENV_FILE;
  const q = (v) => `'${String(v).replace(/'/g, `'"'"'`)}'`;
  const lines = [];
  if (input.session_id) lines.push(`export AGY_CC_CLAUDE_SESSION=${q(input.session_id)}`);
  if (input.transcript_path) lines.push(`export AGY_CC_TRANSCRIPT=${q(input.transcript_path)}`);
  if (envFile && lines.length) appendFileSync(envFile, lines.join("\n") + "\n", "utf8");
} catch {
  // A missing or malformed payload only means runs are not attributed to a session.
}
process.exitCode = 0;
