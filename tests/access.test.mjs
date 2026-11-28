import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { DANGEROUS_COMMANDS, buildPolicy, buildSettings, protectsSensitive, resolveLevel } from "../plugins/agy/scripts/lib/access.mjs";

const ROOT = resolve("/work/repo");
const SECRET = `read_file(${join(ROOT, ".env")})`;

test("resolveLevel: explicit flags win, highest first", () => {
  assert.equal(resolveLevel({}, "read"), "read");
  assert.equal(resolveLevel({ write: true }, "read"), "write");
  assert.equal(resolveLevel({ read: true }, "write"), "read");
  assert.equal(resolveLevel({ auto: true, write: true }, "read"), "auto");
});

test("protectsSensitive: on by default for read, opt-in for write and auto", () => {
  assert.equal(protectsSensitive("read", {}), true);
  assert.equal(protectsSensitive("read", { "allow-sensitive": true }), false);
  assert.equal(protectsSensitive("write", {}), false);
  assert.equal(protectsSensitive("auto", { "protect-sensitive": true }), true);
});

test("read level: read-only sandbox, no writes, no MCP, secrets denied", () => {
  const s = buildSettings({ level: "read", root: ROOT, sandbox: true, sensitiveRules: [SECRET] });
  assert.equal(s.agentMode, "");
  assert.equal(s.toolPermission, "proceed-in-sandbox");
  assert.equal(s.enableTerminalSandbox, true);
  assert.equal(s.allowNonWorkspaceAccess, false);
  assert.deepEqual(s.permissions.allow, ["read_url(*)", "execute_url(*)"]);
  assert.ok(s.permissions.deny.includes("write_file(*)"));
  assert.ok(s.permissions.deny.includes("mcp(*)"));
  assert.ok(s.permissions.deny.includes(SECRET));
  assert.ok(!s.permissions.deny.includes("command(*)"), "commands run in the read-only sandbox");
});

test("without a sandbox, read and write deny all commands explicitly", () => {
  for (const level of ["read", "write"]) {
    const s = buildSettings({ level, root: ROOT, sandbox: false });
    assert.equal(s.toolPermission, "request-review");
    assert.ok(s.permissions.deny.includes("command(*)"), level);
  }
});

test("write level: workspace edits, dangerous commands and .git denied, MCP off", () => {
  const s = buildSettings({ level: "write", root: ROOT, sandbox: true });
  assert.equal(s.agentMode, "accept-edits");
  assert.equal(s.toolPermission, "proceed-in-sandbox");
  assert.ok(s.permissions.deny.includes("mcp(*)"));
  assert.ok(s.permissions.deny.includes(`write_file(${join(ROOT, ".git")})`));
  for (const c of ["git commit", "git push", "npm publish", "gh"]) assert.ok(s.permissions.deny.includes(`command(${c})`), c);
  assert.ok(!s.permissions.deny.includes("write_file(*)"));
});

test("auto level: minimal settings, MCP allowed, needs the sandbox", () => {
  const s = buildSettings({ level: "auto", root: ROOT, sandbox: true });
  assert.equal(s.agentMode, "auto");
  assert.equal(s.toolPermission, "request-review");
  assert.ok(s.permissions.allow.includes("mcp(*)"));
  assert.equal(s.allowNonWorkspaceAccess, undefined);
  assert.equal(s.enableTerminalSandbox, undefined);
  assert.equal(s.permissions.deny.length, DANGEROUS_COMMANDS.length + 1);
  assert.throws(() => buildSettings({ level: "auto", root: ROOT, sandbox: false }), /sandbox/);
});

test("every path rule is absolute and glob-free", () => {
  for (const level of ["read", "write", "auto"]) {
    const s = buildSettings({ level, root: ROOT, sandbox: true, sensitiveRules: [SECRET] });
    for (const rule of [...s.permissions.allow, ...s.permissions.deny]) {
      const m = /^(read_file|write_file)\((.*)\)$/.exec(rule);
      if (!m || m[2] === "*") continue;
      assert.ok(resolve(m[2]) === m[2] && !/[*?[\]{}]/.test(m[2]), rule);
    }
  }
});

test("policy text: header first, level facts, secrets, denial guidance", () => {
  const p = buildPolicy({ level: "read", root: ROOT, sandbox: true, sensitive: ".env, config/.env.local" });
  const lines = p.split("\n");
  assert.match(lines[0], /^SESSION POLICY/);
  assert.match(p, /READ-ONLY/);
  assert.match(p, /mounted read-only/);
  assert.match(p, /\.env, config\/\.env\.local/);
  assert.match(p, /EPERM/);
  assert.match(p, /do not retry it or work around it/);
  assert.match(p, /describe the exact changes/);
});

test("policy text varies with level, sandbox and replacement", () => {
  assert.match(buildPolicy({ level: "read", root: ROOT, sandbox: false }), /Terminal commands are disabled/);
  const w = buildPolicy({ level: "write", root: ROOT, sandbox: true });
  assert.match(w, /WRITE/);
  assert.match(w, /leave your changes uncommitted/);
  assert.doesNotMatch(w, /secret files/);
  assert.match(buildPolicy({ level: "auto", root: ROOT, sandbox: true }), /AUTO/);
  assert.match(buildPolicy({ level: "read", root: ROOT, sandbox: true, replaces: true }), /replaces any session policy/);
});

test("policy stays short", () => {
  const p = buildPolicy({ level: "write", root: ROOT, sandbox: true, sensitive: "a, b, c, d and 120 more" });
  assert.ok(p.length < 1600, `policy is ${p.length} chars`);
});
