// Turning a finished run into the text Claude shows the user.

const SEVERITY_ORDER = { critical: 0, major: 1, minor: 2, nit: 3 };

/** Markdown for a structured review (see schemas/review.schema.json). */
export function renderReview(data) {
  if (!data || typeof data !== "object" || !Array.isArray(data.findings)) return null;
  const lines = [];
  if (data.verdict) lines.push(`**Verdict:** ${data.verdict}`);
  if (data.summary) lines.push("", data.summary.trim());
  const findings = [...data.findings].sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9));
  if (!findings.length) {
    lines.push("", "No findings.");
    return lines.join("\n");
  }
  lines.push("", "### Findings");
  for (const f of findings) {
    const where = f.file ? ` (\`${f.file}${f.line ? `:${f.line}` : ""}\`)` : "";
    lines.push("", `- **[${f.severity || "?"} · ${f.category || "?"}] ${f.title || "(untitled)"}**${where}`);
    if (f.detail) lines.push(`  ${String(f.detail).trim().replace(/\n/g, "\n  ")}`);
    if (f.suggestion) lines.push(`  *Fix:* ${String(f.suggestion).trim().replace(/\n/g, "\n  ")}`);
  }
  return lines.join("\n");
}

/** Pull a structured payload out of a result: structured_output, else JSON in the response. */
export function structuredFrom(result) {
  if (!result) return null;
  if (result.structured_output && typeof result.structured_output === "object") return result.structured_output;
  const text = String(result.response || "").trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(text);
  try { return JSON.parse(fenced ? fenced[1] : text); } catch { return null; }
}

/**
 * Footer with the facts Claude and the user need: model and effort, level, ids, denials, changes.
 * @param {object} r  { modelEffort, level, conversationId, jobId, denied, changes, continued, timedOut, status, notes }
 *                    `modelEffort` is the "model … · effort …" text from modelEffortLabel.
 */
export function renderFooter(r) {
  const lines = [];
  const facts = [
    r.modelEffort || null,
    r.level ? `level ${r.level}` : null,
    r.conversationId ? `conversation ${r.conversationId}` : null,
    r.jobId ? `job ${r.jobId}` : null,
  ].filter(Boolean);
  if (facts.length) lines.push(`[agy] ${facts.join(" · ")}`);
  if (r.status && r.status !== "SUCCESS") lines.push(`[agy] status: ${r.status}`);
  if (r.timedOut) lines.push("[agy] the run hit its time limit (--timeout); the answer above may be incomplete");
  if (r.denied && r.denied.length) lines.push(`[agy] blocked by policy: ${r.denied.map((d) => d.display_name || d.action).join(", ")}`);
  if (r.continued) lines.push("[agy] agy stopped after a blocked tool call; the plugin resumed the conversation once to get the final answer");
  if (r.changes === null) {
    lines.push("[agy] could not check the workspace for changes (not a git repository, or git failed)");
  } else if (r.changes) {
    const warn = r.level === "read" ? " (UNEXPECTED for a read-only run)" : "";
    const { files, headMoved } = r.changes;
    if (headMoved) {
      const { from, to, newCommits } = headMoved;
      const commits = newCommits == null ? "" : ` (${newCommits} new commit${newCommits === 1 ? "" : "s"})`;
      lines.push(`[agy] HEAD moved during the run: ${from?.slice(0, 8) || "(unborn)"} → ${to?.slice(0, 8) || "(unborn)"}${commits}${warn}`);
    }
    if (files.length) {
      const shown = files.slice(0, 20).join(", ");
      lines.push(`[agy] files changed during the run${warn}: ${shown}${files.length > 20 ? ` (+${files.length - 20} more)` : ""}`);
    }
  }
  for (const n of r.notes || []) lines.push(`[agy] ${n}`);
  return lines.join("\n");
}
