import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ArgError, SPECS, parseArgv, parseDuration, parseSeconds, parseWithSpec, splitInput, tokenize,
} from "../plugins/agy/scripts/lib/args.mjs";

test("tokenize honours quotes and rejects unterminated quotes", () => {
  assert.deepEqual(tokenize(`--model "Gemini 4 Hydrogen (High)" hello 'two words'`),
    ["--model", "Gemini 4 Hydrogen (High)", "hello", "two words"]);
  assert.deepEqual(tokenize(`a "" b`), ["a", "", "b"]);
  assert.throws(() => tokenize(`--model "unterminated`), ArgError);
});

test("parseWithSpec: boolean, value and optional-value flags, strict per subcommand", () => {
  const r = parseWithSpec(["--write", "--model", "flash", "--resume", "fix", "it"], SPECS.ask, { stopAtText: true });
  assert.equal(r.flags.write, true);
  assert.equal(r.flags.model, "flash");
  assert.equal(r.flags.resume, true, "a non-id word after --resume is not consumed");
  assert.deepEqual(r.rest, ["fix", "it"]);

  const r2 = parseWithSpec(["--resume", "11111111-2222-3333-4444-555555555555", "go"], SPECS.ask, { stopAtText: true });
  assert.equal(r2.flags.resume, "11111111-2222-3333-4444-555555555555");
  assert.equal(parseWithSpec(["--resume", "20261128-195112-a3f9"], SPECS.ask, { stopAtText: true }).flags.resume, "20261128-195112-a3f9");
  assert.equal(parseWithSpec(["--effort=high"], SPECS.ask, { stopAtText: true }).flags.effort, "high");
});

test("rejects typos, boolean values, flag-swallowing, conflicting levels and disallowed command flags", () => {
  assert.throws(() => parseWithSpec(["--auto=false"], SPECS.ask, { stopAtText: true }), /takes no value/);
  assert.throws(() => parseWithSpec(["--read", "--auto"], SPECS.ask, { stopAtText: true }), /Choose one access level/);
  assert.throws(() => parseWithSpec(["--allow-sensitive", "--protect-sensitive"], SPECS.ask, { stopAtText: true }), /not both/);
  assert.throws(() => parseWithSpec(["--model", "--all"], SPECS.ask, { stopAtText: true }), /needs a value/);
  assert.throws(() => parseWithSpec(["--model", "--dry-run"], SPECS.cleanup), /Unknown option --model/);
  assert.throws(() => parseWithSpec(["--older-than", "--all"], SPECS.cleanup), /needs a value/);
  assert.throws(() => parseWithSpec(["--wait"], SPECS.cancel), /Unknown option --wait/);
  assert.throws(() => parseWithSpec(["--write"], SPECS.review, { stopAtText: true }), /Unknown option --write/);
  assert.throws(() => parseWithSpec(["--auto"], SPECS["adversarial-review"], { stopAtText: true }), /Unknown option --auto/);
  assert.throws(() => parseWithSpec(["--auto"], SPECS.transfer, { stopAtText: true }), /Unknown option --auto/);
  assert.throws(() => parseWithSpec(["--resume"], SPECS.transfer, { stopAtText: true }), /Unknown option --resume/);
  assert.throws(() => parseWithSpec(["a", "b"], SPECS.status), /Unexpected argument/);
});

test("splitInput reads only leading flags, validates them, and keeps request verbatim", () => {
  const r = splitInput(`--auto --model "Gemini 4 Hydrogen (High)"  Fix the bug.\nThen run --tests please.`, SPECS.rescue);
  assert.equal(r.flags.auto, true);
  assert.equal(r.flags.model, "Gemini 4 Hydrogen (High)");
  assert.equal(r.text, "Fix the bug.\nThen run --tests please.");

  const rev = splitInput("--base main\n\nfocus on error handling", SPECS.review);
  assert.equal(rev.flags.base, "main");
  assert.equal(rev.text, "focus on error handling");

  assert.deepEqual(splitInput("", SPECS.review), { flags: {}, text: "" });
  assert.equal(splitInput("﻿--read hi", SPECS.ask).flags.read, true, "a BOM is ignored");
  assert.throws(() => splitInput("--frobnicate the thing", SPECS.ask), /Unknown option --frobnicate/);
  assert.throws(() => splitInput("--auto=false hi", SPECS.ask), /takes no value/);
});

test("splitInput: --resume takes an id only and preserves apostrophes in request text", () => {
  const a = splitInput("--resume and also this", SPECS.ask);
  assert.equal(a.flags.resume, true);
  assert.equal(a.text, "and also this");
  const b = splitInput("--resume What's next?", SPECS.ask);
  assert.equal(b.flags.resume, true);
  assert.equal(b.text, "What's next?");
  assert.equal(splitInput("--resume 20261128-195112-a3f9 more", SPECS.ask).flags.resume, "20261128-195112-a3f9");
});

test("parseArgv separates subcommand, transport options and rejects flag-swallowing", () => {
  const r = parseArgv(["status", "--cwd", "/repo", "--input", "/in.txt", "20261128-195112-a3f9", "--wait"]);
  assert.equal(r.sub, "status");
  assert.deepEqual(r.transport, { cwd: "/repo", input: "/in.txt" });
  assert.deepEqual(r.tokens, ["20261128-195112-a3f9", "--wait"]);
  const p = parseArgv(["cleanup", "--preview", "--input", "/in.txt"]);
  assert.equal(p.transport.preview, true);
  assert.throws(() => parseArgv(["ask", "--input"]), /--input needs a value/);
  assert.throws(() => parseArgv(["ask", "--cwd", "--input", "/in.txt"]), /--cwd needs a value/);
  assert.throws(() => parseArgv(["cleanup", "--preview=false"]), /--preview takes no value/);
});

test("parseDuration and parseSeconds", () => {
  assert.equal(parseDuration("7d"), 7 * 86400000);
  assert.equal(parseDuration("12h"), 12 * 3600000);
  assert.equal(parseDuration("2w"), 14 * 86400000);
  assert.equal(parseDuration("soon"), null);
  assert.equal(parseSeconds("120"), 120);
  assert.throws(() => parseSeconds("0"), /greater than zero/);
  assert.throws(() => parseSeconds("-5"), /whole number/);
  assert.throws(() => parseSeconds("1.5"), /whole number/);
  assert.throws(() => parseSeconds("abc", "lines", ""), /whole number\./);
});
