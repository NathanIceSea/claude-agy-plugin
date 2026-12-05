import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { IS_WIN, POSIX_FALLBACK_PATH, canonicalPath, envWithSanitizedPath, findGit, findInstallShell, findTaskkill, git, gitChildEnv, inspectGitPaths, isFullyAbsolute, parseGitLine, sanitizedPath, workspaceRoot } from "../plugins/agy/scripts/lib/paths.mjs";
import { isSecretPath } from "../plugins/agy/scripts/lib/sensitive.mjs";
import { changeSummary, collectReviewDiff, diffSnapshots, parsePorcelainZ, snapshot } from "../plugins/agy/scripts/lib/workspace.mjs";
import { gitSync, makeRepo, tempDir, writeFiles } from "./helpers.mjs";

test("parsePorcelainZ preserves rename and copy source paths in either status column", () => {
  const out = " M a.js\0R  new.js\0old.js\0 R new2.js\0old2.js\0 C copy.js\0src.js\0?? b.txt\0";
  assert.deepEqual(parsePorcelainZ(out), [
    { code: " M", path: "a.js" },
    { code: "R ", path: "new.js", from: "old.js" },
    { code: " R", path: "new2.js", from: "old2.js" },
    { code: " C", path: "copy.js", from: "src.js" },
    { code: "??", path: "b.txt" },
  ]);
});

test("snapshots reveal files changed in between without modifying the git index", () => {
  const repo = makeRepo({ "a.js": "1\n" });
  // Touch mtime so a plain `git status` without --no-optional-locks would refresh stat cache in .git/index.
  const past = new Date(Date.now() - 10000);
  utimesSync(join(repo, "a.js"), past, past);
  const indexBefore = readFileSync(join(repo, ".git", "index"));

  const before = snapshot(repo);
  assert.ok(readFileSync(join(repo, ".git", "index")).equals(indexBefore), "index bytes unchanged by snapshot");

  writeFileSync(join(repo, "a.js"), "2\n");
  writeFileSync(join(repo, "new.txt"), "n\n");
  assert.deepEqual(diffSnapshots(repo, before, snapshot(repo)).files, ["a.js", "new.txt"]);
  assert.deepEqual(diffSnapshots(repo, snapshot(repo), snapshot(repo)).files, []);
  assert.equal(diffSnapshots(repo, null, {}), null, "no comparison outside git");
});

test("working-tree review diff: tracked + untracked, staged-then-reverted, secrets (tracked & untracked) and symlinks skipped", () => {
  const repo = makeRepo({
    "calc.js": "export const add = (a, b) => a - b;\n",
    "staged-revert.js": "const x = 1;\n",
    ".env": "COMMITTED_SECRET=old\n",
    ".gitignore": "ignored.txt\n",
  });
  // Stage a change to staged-revert.js, then restore working tree to HEAD content.
  writeFiles(repo, { "staged-revert.js": "const x = 2;\n" });
  gitSync(repo, "add", "staged-revert.js");
  writeFiles(repo, { "staged-revert.js": "const x = 1;\n" });

  // Modify tracked .env, tracked calc.js, and create untracked files + secret dir + large file + binary.
  writeFiles(repo, {
    "calc.js": "export const add = (a, b) => a + b;\n",
    ".env": "COMMITTED_SECRET=leaked-value\n",
    "new.js": "console.log(1);\n",
    ".env.local": "UNTRACKED_SECRET=1\n",
    "secrets/token.txt": "DIR_SECRET=999\n",
    "ignored.txt": "x",
    "huge.txt": "A".repeat(120 * 1024),
  });
  writeFileSync(join(repo, "blob.bin"), Buffer.from([0, 1, 2, 3]));

  // Symlink pointing outside the repo (skip if platform denies symlink creation).
  const outside = join(tempDir(), "outside-secret.txt");
  writeFileSync(outside, "OUTSIDE_SYMLINK_SECRET");
  let madeLink = false;
  try { symlinkSync(outside, join(repo, "link.txt")); madeLink = true; } catch {}

  const indexBefore = readFileSync(join(repo, ".git", "index"));
  const summary = changeSummary(repo);
  const r = collectReviewDiff(repo, summary, { isSecret: isSecretPath });

  assert.ok(readFileSync(join(repo, ".git", "index")).equals(indexBefore), "git index bytes untouched");
  assert.match(r.diff, /\+export const add = \(a, b\) => a \+ b;/);
  assert.match(r.diff, /# staged[\s\S]*\+const x = 2;/, "staged change captured even when reverted in working tree");
  assert.match(r.diff, /# unstaged[\s\S]*\+const x = 1;/);
  assert.match(r.diff, /# untracked[\s\S]*\+console\.log\(1\);/);
  assert.doesNotMatch(r.diff, /COMMITTED_SECRET|leaked-value|UNTRACKED_SECRET|DIR_SECRET|OUTSIDE_SYMLINK_SECRET|ignored\.txt/);
  assert.equal(r.omittedSecrets, 3, "tracked .env, untracked .env.local and secrets/token.txt omitted by count");
  assert.ok(!r.skipped.some((s) => /\.env|secrets/.test(s)), "secret filenames are not listed in skipped");
  assert.ok(r.skipped.some((s) => s.startsWith("blob.bin")));
  assert.ok(r.skipped.some((s) => s.startsWith("huge.txt")));
  if (madeLink) assert.ok(r.skipped.some((s) => s.startsWith("link.txt")));
});

test("branch review diff with --base skips secrets in committed diff too", () => {
  const repo = makeRepo({ "a.js": "1\n", "priv.key": "OLD_KEY\n" });
  const main = gitSync(repo, "rev-parse", "--abbrev-ref", "HEAD").trim();
  gitSync(repo, "switch", "-q", "-c", "feature");
  writeFiles(repo, { "a.js": "2\n", "priv.key": "NEW_PRIVATE_KEY\n" });
  gitSync(repo, "commit", "-qam", "change");
  writeFileSync(join(repo, "a.js"), "3\n"); // uncommitted: not part of a branch review
  const summary = changeSummary(repo, { base: main });
  const r = collectReviewDiff(repo, summary, { isSecret: isSecretPath });
  assert.match(r.diff, /\+2/);
  assert.doesNotMatch(r.diff, /\+3/);
  assert.doesNotMatch(r.diff, /PRIVATE_KEY|OLD_KEY/);
  assert.equal(r.omittedSecrets, 1);
  assert.throws(() => changeSummary(repo, { base: "no-such-ref" }), /merge base/);
});

test("empty change gives empty summary and diff", () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const summary = changeSummary(repo);
  assert.equal(summary.files.length, 0);
  assert.equal(collectReviewDiff(repo, summary).diff, "");
});

test("collectReviewDiff uses literal pathspecs so bracketed names do not pull in excluded secret siblings", () => {
  const repo = makeRepo({ "token[1].txt": "old-public\n", "token1.txt": "old-secret\n" });
  writeFiles(repo, { "token[1].txt": "new-public\n", "token1.txt": "LEAKED_SIBLING_SECRET\n" });
  const summary = changeSummary(repo);
  const r = collectReviewDiff(repo, summary, { isSecret: (path) => path === "token1.txt" });
  assert.match(r.diff, /\+new-public/);
  assert.doesNotMatch(r.diff, /LEAKED_SIBLING_SECRET/);
  assert.equal(r.omittedSecrets, 1);
});

test("collectReviewDiff omits renames whose source is a secret path and stops immediately when deadline expires", () => {
  const repo = makeRepo({ ".env": "RENAMED_SECRET_VALUE=42\n", "a.js": "1\n" });
  gitSync(repo, "mv", ".env", "public.txt");
  writeFiles(repo, { "a.js": "2\n" });
  const summary = changeSummary(repo);
  const renameEntry = summary.files.find((f) => f.path === "public.txt");
  assert.equal(renameEntry.from, ".env");
  const r = collectReviewDiff(repo, summary, { isSecret: isSecretPath });
  assert.match(r.diff, /\+2/);
  assert.doesNotMatch(r.diff, /RENAMED_SECRET_VALUE|public\.txt/);
  assert.equal(r.omittedSecrets, 1);

  const expired = Date.now() - 1000;
  assert.throws(() => changeSummary(repo, { deadline: expired }), /Timed out/);
  assert.throws(() => collectReviewDiff(repo, summary, { deadline: expired }), /Timed out/);
});

test("branch review with --base preserves rename source and omits renamed secrets", () => {
  const repo = makeRepo({ ".env": "BRANCH_RENAMED_SECRET=99\n", "a.js": "1\n" });
  const main = gitSync(repo, "rev-parse", "--abbrev-ref", "HEAD").trim();
  gitSync(repo, "switch", "-q", "-c", "feature");
  gitSync(repo, "mv", ".env", "public.txt");
  writeFiles(repo, { "a.js": "2\n" });
  gitSync(repo, "commit", "-qam", "rename env to public");
  const summary = changeSummary(repo, { base: main });
  const renamed = summary.files.find((f) => f.path === "public.txt");
  assert.ok(renamed, "renamed destination present in summary");
  assert.match(renamed.status, /^R/);
  assert.equal(renamed.from, ".env");
  const r = collectReviewDiff(repo, summary, { isSecret: isSecretPath });
  assert.match(r.diff, /\+2/);
  assert.doesNotMatch(r.diff, /BRANCH_RENAMED_SECRET|public\.txt/);
  assert.equal(r.omittedSecrets, 1);
});

test("inspectGitPaths covers linked worktrees, alternate GIT_INDEX_FILE, and non-git directories", () => {
  const nonGit = tempDir("agy-cc-nongit-");
  const ng = inspectGitPaths(nonGit);
  assert.equal(ng.isRepo, false);
  assert.equal(ng.error, null);

  const repo = makeRepo({ "a.js": "1\n" });
  const wt = join(tempDir("agy-cc-wt-"), "linked");
  gitSync(repo, "worktree", "add", "-q", "-b", "wt-branch", wt);
  const dirs = inspectGitPaths(wt).paths;
  assert.ok(dirs.includes(resolve(wt, ".git")));
  assert.ok(dirs.some((d) => d.includes("worktrees")), `expected worktrees git dir in ${dirs}`);
  assert.ok(dirs.includes(resolve(repo, ".git")), `expected common .git dir in ${dirs}`);

  const altIdx = join(repo, " leading.index");
  const canonAltIdx = canonicalPath(altIdx);
  process.env.GIT_INDEX_FILE = altIdx;
  try {
    const info = inspectGitPaths(repo);
    assert.equal(info.isRepo, true);
    assert.equal(info.error, null);
    assert.ok(info.paths.includes(canonAltIdx), `expected alternate index with leading space in ${info.paths}`);
    assert.ok(info.paths.includes(`${canonAltIdx}.lock`), `expected alternate lock file with leading space in ${info.paths}`);
    assert.ok(!info.paths.includes(canonicalPath(join(repo, "leading.index"))), "must not trim leading space from index path");
  } finally {
    delete process.env.GIT_INDEX_FILE;
  }

  // Embedded newline and trailing CR in GIT_INDEX_FILE must be rejected into the warning/confirm path rather than truncated.
  for (const badName of ["one\ntwo.index", "trail\r"]) {
    process.env.GIT_INDEX_FILE = join(repo, badName);
    try {
      const info = inspectGitPaths(repo);
      assert.equal(info.isRepo, true, badName);
      assert.equal(info.paths.length, 0, badName);
      assert.match(info.error || "", /CR\/LF\/NUL/i, badName);
    } finally {
      delete process.env.GIT_INDEX_FILE;
    }
  }

  // Unit-level framing checks for parseGitLine: strips only the single trailing LF, preserves spaces, rejects CR/LF/NUL and missing LF.
  assert.deepEqual(parseGitLine(" leading.index \n"), { value: " leading.index ", error: null });
  assert.deepEqual(parseGitLine(""), { value: "", error: null });
  assert.match(parseGitLine("/tmp/trail\r\n").error || "", /CR\/LF\/NUL/i);
  assert.match(parseGitLine("/tmp/one\ntwo\n").error || "", /CR\/LF\/NUL/i);
  assert.match(parseGitLine("/tmp/trail\n\n").error || "", /CR\/LF\/NUL/i);
  assert.match(parseGitLine("/tmp/nul\0x\n").error || "", /CR\/LF\/NUL/i);
  assert.match(parseGitLine("/tmp/truncated").error || "", /LF terminator/i);
});

test("collectReviewDiff does not pull omitted nested secrets back in when a file is replaced by a directory", () => {
  const repo = makeRepo({ folder: "old-folder-file\n", "ok.txt": "1\n" });
  const main = gitSync(repo, "rev-parse", "--abbrev-ref", "HEAD").trim();
  gitSync(repo, "switch", "-q", "-c", "feature");
  gitSync(repo, "rm", "-q", "folder");
  writeFiles(repo, { "folder/.env": "FOLDER_ENV_SECRET=do-not-leak\n", "ok.txt": "2\n" });
  gitSync(repo, "add", "folder/.env", "ok.txt");

  // Staged working-tree review path:
  const stagedSummary = changeSummary(repo);
  const stagedDiff = collectReviewDiff(repo, stagedSummary, { isSecret: isSecretPath });
  assert.equal(stagedDiff.omittedSecrets, 1);
  assert.match(stagedDiff.diff, /-old-folder-file/);
  assert.doesNotMatch(stagedDiff.diff, /FOLDER_ENV_SECRET|folder\/\.env/);

  // Committed --base review path:
  gitSync(repo, "commit", "-qm", "replace folder file with directory containing .env");
  const baseSummary = changeSummary(repo, { base: main });
  const baseDiff = collectReviewDiff(repo, baseSummary, { isSecret: isSecretPath });
  assert.equal(baseDiff.omittedSecrets, 1);
  assert.match(baseDiff.diff, /-old-folder-file/);
  assert.doesNotMatch(baseDiff.diff, /FOLDER_ENV_SECRET|folder\/\.env/);
});

test("collectReviewDiff isolates git subprocesses from inherited GIT_*_PATHSPECS environment overrides", () => {
  const repo = makeRepo({ Folder: "old-folder-file\n", "ok.txt": "1\n" });
  const main = gitSync(repo, "rev-parse", "--abbrev-ref", "HEAD").trim();
  gitSync(repo, "switch", "-q", "-c", "feature");
  gitSync(repo, "rm", "-q", "Folder");
  writeFiles(repo, { "folder/.env": "FOLDER_ENV_SECRET=do-not-leak\n", "ok.txt": "2\n" });
  gitSync(repo, "add", "folder/.env", "ok.txt");

  const withEnv = (key, val, fn) => {
    const prev = process.env[key];
    process.env[key] = val;
    try { return fn(); }
    finally {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  };

  // Both GIT_ICASE_PATHSPECS=1 (case-folding Folder -> folder/.env) and GIT_LITERAL_PATHSPECS=1 (breaking :(literal))
  // must be stripped so diffs stay non-empty and never pull in omitted secrets.
  const stagedSummary = changeSummary(repo);
  for (const key of ["GIT_ICASE_PATHSPECS", "GIT_LITERAL_PATHSPECS"]) {
    const r = withEnv(key, "1", () => collectReviewDiff(repo, stagedSummary, { isSecret: isSecretPath }));
    assert.equal(r.omittedSecrets, 1, `${key} staged omittedSecrets`);
    assert.match(r.diff, /-old-folder-file/, `${key} staged diff includes Folder deletion`);
    assert.match(r.diff, /\+2/, `${key} staged diff includes ok.txt edit`);
    assert.doesNotMatch(r.diff, /FOLDER_ENV_SECRET|folder\/\.env/, `${key} staged diff omits folder/.env`);
  }

  gitSync(repo, "commit", "-qm", "replace Folder with folder/.env");
  const baseSummary = changeSummary(repo, { base: main });
  for (const key of ["GIT_ICASE_PATHSPECS", "GIT_LITERAL_PATHSPECS"]) {
    const r = withEnv(key, "1", () => collectReviewDiff(repo, baseSummary, { isSecret: isSecretPath }));
    assert.equal(r.omittedSecrets, 1, `${key} base omittedSecrets`);
    assert.match(r.diff, /-old-folder-file/, `${key} base diff includes Folder deletion`);
    assert.match(r.diff, /\+2/, `${key} base diff includes ok.txt edit`);
    assert.doesNotMatch(r.diff, /FOLDER_ENV_SECRET|folder\/\.env/, `${key} base diff omits folder/.env`);
  }
});

test("git runs with LC_ALL=C, so its messages can be matched whatever the user's locale", () => {
  const env = gitChildEnv({ LANG: "de_DE.UTF-8", LANGUAGE: "de", LC_ALL: "de_DE.UTF-8", LC_MESSAGES: "de_DE.UTF-8", GIT_LITERAL_PATHSPECS: "1", HOME: "/h" });
  assert.equal(env.LC_ALL, "C");
  assert.equal(env.LANGUAGE, undefined);
  assert.equal(env.GIT_LITERAL_PATHSPECS, undefined);
  assert.equal(env.HOME, "/h");
  // A non-git directory under a non-English locale is still recognized as one.
  const nonGit = tempDir("agy-cc-nongit-");
  const prev = { LANG: process.env.LANG, LANGUAGE: process.env.LANGUAGE };
  process.env.LANG = "de_DE.UTF-8";
  process.env.LANGUAGE = "de";
  try {
    assert.equal(workspaceRoot(nonGit), canonicalPath(nonGit));
    assert.deepEqual(inspectGitPaths(nonGit), { isRepo: false, paths: [], error: null });
  } finally {
    for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("workspaceRoot and inspectGitPaths report timeouts instead of silently treating a repo subdir as non-git", () => {
  const nonGit = tempDir("agy-cc-nongit-");
  assert.equal(workspaceRoot(nonGit), resolve(nonGit));

  const repo = makeRepo({ "a.js": "1\n" });
  const sub = join(repo, "nested", "dir");
  mkdirSync(sub, { recursive: true });
  assert.equal(workspaceRoot(sub), resolve(repo));

  const expired = Date.now() - 1000;
  assert.throws(() => workspaceRoot(sub, { deadline: expired }), /Could not determine git workspace root/);
  const gi = inspectGitPaths(repo, { deadline: expired });
  assert.equal(gi.isRepo, true);
  assert.match(gi.error || "", /timed out/i);

  assert.throws(() => workspaceRoot(join(nonGit, "no-such-dir")), /Workspace directory does not exist/);
  const regularFile = join(nonGit, "file.txt");
  writeFileSync(regularFile, "x");
  assert.throws(() => workspaceRoot(regularFile), /not a directory/);
});

test("git() resolves executable from trusted absolute PATH entries only and never runs git from cwd", () => {
  const realGit = findGit();
  assert.ok(realGit, "git is found on current PATH");
  const gitBinDir = dirname(realGit);
  const nonGit = tempDir("agy-cc-nogit-path-");
  const prevPath = process.env.PATH;
  try {
    process.env.PATH = ".";
    assert.equal(findGit(), null, "relative '.' PATH entry is ignored");
    const r = git(gitBinDir, ["--version"]);
    assert.equal(r.ok, false, "git in cwd is not executed when PATH has no absolute git dir");
    assert.equal(r.error?.gitMissing, true);
    assert.equal(workspaceRoot(nonGit), resolve(nonGit), "valid non-git cwd still falls back when git is absent");
    assert.throws(() => workspaceRoot(join(nonGit, "missing")), /Workspace directory does not exist/);
  } finally {
    process.env.PATH = prevPath;
  }
});

test("git() recomputes remaining deadline after resolving PATH and aborts if budget expires in between", () => {
  const repo = makeRepo({ "a.js": "1\n" });
  const origNow = Date.now;
  let calls = 0;
  const deadline = 1_000_000;
  Date.now = () => (++calls === 1 ? deadline - 50 : deadline + 10);
  try {
    const r = git(repo, ["--version"], { deadline });
    assert.equal(r.ok, false);
    assert.equal(r.error?.code, "ETIMEDOUT");
    assert.ok(calls >= 2, "deadline checked both before and after findGit()");
  } finally {
    Date.now = origNow;
  }
});

test("findTaskkill and findInstallShell resolve only trusted absolute paths and ignore relative PATH entries", () => {
  const prevRoot = process.env.SystemRoot;
  const prevWindir = process.env.windir;
  if (IS_WIN) {
    const tk = findTaskkill("");
    assert.ok(tk && isAbsolute(tk), "resolves taskkill.exe from System32 even with empty PATH");
    const sh = findInstallShell("");
    assert.ok(sh && isAbsolute(sh), "resolves powershell.exe from System32 even with empty PATH");
  }
  try {
    delete process.env.SystemRoot;
    delete process.env.windir;
    assert.equal(findTaskkill("."), null, "relative '.' PATH entry is ignored for taskkill");
    if (IS_WIN) assert.equal(findInstallShell("."), null, "relative '.' PATH entry is ignored for install shell");
  } finally {
    if (prevRoot !== undefined) process.env.SystemRoot = prevRoot;
    if (prevWindir !== undefined) process.env.windir = prevWindir;
  }
});

test("sanitizedPath and envWithSanitizedPath enforce platform PATH rules and never leave empty PATH", () => {
  // POSIX: case-sensitive uppercase PATH only; empty result falls back to trusted system dirs.
  assert.equal(sanitizedPath(".:relative/bin:/usr/bin:\"/usr/local/bin\"", { win: false }), "/usr/bin:/usr/local/bin");
  const posixDual = envWithSanitizedPath({ Path: "/decoy", PATH: ".:./bin:/usr/bin", OTHER: "1" }, { win: false });
  assert.equal(posixDual.PATH, "/usr/bin", "sanitizes uppercase PATH even when Path appears earlier");
  assert.equal(posixDual.Path, "/decoy");
  assert.equal(posixDual.OTHER, "1");
  const posixEmpty = envWithSanitizedPath({ PATH: ".:bin" }, { win: false });
  assert.equal(posixEmpty.PATH, POSIX_FALLBACK_PATH, "never emits PATH='' on POSIX");

  // Windows: case-insensitive Path key preserved without duplication; drive-relative \Tools rejected; falls back to System32 or null.
  assert.equal(isFullyAbsolute("C:\\Tools", { win: true }), true);
  assert.equal(isFullyAbsolute("C:/Tools", { win: true }), true);
  assert.equal(isFullyAbsolute("\\\\fileserver\\share\\bin", { win: true }), true);
  assert.equal(isFullyAbsolute("\\Tools", { win: true }), false, "rejects drive-relative \\Tools");
  assert.equal(isFullyAbsolute("/Tools", { win: true }), false, "rejects drive-relative /Tools on Windows");
  assert.equal(isFullyAbsolute("C:Tools", { win: true }), false, "rejects drive-cwd-relative C:Tools");
  assert.equal(isFullyAbsolute("\\\\server", { win: true }), false, "rejects incomplete UNC path");

  const winKeep = envWithSanitizedPath({ Path: ".;\\Tools;/Tools;C:rel;C:\\Tools\\bin;rel\\bin", OTHER: "1" }, { win: true });
  assert.equal(winKeep.Path, "C:\\Tools\\bin");
  assert.equal("PATH" in winKeep, false, "preserves original Path key without adding duplicate PATH");
  const winFallback = envWithSanitizedPath({ Path: ".;\\Tools;bin", SystemRoot: "C:\\Windows" }, { win: true });
  assert.equal(winFallback.Path, "C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0");
  assert.equal(envWithSanitizedPath({ Path: ".;\\Tools", SystemRoot: "\\Windows" }, { win: true }), null, "rejects drive-relative SystemRoot");
  assert.equal(envWithSanitizedPath({ Path: ".;bin" }, { win: true }), null, "returns null when no safe Windows PATH exists");
});

test("canonicalPath and workspaceRoot normalize Windows drive and directory casing", () => {
  const base = tempDir("agy-cc-case-");
  const realDir = join(base, "MixedCaseSub");
  mkdirSync(realDir, { recursive: true });
  writeFileSync(join(realDir, ".env"), "S=1\n");
  if (!IS_WIN) {
    assert.equal(canonicalPath(realDir), resolve(realDir));
    return;
  }
  const mangled = realDir.replace(/^[A-Za-z]:/, (m) => m.toLowerCase()).replace("MixedCaseSub", "mixedcasesub");
  const expected = canonicalPath(realDir);
  assert.match(expected, /^[A-Z]:\\/, "drive letter is uppercase");
  assert.ok(expected.endsWith("MixedCaseSub"), "real on-disk directory casing is preserved");
  assert.equal(workspaceRoot(mangled), expected, "non-git workspaceRoot canonicalizes casing");
  assert.equal(canonicalPath(join(mangled, "future.index")), join(expected, "future.index"), "nonexistent leaf inherits canonical ancestor");
});

test("HEAD records initial commits, forward commits and resets alongside working tree changes", () => {
  const repo = makeRepo({ "first.txt": "one\n" }, { commit: false });
  const unborn = snapshot(repo);
  assert.equal(unborn.head, null);
  gitSync(repo, "add", "-A");
  gitSync(repo, "commit", "-qm", "first commit");
  const first = snapshot(repo);
  const initial = diffSnapshots(repo, unborn, first);
  assert.deepEqual(initial.files, ["first.txt"]);
  assert.deepEqual(initial.headMoved, { from: null, to: first.head, newCommits: 1 });

  writeFiles(repo, { "first.txt": "two\n", "second.txt": "new\n" });
  gitSync(repo, "add", "-A");
  gitSync(repo, "commit", "-qm", "second commit");
  writeFiles(repo, { "working.txt": "uncommitted\n" });
  const second = snapshot(repo);
  const forward = diffSnapshots(repo, first, second);
  assert.deepEqual(forward.files, ["first.txt", "second.txt", "working.txt"]);
  assert.deepEqual(forward.headMoved, { from: first.head, to: second.head, newCommits: 1 });

  gitSync(repo, "reset", "--hard", first.head);
  const reset = diffSnapshots(repo, second, snapshot(repo));
  assert.deepEqual(reset.files, ["first.txt", "second.txt"]);
  assert.deepEqual(reset.headMoved, { from: second.head, to: first.head, newCommits: null });
});

test("bounded review diff includes both sides of non-secret renames", () => {
  const repo = makeRepo({ "source.txt": "file content\n" });
  const base = snapshot(repo).head;
  gitSync(repo, "mv", "source.txt", "renamed.txt");
  const staged = collectReviewDiff(repo, changeSummary(repo));
  assert.match(staged.diff, /rename from source\.txt\nrename to renamed\.txt/);
  gitSync(repo, "commit", "-qm", "rename");
  const committed = collectReviewDiff(repo, changeSummary(repo, { base }));
  assert.match(committed.diff, /rename from source\.txt\nrename to renamed\.txt/);
});
