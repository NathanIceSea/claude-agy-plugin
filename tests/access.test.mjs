import { test } from "node:test";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import {
  LOCAL_GIT_COMMANDS, REMOTE_COMMANDS, buildPolicy, buildSettings, commandDenyRules, protectsSensitive, resolveLevel, secretLine,
} from "../plugins/agy/scripts/lib/access.mjs";

const ROOT = resolve("/work/repo");
const SECRET = `read_file(${join(ROOT, ".env")})`;
const GIT_DIR = `write_file(${join(ROOT, ".git")})`;

test("resolveLevel: explicit flags win, falling back to default", () => {
  assert.equal(resolveLevel({}, "read"), "read");
  assert.equal(resolveLevel({ write: true }, "read"), "write");
  assert.equal(resolveLevel({ read: true }, "write"), "read");
  assert.equal(resolveLevel({ auto: true }, "read"), "auto");
});

test("protectsSensitive: on by default for read, opt-in for write and auto", () => {
  assert.equal(protectsSensitive("read", {}), true);
  assert.equal(protectsSensitive("read", { "allow-sensitive": true }), false);
  assert.equal(protectsSensitive("write", {}), false);
  assert.equal(protectsSensitive("auto", { "protect-sensitive": true }), true);
});

test("read level: read-only sandbox, no writes, no MCP, secrets denied", () => {
  const s = buildSettings({ level: "read", sandbox: true, sensitiveRules: [SECRET] });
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
    const s = buildSettings({ level, sandbox: false });
    assert.equal(s.toolPermission, "request-review");
    assert.ok(s.permissions.deny.includes("command(*)"), level);
  }
});

test("write level: workspace edits, local+remote git commands and git dirs denied, MCP off", () => {
  const s = buildSettings({ level: "write", sandbox: true, gitDirRules: [GIT_DIR] });
  assert.equal(s.agentMode, "accept-edits");
  assert.equal(s.toolPermission, "proceed-in-sandbox");
  assert.ok(s.permissions.deny.includes("mcp(*)"));
  assert.ok(s.permissions.deny.includes(GIT_DIR));
  for (const c of [...LOCAL_GIT_COMMANDS, ...REMOTE_COMMANDS]) {
    assert.ok(s.permissions.deny.includes(`command(${c})`), c);
  }
  assert.ok(!s.permissions.deny.includes("write_file(*)"));
});

test("auto level: allows local git and MCP, still blocks remote/publish commands, needs sandbox", () => {
  const s = buildSettings({ level: "auto", sandbox: true, gitDirRules: [GIT_DIR] });
  assert.equal(s.agentMode, "auto");
  assert.equal(s.toolPermission, "request-review");
  assert.ok(s.permissions.allow.includes("mcp(*)"));
  assert.equal(s.allowNonWorkspaceAccess, undefined);
  assert.equal(s.enableTerminalSandbox, true, "auto turns the sandbox on explicitly instead of inheriting the user's setting");
  assert.deepEqual(s.permissions.deny, commandDenyRules(REMOTE_COMMANDS));
  for (const c of REMOTE_COMMANDS) assert.ok(s.permissions.deny.includes(`command(${c})`), c);
  assert.ok(!s.permissions.deny.includes("command(git commit)"), "local git is allowed at auto");
  assert.ok(!s.permissions.deny.includes(GIT_DIR), ".git write protection is lifted at auto");
  assert.throws(() => buildSettings({ level: "auto", sandbox: false }), /sandbox/);
});

test("commandDenyRules emits literal prefixes plus one compact start-of-line RE2 regex with zero false positives", () => {
  const compileRegexRules = (rules) =>
    rules.filter((r) => r.startsWith("command(regex:")).map((r) => {
      assert.ok(r.endsWith(")"), r);
      const body = r.slice("command(regex:".length, -1);
      assert.ok(!body.includes(" "), `regex rule must not contain literal spaces: ${r}`);
      assert.ok(!/\(\?[=!<]/.test(body), `regex must stay within Go RE2 subset: ${r}`);
      let depth = 0;
      for (let i = 0; i < body.length; i++) {
        if (body[i] === "\\") { i++; continue; }
        if (body[i] === "(") depth++;
        else if (body[i] === ")") depth--;
        assert.ok(depth >= 0, `unbalanced parens in ${r}`);
      }
      assert.equal(depth, 0, `unbalanced parens in ${r}`);
      const flags = body.startsWith("(?i)") ? "i" : "";
      const src = flags ? body.slice(4) : body;
      return new RegExp(`^(?:${src})$`, flags);
    });

  const autoRules = commandDenyRules(REMOTE_COMMANDS);
  const writeRules = commandDenyRules([...LOCAL_GIT_COMMANDS, ...REMOTE_COMMANDS]);
  const autoRes = compileRegexRules(autoRules);
  const writeRes = compileRegexRules(writeRules);
  assert.equal(autoRes.length, 1, "auto level emits exactly 1 merged regex rule");
  assert.equal(writeRes.length, 1, "write level emits exactly 1 merged regex rule");
  const hits = (res, cmd) => res.some((re) => re.test(cmd));

  for (const cmd of [
    "git push",
    "  git push origin HEAD",
    "git push origin HEAD",
    "git push; git status",
    "git push;git status",
    "git push&&git status",
    "git push|cat",
    "git push origin HEAD\ngit status",
    "GIT.EXE push --force origin main",
    "gh",
    "gh;echo hi",
    "gh pr create",
    "gh.exe release create v1",
    "npm publish",
    "npm publish;echo done",
    "npm.cmd publish --access public",
    "pnpm publish",
    "yarn publish",
    "cargo publish --allow-dirty",
    "twine upload dist/*",
    "docker push my/img:latest",
  ]) {
    assert.ok(hits(autoRes, cmd), `auto regex should block: ${cmd}`);
    assert.ok(hits(writeRes, cmd), `write regex should block: ${cmd}`);
  }

  for (const cmd of [
    "git status",
    "git diff --cached",
    "git log -n 5",
    "git commit -am fix",
    "git commit -m \"fix git push issue\"",
    "git commit -m \"document; git push usage\"",
    "git commit -m 'document; git push usage'",
    "git commit -m \"say \\\"a; git push\\\"\"",
    'git commit -m "say `"document; git push usage`""',
    'git commit -m "say ""document; git push usage"""',
    "git commit -m 'it''s ok; git push'",
    "git commit -m \"fix `git push` usage\"",
    "git commit -m \"it's ok; git push\"",
    "git commit -m \"line1\nline2; git push\"",
    "git commit -m \"fix\" && echo \"done; git push\"",
    "Write-Output ok # note; git push origin HEAD",
    "Write-Output ok`; git push origin HEAD",
    "echo ok # note; git push",
    "echo ok\\; git push",
    "# git push origin HEAD",
    "\"git push origin\"",
    "git -c \"user.name=Will Push Today\" status",
    "git -c '; git push' status",
    "git -c user.name=\"Will Push Today\" status",
    "git -c 'user.name=Will Push Today' status",
    "git add calc.js",
    "git -C push status",
    "git -C add status",
    "git pusher",
    "npm test",
    "npm run publish",
    "echo git push",
    "echo \"a; git push\"",
    "echo /foo/git push",
    "rg \"git push\" src/",
    "rg \"a; git push\" src/",
    "ghost --version",
    "echo gh",
  ]) {
    assert.ok(!hits(autoRes, cmd), `auto regex must NOT block: ${cmd}`);
  }

  for (const cmd of [
    "git commit -am fix",
    "git add .",
    "git checkout main",
    "git branch feature",
    "git tag v1.0.0",
    "git reset --hard HEAD",
  ]) {
    assert.ok(hits(writeRes, cmd), `write regex should block local git: ${cmd}`);
  }
  for (const cmd of [
    "git status",
    "git diff",
    "git log -n 5",
    "git -C add status",
    "git -C commit diff",
    "git -c \"user.name=Will Commit Today\" status",
    "git -c '; git commit' status",
    "Write-Output ok # note; git commit -m x",
  ]) {
    assert.ok(!hits(writeRes, cmd), `write regex must NOT block read-only git: ${cmd}`);
  }

  // Linearity check: long benign chains and options must stay instant.
  const longBenign = Array.from({ length: 200 }, (_, i) => `echo item${i}`).join("; ");
  const longQuotedOpts = `git ${Array.from({ length: 60 }, (_, i) => `-c "k${i}=v ${i}"`).join(" ")} status`;
  const t0 = Date.now();
  assert.equal(hits(writeRes, longBenign), false);
  assert.equal(hits(writeRes, longQuotedOpts), false);
  assert.ok(Date.now() - t0 < 200, "regex stays linear on long inputs");
});

test("every path rule is absolute and glob-free", () => {
  for (const level of ["read", "write", "auto"]) {
    const s = buildSettings({ level, sandbox: true, sensitiveRules: [SECRET], gitDirRules: [GIT_DIR] });
    for (const rule of [...s.permissions.allow, ...s.permissions.deny]) {
      const m = /^(read_file|write_file)\((.*)\)$/.exec(rule);
      if (!m || m[2] === "*") continue;
      assert.ok(resolve(m[2]) === m[2] && !/[*?[\]{}]/.test(m[2]), rule);
    }
  }
});

test("policy text: header first, level facts, concise secret patterns line, denial guidance", () => {
  const p = buildPolicy({ level: "read", root: ROOT, sandbox: true, sensitivePatterns: ".env, .env.*, *.pem, secrets/" });
  const lines = p.split("\n");
  assert.match(lines[0], /^SESSION POLICY: set by the caller through agy settings for this turn\./);
  assert.match(p, /READ-ONLY/);
  assert.match(p, /mounted read-only/);
  assert.ok(p.includes(secretLine(".env, .env.*, *.pem, secrets/")));
  assert.match(p, /access-denied errors on them \(also in git output\) are expected/);
  assert.match(p, /do not retry it or work around it/);
  assert.match(p, /describe the exact changes/);
});

test("policy text varies with level, sandbox and replacement", () => {
  assert.match(buildPolicy({ level: "read", root: ROOT, sandbox: false }), /Terminal commands are disabled/);
  const w = buildPolicy({ level: "write", root: ROOT, sandbox: true });
  assert.match(w, /WRITE/);
  assert.match(w, /leave your changes uncommitted/);
  assert.doesNotMatch(w, /are off-limits/);
  const unprotected = buildPolicy({ level: "write", root: ROOT, sandbox: true, gitProtected: false });
  assert.match(unprotected, /^- Do not write inside the git directory\. No file rule enforces this/m);
  assert.doesNotMatch(unprotected, /Blocked:[^\n]*git directory/, "the Blocked line does not list a block that is not enforced");
  assert.match(w, /Blocked:[^\n]*; writing inside the git directory\./);
  const a = buildPolicy({ level: "auto", root: ROOT, sandbox: true });
  assert.match(a, /AUTO/);
  assert.match(a, /MCP tools are available, and local git operations are subject only to agy's own sandbox and safety checks/);
  assert.match(a, /Pushing and publishing are left to the caller/);
  assert.match(buildPolicy({ level: "read", root: ROOT, sandbox: true, replaces: true }), /replaces any session policy/);
});

test("policy stays short", () => {
  const p = buildPolicy({ level: "write", root: ROOT, sandbox: true, sensitivePatterns: ".env, .env.*, *.pem, *.key, secrets/" });
  assert.ok(p.length < 1600, `policy is ${p.length} chars`);
});
