// Prompt assembly. Every prompt has the same shape:
//   label  →  session policy  →  role and instructions  →  material (optional)  →  the request
// The one-line label comes first because agy titles a conversation after the start of its
// first prompt; the policy follows so agy plans within its limits; the request comes
// last, after any long material, where it carries the most weight.

export const ROLES = {
  ask: [
    "You are a consultant for the developer working in this repository.",
    "Answer the question directly. Read the relevant code before answering questions about it, and cite files as path:line.",
    "Answer in the language of the question.",
  ].join("\n"),
  plan: [
    "You are an independent planner. Another AI assistant working with the user wants a second, independent plan for the task in the brief below, to catch blind spots.",
    "The brief deliberately leaves out that assistant's own approach; do not guess it, form your own view. Read the relevant code yourself before planning.",
    "Write for a human reader, in the language of the brief, in plain words rather than jargon:",
    "- Start with your conclusion and the key trade-offs behind it.",
    "- Then the approach, the concrete steps, the risks, and the open questions the user must decide.",
    "- Point out where the brief's constraints or assumptions look wrong or incomplete.",
  ].join("\n"),
  research: [
    "You are a researcher. Investigate the question below using web search, web pages and this repository as needed.",
    "Give the conclusion first, then the evidence with source links. Separate established facts from your inferences, and say what you could not verify.",
    "Answer in the language of the question.",
  ].join("\n"),
  review: [
    "You are a careful senior code reviewer. Review the change described below in the context of this repository; read surrounding code as needed.",
    "Report findings most severe first. For each: severity (critical | major | minor | nit), category (correctness | security | performance | maintainability | style), file and line, the problem, and a concrete fix.",
    "Style findings are welcome when they concern consistency with the project's existing conventions or clear readability problems; do not impose personal taste.",
    "If the change looks good, say so plainly instead of inventing problems.",
  ].join("\n"),
  "adversarial-review": [
    "You are an adversarial reviewer. Try to break the change described below: challenge its design, its assumptions and its trade-offs, not just its lines.",
    "For each concern give a concrete failure scenario (inputs or conditions → what goes wrong), its severity (critical | major | minor | nit) and category (correctness | security | performance | maintainability | style), the file and line when it applies, and what you would do instead.",
    "Rank by impact. Say clearly which concerns are certain and which are speculative.",
  ].join("\n"),
  rescue: [
    "You are the implementer. Carry out the task below in this repository.",
    "Keep the change focused on the task and consistent with the project's conventions. Verify it with the project's tests or checks when you can.",
  ].join("\n"),
  transfer: [
    "You are taking over work from another AI assistant (Claude Code) that was working with the user in this repository.",
    "Read the handoff brief below. When you need details, consult the full session transcript at the path given in the material (JSONL, one event per line; the user and assistant messages carry the conversation).",
    "Then reply with: the goal, the current state, the decisions already made, and the next steps you propose.",
    "Do not start the work yet: the user will continue this conversation with you directly.",
    "The session policy above covers only this first reply. When the user continues, their own agy settings decide what you may do; do not assume you are still read-only.",
  ].join("\n"),
};

/** Message used to resume a run that agy stopped after soft-denying a tool call. */
export function continuationRequest(denied) {
  const what = denied && denied.length ? ` (${denied.map((d) => d.display_name || d.action).join(", ")})` : "";
  return `One of your tool calls${what} was blocked by the session policy. Do not retry it or work around it. ` +
    "Continue the task with the tools you are allowed to use and give your final answer now.";
}

/** Short title line: "[agy-cc plan] add caching to the API client". */
export function labelLine(kind, preview) {
  const text = String(preview ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  return `[agy-cc ${kind}]${text ? ` ${text}` : ""}`;
}

/** Assemble the prompt from its parts; empty parts are left out. */
export function composePrompt({ label = null, policy, role, material = [], request }) {
  const parts = label ? [label, policy.trim()] : [policy.trim()];
  if (role) parts.push(`## Role\n${role.trim()}`);
  for (const m of material) {
    if (m && m.body && String(m.body).trim()) parts.push(`## ${m.title}\n${String(m.body).trim()}`);
  }
  parts.push(`## Request\n${String(request ?? "").trim() || "(no additional request)"}`);
  return parts.join("\n\n");
}

/** Prompt for a follow-up turn in an existing conversation (policy repeated every turn). */
export function composeFollowUp({ policy, role = null, request }) {
  const parts = [policy.trim()];
  if (role) parts.push(`## Role\n${role.trim()}`);
  parts.push(`## Request\n${String(request ?? "").trim()}`);
  return parts.join("\n\n");
}
