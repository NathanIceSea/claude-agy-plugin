// Models: parse `agy models`, cache the list, and resolve aliases / labels / slugs into
// what `--model` and `--effort` should receive. Nothing here hardcodes a model name;
// the lineup changes often and differs per account.
import { join } from "node:path";
import { dataDir, ensureDir, readJson, writeJson } from "./paths.mjs";

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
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
    const m = /^(\S+)\s+(.+)$/.exec(line);
    // Slugs are lowercase words joined by hyphens ("gemini-4-hydrogen-high").
    if (!m || !/^[a-z0-9][a-z0-9.]*(?:-[a-z0-9.]+)+$/.test(m[1])) continue;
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

/**
 * "model … · effort …" for a run. `model` is the slug passed to agy (or reported by it);
 * without one agy uses its current model, named when agy's settings record it. A tiered
 * slug or label ("…-high", "… (High)") fixes the effort when --effort is not given.
 */
export function modelEffortLabel({ model = null, effort = null, agyModel = null } = {}) {
  const name = model || (agyModel ? `agy's current model (${agyModel})` : "agy's current model");
  const tier = model ? tierOf(model) : LABEL_TIER_RE.exec(agyModel || "")?.[1]?.toLowerCase() || null;
  return `model ${name} · effort ${effort || tier || "default"}`;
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
 * Resolve user input into { model, effort, label, source }.
 *   model: value for --model (null = let agy use its default)
 *   effort: value for --effort (null = none)
 *   source: "default" | "exact" | "alias" | "passthrough"
 */
export function resolveModel(input, models = [], effort = null) {
  const eff = effort ? String(effort).toLowerCase() : null;
  if (eff && !EFFORTS.includes(eff)) throw new Error(`Unknown --effort "${effort}". Use one of: ${EFFORTS.join(", ")}.`);
  if (!input || !String(input).trim()) return { model: null, effort: eff, label: null, source: "default" };
  const raw = String(input).trim();
  const low = raw.toLowerCase();

  const exact = models.find((m) => m.slug.toLowerCase() === low || m.label.toLowerCase() === low);
  if (exact) {
    // A tiered slug already fixes the effort. With an explicit --effort, switch to the
    // sibling with that tier, or to the family slug plus --effort.
    if (eff && tierOf(exact.slug)) {
      const fam = familyOf(exact.slug);
      const sibling = models.find((m) => familyOf(m.slug) === fam && tierOf(m.slug) === eff);
      if (sibling) return { model: sibling.slug, effort: null, label: sibling.label, source: "exact" };
      return { model: fam, effort: eff, label: `${fam} (${eff})`, source: "exact" };
    }
    return { model: exact.slug, effort: eff, label: exact.label, source: "exact" };
  }

  const re = ALIASES[low];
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
      if (tiered) return { model: tiered.slug, effort: null, label: tiered.label, source: "alias" };
      return { model: fam, effort: eff, label: `${fam} (${eff})`, source: "alias" };
    }
    for (const t of TIER_PREFERENCE) {
      const m = members.find((x) => tierOf(x.slug) === t);
      if (m) return { model: m.slug, effort: null, label: m.label, source: "alias" };
    }
    return { model: members[0].slug, effort: null, label: members[0].label, source: "alias" };
  }

  // Unknown here; agy validates it and lists the available models on failure.
  return { model: raw, effort: eff, label: raw, source: "passthrough" };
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
 * model combined with --effort (to pick the right tier). A bare slug or label passes
 * straight through; agy validates it.
 */
export function needsModelList(input, effort = null) {
  if (!input) return false;
  const low = String(input).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(ALIASES, low) || Boolean(effort);
}
