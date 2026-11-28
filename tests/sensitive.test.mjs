import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  describeSensitive, effectivePatterns, isValidRulePath, makeMatcher, scanSensitive, sensitiveRules,
} from "../plugins/agy/scripts/lib/sensitive.mjs";
import { makeRepo, tempDir, writeFiles } from "./helpers.mjs";

test("default matcher: secrets yes, examples and public keys no", () => {
  const m = makeMatcher(effectivePatterns());
  for (const n of [".env", ".env.local", ".env.production", "server.pem", "tls.key", "cert.p12", "a.pfx", "id_rsa", "id_ed25519", "id_ecdsa"]) assert.ok(m(n), n);
  for (const n of [".env.example", ".env.sample", ".env.template", "id_rsa.pub", ".npmrc", ".netrc", "env.js", "keys.json"]) assert.ok(!m(n), n);
});

test("config can add, remove and exclude patterns", () => {
  const m = makeMatcher(effectivePatterns({ add: ["*.secret"], remove: ["*.key"], exclude: [".env.ci"] }));
  assert.ok(m("db.secret"));
  assert.ok(!m("tls.key"));
  assert.ok(!m(".env.ci"));
  assert.ok(m(".env"));
});

test("scan in a git repo finds tracked, untracked and ignored secrets", () => {
  const repo = makeRepo({ ".gitignore": ".env\nsecrets/\nlocal/\n", "src/app.js": "x", "config/.env.example": "A=", "config/tls.key": "k" });
  writeFiles(repo, { ".env": "S=1", "sub/.env.local": "S=2", "secrets/token.txt": "t", "local/notes.txt": "n", "id_rsa": "k", "id_rsa.pub": "p" });
  const s = scanSensitive(repo);
  const rel = s.files.map((f) => f.slice(repo.length + 1).replace(/\\/g, "/")).sort();
  assert.deepEqual(rel, [".env", "config/tls.key", "id_rsa", "sub/.env.local"]);
  assert.deepEqual(s.dirs.map((d) => d.slice(repo.length + 1)), ["secrets"]);
});

test("scan outside git walks the tree and skips heavy directories", () => {
  const dir = tempDir();
  writeFiles(dir, { ".env": "1", "a/b/key.pem": "2", "node_modules/pkg/.env": "3", "ok.txt": "4" });
  const s = scanSensitive(dir);
  const rel = s.files.map((f) => f.slice(dir.length + 1).replace(/\\/g, "/")).sort();
  assert.deepEqual(rel, [".env", "a/b/key.pem"]);
});

test("rules are absolute paths without globs", () => {
  assert.ok(isValidRulePath(join(tempDir(), ".env")));
  assert.ok(!isValidRulePath(".env"));
  assert.ok(!isValidRulePath(join(tempDir(), "**", ".env")));
  const base = tempDir();
  const { rules, skipped } = sensitiveRules({ files: [join(base, ".env"), join(base, "a[1].pem")], dirs: [join(base, "secrets")] });
  assert.deepEqual(rules, [`read_file(${join(base, "secrets")})`, `read_file(${join(base, ".env")})`]);
  assert.equal(skipped.length, 1);
});

test("the policy description is bounded", () => {
  const root = tempDir();
  const files = Array.from({ length: 30 }, (_, i) => join(root, `d${i}`, ".env"));
  const d = describeSensitive({ files, dirs: [] }, root);
  assert.match(d, /^d0\/\.env, d1\/\.env, d2\/\.env, d3\/\.env and 26 more$/);
  assert.equal(describeSensitive({ files: [], dirs: [] }, root), null);
});
