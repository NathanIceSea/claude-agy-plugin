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

test("splitInput validates options and keeps the literal prompt", () => {
  const r = splitInput('  --auto --model "gemini-4-hydrogen-high" --prompt\r\n  What\'s up?\r\n--test "literal  ', SPECS.rescue);
  assert.deepEqual(r, {
    flags: { auto: true, model: "gemini-4-hydrogen-high" },
    text: 'What\'s up?\r\n--test "literal',
  });
  assert.deepEqual(splitInput("--base main", SPECS.review), { flags: { base: "main" }, text: "" });
  assert.equal(splitInput("\uFEFF--read --prompt hi", SPECS.ask).flags.read, true);
  for (const [text, error] of [
    ["--read stray text", /after the final --prompt/],
    ["--read What's next?", /after the final --prompt/],
    ["--prompt  ", /needs request text/],
    ["--prompt=hi", /without =/],
    ["--model --prompt hi", /--model needs a value/],
    ["--frobnicate --prompt hi", /Unknown option --frobnicate/],
    ["--allow-sensitive --prompt hi", /Unknown option --allow-sensitive/],
    ["--protect-sensitive --prompt hi", /Unknown option --protect-sensitive/],
    ["--auto=false --prompt hi", /takes no value/],
    ["--auto --write --prompt hi", /Choose one access level/],
    ["--write --prompt hi", /Unknown option --write/],
  ]) assert.throws(() => splitInput(text, text === "--write --prompt hi" ? SPECS.review : SPECS.ask), error);
});

test("resume consumes an optional full UUID or short id", () => {
  for (const id of ["fF123B", "ff123bC", "ff123bac", "FFFFFFFF-1111-2222-3333-444444444444"]) {
    assert.equal(splitInput(`--resume "${id}" --prompt hello`, SPECS.ask).flags.resume, id);
    assert.equal(splitInput(`--resume=${id} --prompt hello`, SPECS.ask).flags.resume, id);
  }
  assert.equal(splitInput("--resume --prompt What's next?", SPECS.ask).flags.resume, true);
  assert.equal(splitInput("--resume", SPECS.ask).flags.resume, true);
  for (const bad of ["What's", "f1234", "abcdefghi", "1234567890", "20261128-195112-a3f9"]) {
    assert.throws(() => splitInput(`--resume ${bad} --prompt hi`, SPECS.ask), /full UUID or a 6 to 8 digit hexadecimal short id/);
  }
});

test("parseArgv handles transport options before a literal prompt", () => {
  const argv = parseArgv(["ask", "--cwd", "C:/test", "--input", "prompt.txt", "--prompt", "--input", "literal"]);
  assert.deepEqual(argv, { sub: "ask", transport: { cwd: "C:/test", input: "prompt.txt" }, tokens: ["--prompt", "--input", "literal"] });
  assert.throws(() => parseArgv(["ask", "--input", "--model"]), /needs a value/);
  assert.throws(() => parseWithSpec(["--prompt", "hi"], SPECS.status), /Unknown option --prompt/);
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
