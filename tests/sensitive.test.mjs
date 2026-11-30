import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  effectivePatterns, invalidRulePathReason, isValidRulePath, makeMatcher, makePathMatcher, patternsText, scanSensitive, sensitiveRules,
} from "../plugins/agy/scripts/lib/sensitive.mjs";
import { makeRepo, tempDir, writeFiles } from "./helpers.mjs";

test("default matcher: secrets yes, examples and public keys no", () => {
  const m = makeMatcher(effectivePatterns());
  for (const n of [".env", ".env.local", ".env.production", "server.pem", "tls.key", "cert.p12", "a.pfx", "id_rsa", "id_ed25519", "id_ecdsa"]) assert.ok(m(n), n);
  for (const n of [".env.example", ".env.sample", ".env.template", "id_rsa.pub", ".npmrc", ".netrc", "env.js", "keys.json"]) assert.ok(!m(n), n);
});

test("makePathMatcher matches secret filenames and files inside secret directories", () => {
  const m = makePathMatcher();
  assert.ok(m(".env"));
  assert.ok(m("config/tls.key"));
  assert.ok(m("secrets/token.txt"));
  assert.ok(m("sub/.credentials/api.json"));
  assert.ok(!m("src/app.js"));
  assert.ok(!m("config/.env.example"));
});

test("config can add, remove and exclude patterns", () => {
  const m = makeMatcher(effectivePatterns({ add: ["*.secret"], remove: ["*.key"], exclude: [".env.ci"] }));
  assert.ok(m("db.secret"));
  assert.ok(!m("tls.key"));
  assert.ok(!m(".env.ci"));
  assert.ok(m(".env"));
  const pt = patternsText({ add: ["*.secret"] });
  assert.match(pt, /\*\.secret/);
  assert.match(pt, /\.secrets\//);
  assert.match(pt, /\.credentials\//);
});

test("scan in a git repo finds tracked, untracked, ignored secrets, unignored secret dirs, and secrets inside ignored dirs", () => {
  const repo = makeRepo({
    ".gitignore": ".env\nlocal/\n",
    "src/app.js": "x",
    "config/.env.example": "A=",
    "config/tls.key": "k",
    "secrets/token.txt": "committed-secret",
  });
  writeFiles(repo, {
    ".env": "S=1",
    "sub/.env.local": "S=2",
    "credentials/api.json": "untracked-in-secret-dir",
    "local/notes.txt": "n",
    "local/.env": "S=3",
    "id_rsa": "k",
    "id_rsa.pub": "p",
  });
  const s = scanSensitive(repo);
  const rel = s.files.map((f) => f.slice(repo.length + 1).replace(/\\/g, "/")).sort();
  assert.deepEqual(rel, [".env", "config/tls.key", "id_rsa", "local/.env", "sub/.env.local"]);
  const dirsRel = s.dirs.map((d) => d.slice(repo.length + 1).replace(/\\/g, "/")).sort();
  assert.deepEqual(dirsRel, ["credentials", "secrets"], "both tracked and untracked secret directories produce dir rules");
});

test("scan outside git walks the tree, skips heavy directories, and flags depth truncation", () => {
  const dir = tempDir();
  writeFiles(dir, {
    ".env": "1",
    "a/b/key.pem": "2",
    "node_modules/pkg/.env": "3",
    "ok.txt": "4",
    "d1/d2/d3/d4/d5/d6/d7/d8/.env": "deep-secret",
  });
  const s = scanSensitive(dir);
  const rel = s.files.map((f) => f.slice(dir.length + 1).replace(/\\/g, "/")).sort();
  assert.deepEqual(rel, [".env", "a/b/key.pem"]);
  assert.equal(s.truncated, true, "depth cap sets truncated");
  assert.equal(s.depthTruncated, true);
});

test("rules are absolute paths without globs or CR/LF/NUL characters", () => {
  const base = tempDir();
  assert.ok(isValidRulePath(join(base, ".env")));
  assert.ok(!isValidRulePath(".env"));
  assert.ok(!isValidRulePath(join(base, "**", ".env")));
  assert.ok(!isValidRulePath(join(base, "one\ntwo.env")));
  assert.ok(!isValidRulePath(join(base, "one\rtwo.env")));
  assert.ok(!isValidRulePath(join(base, "one\0two.env")));
  const globPath = join(base, "a[1].pem");
  const nlPath = join(base, "one\ntwo.env");
  const crPath = join(base, "trail\r.env");
  const { rules, skipped } = sensitiveRules({ files: [join(base, ".env"), globPath, nlPath], dirs: [join(base, "secrets")] });
  assert.deepEqual(rules, [`read_file(${join(base, "secrets")})`, `read_file(${join(base, ".env")})`]);
  assert.deepEqual(skipped, [globPath, nlPath]);
  assert.equal(invalidRulePathReason([globPath]), "glob characters");
  assert.equal(invalidRulePathReason([nlPath, crPath]), "CR/LF/NUL characters");
  assert.equal(invalidRulePathReason([globPath, nlPath]), "glob characters or CR/LF/NUL characters");
  assert.equal(invalidRulePathReason([".env"]), "unsupported or non-absolute paths");
});

test("scanSensitive stops immediately when deadline has already expired (git and non-git)", () => {
  const repo = makeRepo({ "a.js": "1\n", ".env": "SECRET=1\n" });
  assert.throws(() => scanSensitive(repo, {}, { deadline: Date.now() - 1000 }), /Timed out/);
  const nonGit = tempDir();
  writeFiles(nonGit, { "a.js": "1\n", ".env": "SECRET=1\n" });
  assert.throws(() => scanSensitive(nonGit, {}, { deadline: Date.now() - 1000 }), /Timed out/);
});
