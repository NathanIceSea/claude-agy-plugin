// Models: parse `agy models`, cache the list, and resolve aliases and slugs into
// what `--model` and `--effort` should receive. Nothing here hardcodes a model name;
// the lineup changes often and differs per account.
import { join } from "node:path";
import { dataDir, ensureDir, readJson, writeJson } from "./paths.mjs";

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const SLUG_RE = /^[a-z0-9][a-z0-9.]*(?:-[a-z0-9.]+)*$/;
const TIER_RE = /-(low|medium|high|xhigh|max)$/;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** Family aliases, matched against slugs; the newest matching family wins. */
export const ALIASES = {
  hydrogen: /^gemini-[\d.]+-hydrogen/,
  neon: /^gemini-[\d.]+-neon/,
  carbon: /^gemini-[\d.]+-carbon/,
  argon: /^gemini-[\d.]+-argon/,
  flash: /^gemini-[\d.]+-flash/,
  pro: /^gemini-[\d.]+-pro/,
  orchestrator: /^gemini-pro-orchestrator/,
  sonnet: /^claude-sonnet-/,
  opus: /^claude-opus-/,
  haiku: /^claude-haiku-/,
  "gpt-oss": /^gpt-oss-/,
};

/** `agy models` prints one "slug<TAB>label" per line (stderr carries progress text). */
export function parseModels(text) {
  const out = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(\S+)\t+(.+)$/.exec(line);
    // Slugs are lowercase words joined by hyphens ("gemini-4-hydrogen-high").
    if (!m || !SLUG_RE.test(m[1]) || !m[2].trim()) continue;
    out.push({ slug: m[1], label: m[2].trim() });
  }
  return out;
}

/** Family of a slug: tier suffix and "-thinking" removed. */
export function familyOf(slug) {
  return slug.replace(TIER_RE, "").replace(/-thinking$/, "");
}

export function tierOf(slug) {
  const m = TIER_RE.exec(slug);
  return m ? m[1] : null;
}

const LABEL_TIER_RE = /\((low|medium|high|xhigh|max)\)\s*$/i;

/** Map an agy display label to its cached slug. */
export function modelSlug(name, models = []) {
  if (typeof name !== "string" || !name) return null;
  if (SLUG_RE.test(name)) return name;
  return models.find((m) => m.label?.toLowerCase() === name.toLowerCase())?.slug || null;
}

/**
 * Prefer a reported slug, then the slug passed to agy, then a reported label, then agy's
 * current model. Use the cache to name a reported or current model by slug when known.
 * Display a tier only once and report a requested effort mismatch in the info lines.
 *   modelSource: "option" | "plugin" | "agy"; effortSource: "option" | "plugin"
 */
export function modelEffortLabel({ model = null, effort = null, requestedEffort = effort,
  agyModel = null, models = [], reported = null, modelSource = model ? "option" : "agy", effortSource = "option" } = {}, notes = null) {
  const reportedSlug = modelSlug(reported, models);
  const slug = reportedSlug || model || (reported ? null : modelSlug(agyModel, models));
  const recorded = slug ? null : reported || agyModel;
  const mark = { plugin: " (plugin default)", agy: " (agy's current model)" }[modelSource] || "";
  const name = slug ? slug + mark
    : recorded ? (modelSource === "agy" ? `agy's current model (${recorded})` : recorded + mark)
    : "agy's current model";
  const tier = slug ? tierOf(slug) : LABEL_TIER_RE.exec(recorded || "")?.[1]?.toLowerCase() || null;
  if (tier) {
    if (requestedEffort && requestedEffort !== tier) {
      const source = reportedSlug || (!model && reported) ? "agy reports" : "the model name carries";
      notes?.push(`effort ${requestedEffort} was requested, but ${source} the ${tier} tier`);
    }
    return `model ${name}`;
  }
  const usedEffort = effort || requestedEffort || (model && tierOf(model));
  const effortMark = effortSource === "plugin" && (effort || requestedEffort) ? " (plugin default)" : "";
  return `model ${name} · effort ${usedEffort || "default"}${effortMark}`;
}

/** Numeric version tuple found in a slug ("gemini-3.8-flash" -> [3, 8]). */
function versionOf(slug) {
  const m = /(\d+(?:[.-]\d+)*)/.exec(slug);
  return m ? m[1].split(/[.-]/).map(Number) : [];
}

function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d) return d;
  }
  return 0;
}

const TIER_PREFERENCE = ["medium", "high", "low", "xhigh", "max", null];

/**
 * Resolve user input into { model, effort, source }.
 *   model: value for --model (null = let agy use its default)
 *   effort: value for --effort (null = none)
 *   source: "default" | "exact" | "alias" | "passthrough"
 */
export function resolveModel(input, models = [], effort = null) {
  const eff = effort ? String(effort).toLowerCase() : null;
  if (eff && !EFFORTS.includes(eff)) throw new Error(`Unknown --effort "${effort}". Use one of: ${EFFORTS.join(", ")}.`);
  if (input == null || input === "") return { model: null, effort: eff, source: "default" };
  const raw = String(input).trim();
  if (!SLUG_RE.test(raw)) {
    const suggestion = modelSlug(raw, models);
    throw new Error(`${JSON.stringify(raw)} is not a model slug or family alias. ` +
      (suggestion ? `Use ${suggestion}. ` : "") + "See /agy:models for slugs.");
  }

  const exact = models.find((m) => m.slug === raw);
  if (exact) {
    // A tiered slug already fixes the effort. With an explicit --effort, switch to the
    // sibling with that tier, or to the family slug plus --effort.
    if (eff && tierOf(exact.slug)) {
      const fam = familyOf(exact.slug);
      const sibling = models.find((m) => familyOf(m.slug) === fam && tierOf(m.slug) === eff);
      if (sibling) return { model: sibling.slug, effort: null, source: "exact" };
      return { model: fam, effort: eff, source: "exact" };
    }
    return { model: exact.slug, effort: eff, source: "exact" };
  }

  const re = Object.hasOwn(ALIASES, raw) ? ALIASES[raw] : null;
  if (re) {
    const hits = models.filter((m) => re.test(m.slug));
    if (!hits.length) {
      const known = models.map((m) => m.slug).join(", ") || "(model list unavailable)";
      throw new Error(`No model for alias "${raw}" on this account. Available: ${known}. Run /agy:models to see them.`);
    }
    const families = [...new Set(hits.map((m) => familyOf(m.slug)))]
      .sort((a, b) => compareVersions(versionOf(b), versionOf(a)));
    const fam = families[0];
    const members = hits.filter((m) => familyOf(m.slug) === fam);
    if (eff) {
      const tiered = members.find((m) => tierOf(m.slug) === eff);
      if (tiered) return { model: tiered.slug, effort: null, source: "alias" };
      return { model: fam, effort: eff, source: "alias" };
    }
    for (const t of TIER_PREFERENCE) {
      const m = members.find((x) => tierOf(x.slug) === t);
      if (m) return { model: m.slug, effort: null, source: "alias" };
    }
    return { model: members[0].slug, effort: null, source: "alias" };
  }

  // Unknown here; agy validates it and lists the available models on failure.
  return { model: raw, effort: eff, source: "passthrough" };
}

/** Which alias (if any) names a slug, for display in /agy:models. */
export function aliasesFor(slug, models) {
  const names = [];
  for (const [alias, re] of Object.entries(ALIASES)) {
    if (!re.test(slug)) continue;
    try {
      const r = resolveModel(alias, models);
      if (r.model === slug) names.push(alias);
    } catch {}
  }
  return names;
}

function cacheFile() {
  return join(dataDir(), "models.json");
}

export function readModelCache() {
  return readJson(cacheFile(), null);
}

export function writeModelCache(entry) {
  ensureDir(dataDir());
  writeJson(cacheFile(), entry);
}

export function clearModelCache() {
  writeModelCache({ fingerprint: null, fetchedAt: null, models: [] });
}

/** True when a cache entry is usable for this agy binary. */
export function cacheIsFresh(entry, fingerprint, now = Date.now()) {
  return Boolean(entry && entry.fingerprint === fingerprint && Array.isArray(entry.models) && entry.models.length &&
    entry.fetchedAt && now - Date.parse(entry.fetchedAt) < CACHE_TTL_MS);
}

/**
 * Whether resolving needs the model list: aliases always do, and so does any explicit
 * model combined with --effort (to pick the right tier). A bare slug passes
 * straight through; agy validates it.
 */
export function needsModelList(input, effort = null) {
  if (!input) return false;
  const slug = String(input).trim();
  return SLUG_RE.test(slug) && (Object.hasOwn(ALIASES, slug) || Boolean(effort));
}
