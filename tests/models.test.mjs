import { test } from "node:test";
import assert from "node:assert/strict";
import { aliasesFor, cacheIsFresh, familyOf, modelEffortLabel, needsModelList, parseModels, resolveModel, tierOf } from "../plugins/agy/scripts/lib/models.mjs";

// The list a free account saw on 2026-11-28 (agy 1.5.19), plus two families for alias tests.
const OUTPUT = [
  "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
  "gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)",
  "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)",
  "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
  "gemini-3.8-flash-high\tGemini 3.8 Flash (High)",
  "gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)",
  "gemini-3.8-flash-low\tGemini 3.8 Flash (Low)",
  "claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)",
  "claude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)",
  "gpt-oss-120b-medium\tGPT-OSS 120B (Medium)",
].join("\n");
const MODELS = parseModels(OUTPUT);
const WITH_NEWER = [...MODELS, { slug: "gemini-4.1-flash-medium", label: "Gemini 4.1 Flash (Medium)" }, { slug: "gemini-4.1-flash-low", label: "Gemini 4.1 Flash (Low)" }];

test("parseModels reads slug<TAB>label lines and ignores noise", () => {
  assert.equal(MODELS.length, 10);
  assert.deepEqual(MODELS[0], { slug: "gemini-4-hydrogen-high", label: "Gemini 4 Hydrogen (High)" });
  assert.equal(parseModels("Fetching available models...\n\n").length, 0);
  assert.equal(parseModels("gemini-x   Gemini X (High)").length, 0, "a tab delimiter is required");
});

test("family and tier", () => {
  assert.equal(familyOf("gemini-4-hydrogen-xhigh"), "gemini-4-hydrogen");
  assert.equal(tierOf("gemini-4-hydrogen-xhigh"), "xhigh");
  assert.equal(familyOf("claude-opus-4-6-thinking"), "claude-opus-4-6");
  assert.equal(tierOf("claude-sonnet-4-6"), null);
});

test("no input: agy's own default", () => {
  assert.deepEqual(resolveModel(null, MODELS), { model: null, effort: null, source: "default" });
  assert.equal(resolveModel("", MODELS, "high").effort, "high");
});

test("exact slug; labels and uppercase ids give a slug hint", () => {
  assert.equal(resolveModel("gemini-3.8-flash-low", MODELS).model, "gemini-3.8-flash-low");
  assert.throws(() => resolveModel("gemini 4 hydrogen (high)", MODELS), /Use gemini-4-hydrogen-high/);
  assert.throws(() => resolveModel("Gemini-4-hydrogen-high", MODELS), /See \/agy:models for slugs/);
});

test("an explicit effort on a tiered slug picks the sibling tier, else the family slug", () => {
  assert.deepEqual(resolveModel("gemini-4-hydrogen-high", MODELS, "low"), { model: "gemini-4-hydrogen-low", effort: null, source: "exact" });
  assert.deepEqual(resolveModel("gemini-4-hydrogen-high", MODELS, "max"), { model: "gemini-4-hydrogen", effort: "max", source: "exact" });
});

test("aliases resolve to the newest family, medium tier by default", () => {
  assert.equal(resolveModel("hydrogen", MODELS).model, "gemini-4-hydrogen-medium");
  assert.equal(resolveModel("flash", MODELS).model, "gemini-3.8-flash-medium");
  assert.equal(resolveModel("flash", WITH_NEWER).model, "gemini-4.1-flash-medium");
  assert.equal(resolveModel("sonnet", MODELS).model, "claude-sonnet-4-6");
  assert.equal(resolveModel("opus", MODELS).model, "claude-opus-4-6-thinking");
  assert.equal(resolveModel("gpt-oss", MODELS).model, "gpt-oss-120b-medium");
});

test("alias with effort", () => {
  assert.deepEqual(resolveModel("hydrogen", MODELS, "xhigh"), { model: "gemini-4-hydrogen-xhigh", effort: null, source: "alias" });
  assert.deepEqual(resolveModel("hydrogen", MODELS, "max"), { model: "gemini-4-hydrogen", effort: "max", source: "alias" });
});

test("errors and passthrough", () => {
  assert.throws(() => resolveModel("neon", MODELS), /No model for alias "neon"/);
  assert.throws(() => resolveModel("hydrogen", MODELS, "turbo"), /Unknown --effort/);
  assert.deepEqual(resolveModel("gemini-9-future", MODELS), { model: "gemini-9-future", effort: null, source: "passthrough" });
});

test("aliasesFor names the slugs an alias resolves to", () => {
  assert.deepEqual(aliasesFor("gemini-4-hydrogen-medium", MODELS), ["hydrogen"]);
  assert.deepEqual(aliasesFor("gemini-4-hydrogen-high", MODELS), []);
  assert.deepEqual(aliasesFor("gemini-3.8-flash-medium", WITH_NEWER), [], "flash moved to the newer family");
});

test("needsModelList", () => {
  assert.equal(needsModelList(null), false);
  assert.equal(needsModelList("gemini-4-hydrogen-high"), false);
  assert.equal(needsModelList("Hydrogen"), false);
  assert.equal(needsModelList("gemini-4-hydrogen-high", "low"), true);
});

test("cache freshness", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const entry = { fingerprint: "1|2", fetchedAt: "2026-11-28T00:00:00Z", models: MODELS };
  assert.equal(cacheIsFresh(entry, "1|2", now), true);
  assert.equal(cacheIsFresh(entry, "1|3", now), false, "agy changed");
  assert.equal(cacheIsFresh(entry, "1|2", now + 2 * 86400000), false, "older than a day");
  assert.equal(cacheIsFresh({ ...entry, models: [] }, "1|2", now), false);
});

test("a space-separated diagnostic does not look like a model", () => {
  assert.deepEqual(parseModels("sign-in required\nnot-ready please wait"), []);
});

test("the model echo names the slug, marks defaults and states the effort once", () => {
  const models = parseModels(OUTPUT);
  const label = (o) => modelEffortLabel({ models, ...o });
  assert.equal(label({ model: "gemini-4-hydrogen-high" }), "model gemini-4-hydrogen-high", "a tier is the effort");
  assert.equal(label({ model: "gemini-4-hydrogen", effort: "max" }), "model gemini-4-hydrogen · effort max");
  assert.equal(label({ model: "claude-sonnet-4-6" }), "model claude-sonnet-4-6 · effort default");
  assert.equal(label({ model: "gemini-4-hydrogen-high", modelSource: "plugin" }), "model gemini-4-hydrogen-high (plugin default)");
  assert.equal(label({ model: "gemini-4-hydrogen", effort: "max", modelSource: "plugin", effortSource: "plugin" }),
    "model gemini-4-hydrogen (plugin default) · effort max (plugin default)");
  assert.equal(label({ agyModel: "Gemini 4 Hydrogen (High)" }), "model gemini-4-hydrogen-high (agy's current model)");
  assert.equal(label({ agyModel: "Gemini 9 Unknown (High)" }), "model agy's current model (Gemini 9 Unknown (High))");
  assert.equal(label({}), "model agy's current model · effort default");
  assert.equal(label({ effort: "xhigh", effortSource: "plugin" }), "model agy's current model · effort xhigh (plugin default)");
  assert.equal(label({ model: "gemini-4-hydrogen", effort: "high", reported: "gemini-4-hydrogen-high" }), "model gemini-4-hydrogen-high", "agy's report wins");
});

test("the model echo prefers agy's mapped report, then the passed slug, then agy's raw report", () => {
  const label = (o) => modelEffortLabel({ models: MODELS, ...o });
  const model = "gemini-4-hydrogen-high";
  const agyModel = "Gemini 4 Hydrogen (Medium)";
  const reported = "Gemini 9 Unknown (Low)";
  assert.equal(label({ model, reported: "Gemini 4 Hydrogen (Low)" }), "model gemini-4-hydrogen-low");
  assert.equal(label({ model, reported, agyModel }), "model gemini-4-hydrogen-high");
  assert.equal(label({ reported, agyModel }), "model agy's current model (Gemini 9 Unknown (Low))");
  assert.equal(label({ agyModel }), "model gemini-4-hydrogen-medium (agy's current model)");
});

test("the echo displays one tier and returns one note when the requested effort differs", () => {
  const notes = [];
  const label = modelEffortLabel({ model: "gemini-4-hydrogen-low", requestedEffort: "low",
    reported: "Gemini 4 Hydrogen (High)", models: MODELS }, notes);
  assert.equal(label, "model gemini-4-hydrogen-high");
  assert.deepEqual(notes, ["effort low was requested, but agy reports the high tier"]);

  const same = [];
  assert.equal(modelEffortLabel({ requestedEffort: "low", reported: "Gemini 9 Unknown (Low)" }, same),
    "model agy's current model (Gemini 9 Unknown (Low))");
  assert.deepEqual(same, []);
});
