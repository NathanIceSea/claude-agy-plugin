import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLES, composeFollowUp, composePrompt, continuationRequest } from "../plugins/agy/scripts/lib/prompts.mjs";
import { renderFooter, renderReview, structuredFrom } from "../plugins/agy/scripts/lib/render.mjs";

test("prompt order: policy, role, material, request", () => {
  const p = composePrompt({ policy: "SESSION POLICY: x", role: ROLES.plan, material: [{ title: "Problem brief", body: "B" }, { title: "Empty", body: "  " }], request: "Write the plan." });
  const iPolicy = p.indexOf("SESSION POLICY");
  const iRole = p.indexOf("## Role");
  const iBrief = p.indexOf("## Problem brief");
  const iReq = p.indexOf("## Request");
  assert.ok(iPolicy === 0 && iPolicy < iRole && iRole < iBrief && iBrief < iReq);
  assert.doesNotMatch(p, /## Empty/);
  assert.ok(p.trimEnd().endsWith("Write the plan."));
});

test("follow-up turns repeat the policy", () => {
  const p = composeFollowUp({ policy: "SESSION POLICY: y", request: "And the tests?" });
  assert.match(p, /^SESSION POLICY: y\n\n## Request\nAnd the tests\?$/);
});

test("continuation request names the blocked actions", () => {
  assert.match(continuationRequest([{ action: "command", display_name: "Bash" }]), /\(Bash\) was blocked/);
  assert.match(continuationRequest([]), /One of your tool calls was blocked/);
});

test("every run kind has a role", () => {
  for (const k of ["ask", "plan", "research", "review", "adversarial-review", "rescue", "transfer"]) assert.ok(ROLES[k], k);
  assert.match(ROLES.review, /style/i);
});

test("renderReview orders by severity and shows category and location", () => {
  const md = renderReview({ summary: "S.", verdict: "needs-changes", findings: [
    { severity: "nit", category: "style", title: "Naming", detail: "d1" },
    { severity: "critical", category: "correctness", file: "a.js", line: 4, title: "Bug", detail: "d2", suggestion: "fix" },
  ] });
  assert.ok(md.indexOf("Bug") < md.indexOf("Naming"));
  assert.match(md, /\[critical · correctness\] Bug\*\* \(`a\.js:4`\)/);
  assert.match(md, /\*Fix:\* fix/);
  assert.match(md, /\*\*Verdict:\*\* needs-changes/);
  assert.equal(renderReview({ summary: "x" }), null);
  assert.match(renderReview({ summary: "fine", verdict: "approve", findings: [] }), /No findings\./);
});

test("structuredFrom: structured_output, then JSON (fenced or not) in the response", () => {
  assert.deepEqual(structuredFrom({ structured_output: { a: 1 } }), { a: 1 });
  assert.deepEqual(structuredFrom({ response: "```json\n{\"a\":2}\n```" }), { a: 2 });
  assert.deepEqual(structuredFrom({ response: "{\"a\":3}" }), { a: 3 });
  assert.equal(structuredFrom({ response: "plain text" }), null);
});

test("footer lines", () => {
  const f = renderFooter({ modelEffort: "model m · effort high", level: "read", conversationId: "c", jobId: "j", denied: [{ action: "command", display_name: "Bash" }],
    changes: { files: ["a.js"], headMoved: null }, continued: true, timedOut: true, status: "SUCCESS", notes: ["n1"] });
  assert.match(f, /^\[agy\] model m · effort high · level read · conversation c · job j/);
  assert.match(f, /blocked by policy: Bash/);
  assert.match(f, /\(UNEXPECTED for a read-only run\): a\.js/);
  assert.match(f, /time limit/);
  assert.match(f, /resumed the conversation once/);
  assert.match(f, /\[agy\] n1/);
  assert.doesNotMatch(renderFooter({ level: "write", changes: { files: ["a.js"], headMoved: null } }), /UNEXPECTED/);
});

test("HEAD movement and changed paths are flagged for read jobs", () => {
  const changes = { files: ["file.txt"], headMoved: { from: "abcdef123456", to: "0123456789ab", newCommits: 2 } };
  const text = renderFooter({ level: "read", changes });
  assert.match(text, /HEAD moved during the run: abcdef12 → 01234567 \(2 new commits\) \(UNEXPECTED/);
  assert.match(text, /files changed during the run \(UNEXPECTED[^\n]+file\.txt/);
  changes.headMoved.newCommits = null;
  assert.doesNotMatch(renderFooter({ level: "write", changes }), /new commits|UNEXPECTED/);
});
