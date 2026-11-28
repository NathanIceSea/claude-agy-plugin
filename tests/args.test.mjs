import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgv, parseDuration, parseTokens, splitInput, tokenize } from "../plugins/agy/scripts/lib/args.mjs";

test("tokenize honours quotes", () => {
  assert.deepEqual(tokenize(`--model "Gemini 4 Hydrogen (High)" hello 'two words'`),
    ["--model", "Gemini 4 Hydrogen (High)", "hello", "two words"]);
  assert.deepEqual(tokenize(`a "" b`), ["a", "", "b"]);
});

test("parseTokens: boolean, value and optional-value flags", () => {
  const r = parseTokens(["--write", "--model", "flash", "--resume", "fix", "it", "--unknown"]);
  assert.equal(r.flags.write, true);
  assert.equal(r.flags.model, "flash");
  assert.equal(r.flags.resume, true, "a non-id word after --resume is not consumed");
  assert.deepEqual(r.positionals, ["fix", "it", "--unknown"]);
  const r2 = parseTokens(["--resume", "11111111-2222-3333-4444-555555555555", "go"]);
  assert.equal(r2.flags.resume, "11111111-2222-3333-4444-555555555555");
  assert.equal(parseTokens(["--resume", "20261128-195112-a3f9"]).flags.resume, "20261128-195112-a3f9");
  assert.equal(parseTokens(["--effort=high"]).flags.effort, "high");
});

test("splitInput reads only leading flags and keeps the rest verbatim", () => {
  const r = splitInput(`--auto --model "Gemini 4 Hydrogen (High)"  Fix the bug.\nThen run --tests please.`);
  assert.equal(r.flags.auto, true);
  assert.equal(r.flags.model, "Gemini 4 Hydrogen (High)");
  assert.equal(r.text, "Fix the bug.\nThen run --tests please.");
});

test("splitInput stops at an unknown flag and handles a flags-only line", () => {
  assert.deepEqual(splitInput("--frobnicate the thing"), { flags: {}, text: "--frobnicate the thing" });
  const r = splitInput("--base main\n\nfocus on error handling");
  assert.equal(r.flags.base, "main");
  assert.equal(r.text, "focus on error handling");
  assert.deepEqual(splitInput(""), { flags: {}, text: "" });
  assert.equal(splitInput("﻿--read hi").flags.read, true, "a BOM is ignored");
});

test("splitInput: --resume takes an id only", () => {
  assert.equal(splitInput("--resume and also this").flags.resume, true);
  assert.equal(splitInput("--resume and also this").text, "and also this");
  assert.equal(splitInput("--resume 20261128-195112-a3f9 more").flags.resume, "20261128-195112-a3f9");
});

test("parseArgv splits the subcommand", () => {
  const r = parseArgv(["status", "20261128-195112-a3f9", "--wait"]);
  assert.equal(r.sub, "status");
  assert.deepEqual(r.positionals, ["20261128-195112-a3f9"]);
  assert.equal(r.flags.wait, true);
});

test("parseDuration", () => {
  assert.equal(parseDuration("7d"), 7 * 86400000);
  assert.equal(parseDuration("12h"), 12 * 3600000);
  assert.equal(parseDuration("2w"), 14 * 86400000);
  assert.equal(parseDuration("soon"), null);
});
