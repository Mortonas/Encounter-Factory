import { EVENT_RULES, executionRules, type CombatEvent, type CombatPlanV2, type FlowCommand, type FlowNode, type Guard } from "./schema.js";

/**
 * Frozen historical pre-Batch-8 CombatPlanV2 renderer for deterministic A/B
 * structural comparison against current Batch-8 four-stage cards.
 *
 * Exact provenance:
 * - Git commit: 2eba9c9160e504d77127d8da98cf7a48ec644ee4 (feat/motives-social-fallback-batch7)
 * - Source files: server/combat/flowPresentation.ts, server/combat/presentation.ts
 */
export const HISTORICAL_BASELINE_PROVENANCE = {
  variant_id: "pre_batch8_inlined_v2" as const,
  source_commit: "2eba9c9160e504d77127d8da98cf7a48ec644ee4",
  source_branch_at_capture: "feat/motives-social-fallback-batch7",
  source_files: ["server/combat/flowPresentation.ts", "server/combat/presentation.ts"],
  description:
    "Pre-Batch-8 inlined CombatPlanV2 cards: leads with Applies when and Enemy goal/directive, renders flat inline slot lines without four-stage headings or centralized Shared rules.",
};

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

const markdownText = (s: string) =>
  escapeHtml(s).replace(/([\\`*_[\]{}|])/g, "\\$1").replace(/\r?\n/g, " ");

const preBatch8LineLabel =
  /^(Start when|Preparation cost|Tell at initiation|Original tell \(do not repeat\)|If pending, due|Resolve once|Intercept|Block preparation|Cancel pending|Unavailable before preparation|If invalid when due|Success|Failure):/;

function preBatch8InstructionLine(line: string, markdown: boolean): string {
  const label = preBatch8LineLabel.exec(line)?.[0];
  const escape = markdown ? markdownText : escapeHtml;
  return label
    ? `${markdown ? `**${escape(label)}**` : `<strong>${escape(label)}</strong>`}${escape(line.slice(label.length))}`
    : escape(line);
}

function preBatch8ResolutionText(r: CombatPlanV2["bindings"][number]["mechanics"]["resolution"], lines = false): string {
  const separator = lines ? "\n" : " ";
  return `${r.kind}${r.roll ? `: ${r.roll}` : " (explicit prepared rule)"}${r.attack_bonus !== null ? `; attack bonus ${r.attack_bonus}` : ""}${r.dc !== null ? `; DC ${r.dc}` : ""}${r.ac !== null ? `; AC ${r.ac}` : r.kind === "attack" ? "; against target's current AC" : ""}${r.hp !== null ? `; object HP ${r.hp}` : ""}${r.damage ? `; damage ${r.damage}` : ""}. Completion: ${r.completion === "at_zero_hp" ? "only at zero object HP; damage alone does not destroy" : "on success"}.${separator}Success: ${r.success}${separator}Failure: ${r.failure}`;
}

function preparedFields(plan: CombatPlanV2): [string, string][] {
  return plan.bindings.map(({ source, mechanics }) => [
    `Prepared rule: ${mechanics.name}`,
    `${source.owner}/${source.rule}. Target: ${mechanics.target}. Requires: ${mechanics.prerequisites.join("; ")}. Cost: ${mechanics.amount} ${mechanics.resource.replace(/_/g, " ")}. ${preBatch8ResolutionText(mechanics.resolution)}`,
  ]);
}

function guardText(guard: Guard, plan: CombatPlanV2): string {
  const facts = guard.facts.map(fact => {
    const description = plan.observations.find(entry => entry.id === fact.fact)?.description ?? fact.fact;
    if (fact.equals) return description;
    const unavailable = /^([\w '-]+) cannot act$/.exec(description);
    return unavailable ? `${unavailable[1]} can act` : `Not (${description})`;
  });
  const events = guard.events.map(event =>
    `${plan.events.find(entry => entry.id === event.event)?.name ?? event.event}: ${event.status.replace(/_/g, " ")}`);
  return [...facts, ...events].join("; ") || "No additional condition";
}

function openingFields(plan: CombatPlanV2): [string, string][] {
  const fields: [string, string][] = [
    ["Opening", plan.opening], ["Enemy objective", plan.enemy_objective], ["Starting positions", plan.starting_positions],
  ];
  for (const objective of plan.objectives) fields.push([`Objective: ${objective.name}`, objective.mechanics]);
  const counter = plan.objective_counter;
  if (counter) fields.push(["Visible counter", `${counter.name} (0\u2013${counter.maximum}): ${counter.rule}`]);
  return fields;
}

function boundMechanics({ source }: FlowCommand, plan: CombatPlanV2) {
  return source && plan.bindings.find(binding => binding.source.kind === source.kind &&
    binding.source.owner === source.owner && binding.source.rule === source.rule)?.mechanics;
}

function preBatch8CardCommand(c: FlowCommand, plan: CombatPlanV2, mechanics = false): string {
  const source = boundMechanics(c, plan);
  const timing =
    c.window.at === "on_turn" ? `${c.window.actor}'s turn` : `${c.window.at.replace(/_/g, " ")} (${c.window.actor})`;
  const condition = c.when.facts.length || c.when.events.length ? ` If ${guardText(c.when, plan)}.` : "";
  return `${c.actor}: ${c.ability} (${c.amount} ${c.resource.replace(/_/g, " ")}, ${timing}${c.window.trigger ? `: ${c.window.trigger}` : ""}, priority ${c.priority}).${condition}${source ? (mechanics ? `\nTarget: ${source.target}. Requires: ${source.prerequisites.join("; ")}.\n${preBatch8ResolutionText(source.resolution, true)}` : ` Rule: ${source.name}.`) : ""}`;
}

function preBatch8CommandText(c: FlowCommand, plan: CombatPlanV2, expanded = false): string {
  const source = boundMechanics(c, plan);
  const mechanics =
    expanded && source
      ? ` Target: ${source.target}. Requires: ${source.prerequisites.join("; ")}. ${preBatch8ResolutionText(source.resolution)}`
      : source
        ? ` Rule: ${source.name}.`
        : "";
  return `${c.actor}: ${c.ability}; ${c.amount} ${c.resource.replace(/_/g, " ")}; ${c.window.at.replace(/_/g, " ")}${c.window.trigger ? `: ${c.window.trigger}` : ""}; priority ${c.priority}.${c.when.facts.length || c.when.events.length ? ` When: ${guardText(c.when, plan)}.` : ""}${mechanics}`;
}

function preBatch8EventFields(e: CombatEvent, plan: CombatPlanV2): [string, string][] {
  return [
    ["Event / manual record", `${e.name} [${e.id}], slot ${e.slot}: \u2610 not started \u2610 pending \u2610 cancelled \u2610 resolved \u2610 unavailable. Note initiation and due turn; keep this record across cards.`],
    ["Initiate once", `${e.initiation.instruction} Only when: ${guardText(e.when, plan)}. Window: ${e.initiation.window.at.replace(/_/g, " ")} (${e.initiation.window.actor}). ${e.initiation.command ? `Initiation cost: ${preBatch8CommandText(e.initiation.command, plan, true)}` : `No initiation cost: ${e.initiation.no_cost_reason}`} Only completed initiation makes this pending; applicability or card selection never does.`],
    ["Tell / due", `Tell at initiation: ${e.tell} Due: ${e.due.after.replace(/_/g, " ")}; ${e.due.window.at.replace(/_/g, " ")} (${e.due.window.actor})${e.due.window.trigger ? `: ${e.due.window.trigger}` : ""}. ${e.major_consequence ? "Give a full response cycle." : "Use the stated response opportunity."}`],
    ["Execute / resolve once", `${preBatch8CommandText(e.execution, plan, true)} A failed roll resolves this attempt with its failure result; never repeat it automatically.`],
    ["Intercept / cancellation scope", `${e.intercept} ${e.cancellations.map(c => `${c.scope.replace(/_/g, " ")} when ${guardText(c.when, plan)}: ${c.reason}`).join(" ")} Never erase resolved effects; a reversal requires its own prepared rule.`],
    ["Invalid at due window", "Cancel the pending attempt if availability, prerequisites or remaining resources fail. No silent delay. Use only legal fallback; no new attempt or restored resource."],
  ];
}

function preBatch8DueText(e: CombatEvent): string {
  const timing =
    e.due.after === "next_actor_turn"
      ? `next ${e.due.window.actor} turn`
      : e.due.after === "next_round"
        ? "next round"
        : "same window";
  return `${timing}; ${e.due.window.at.replace(/_/g, " ")} (${e.due.window.actor})${e.due.window.trigger ? `: ${e.due.window.trigger}` : ""}`;
}

function preBatch8InvitationFor(eventId: string, plan: CombatPlanV2) {
  for (const r of plan.rounds) {
    const node = [r.primary, ...r.overrides.map(o => o.node)].find(n => n.initiates.includes(eventId));
    if (node) return { round: r.round, node };
  }
  return undefined;
}

function preBatch8CompactEvent(
  e: CombatEvent,
  plan: CombatPlanV2,
  invitation: NonNullable<ReturnType<typeof preBatch8InvitationFor>>,
  startsHere: boolean
): string {
  const startGuard = guardText(invitation.node.when, plan);
  const eventGuard = guardText(e.when, plan);
  const prepare = startsHere
    ? `Prepare once if not started (Round ${invitation.round}; ${invitation.node.applies_when}${startGuard === "No additional condition" ? "" : `; ${startGuard}`}): ${e.initiation.instruction}\nStart when: ${eventGuard}.\nPreparation cost: ${e.initiation.command ? preBatch8CardCommand(e.initiation.command, plan, true) : `None: ${e.initiation.no_cost_reason}. Window: ${e.initiation.window.at.replace(/_/g, " ")} (${e.initiation.window.actor})${e.initiation.window.trigger ? `: ${e.initiation.window.trigger}` : ""}.`}`
    : "Carry-over only: if pending, use recorded initiation; do not prepare again.";
  const scopes = {
    prevent_initiation: "Block preparation",
    cancel_pending: "Cancel pending",
    disable_before_initiation: "Unavailable before preparation",
  };
  return [
    `${e.name} [${e.id}].\n${prepare}`,
    `${startsHere ? "Tell at initiation" : "Original tell (do not repeat)"}: ${e.tell}`,
    `If pending, due: ${preBatch8DueText(e)}${startsHere ? "" : " from recorded initiation"}. ${e.major_consequence ? "Full response cycle." : "Use the stated response opportunity."}`,
    `Resolve once: ${preBatch8CardCommand(e.execution, plan, true)}`,
    `Intercept: ${e.intercept}`,
    ...e.cancellations.map(c => `${scopes[c.scope]}: ${guardText(c.when, plan)}. ${c.reason}`),
    "If invalid when due: cancel; use legal fallback. Cancelled, resolved or unavailable: never execute again.",
  ].join("\n");
}

function preBatch8InlineSlotFields(
  plan: CombatPlanV2,
  round: number,
  context: Guard = { facts: [], events: [] }
): [string, string][] {
  const bySlot = new Map<number, string[]>();
  for (const event of plan.events) {
    const invitation = preBatch8InvitationFor(event.id, plan);
    if (!invitation || invitation.round > round) continue;
    const startsHere = invitation.round === round;
    if (!startsHere && context.events.some(e => e.event === event.id && e.status !== "pending")) continue;
    const rule = preBatch8CompactEvent(event, plan, invitation, startsHere);
    const entries = bySlot.get(event.slot) ?? [];
    entries.push(rule);
    bySlot.set(event.slot, entries);
  }
  return [...bySlot.entries()]
    .sort(([a], [b]) => a - b)
    .map(([slot, entries]) => [`Slot ${slot} conditional event mechanics`, entries.join("\n\n")]);
}

function preBatch8Destination(id: string, plan: CombatPlanV2): string {
  const terminal = plan.terminals.find(t => t.id === id);
  if (terminal) return `End: ${terminal.condition} (see exits)`;
  for (const r of plan.rounds) {
    const node = [r.primary, ...r.overrides.map(o => o.node)].find(n => n.id === id);
    if (node) return `Round ${r.round}${node === r.primary ? "" : ` when ${node.applies_when}`}`;
  }
  return "Beyond planned rounds";
}

export function preBatch8FlowNodeFields(n: FlowNode, plan: CombatPlanV2): [string, string][] {
  const primaryRound = plan.rounds.find(r => r.primary.id === n.id);
  const inline = primaryRound ? preBatch8InlineSlotFields(plan, primaryRound.round, n.when) : [];
  return [
    ["Applies when", `${n.applies_when}.${n.when.facts.length || n.when.events.length ? ` ${guardText(n.when, plan)}.` : ""}`],
    ["Enemy goal / directive", `${n.goal} \u2014 ${n.directive}\n${n.commands.map(c => preBatch8CardCommand(c, plan)).join("\n") || "Use the authored event initiation."}`],
    ...(inline.length
      ? inline
      : [
          [
            "Initiation / tell / intercept",
            n.initiates
              .map(id => {
                const e = plan.events.find(v => v.id === id);
                return e
                  ? `Initiate ${e.name} once: ${e.initiation.instruction} ${e.initiation.command ? preBatch8CommandText(e.initiation.command, plan) : e.initiation.no_cost_reason} Tell: ${e.tell} Due: ${e.due.after.replace(/_/g, " ")} (${e.due.window.actor}). ${e.cancellations.map(c => `${c.scope.replace(/_/g, " ")}: ${guardText(c.when, plan)}.`).join(" ")} Resolve using the visible event rule.`
                  : id;
              })
              .join(" ") || "Check pending records and independent cancellation rules.",
          ] as [string, string],
        ]),
    ["Transition / exit", n.transitions.map(t => `${t.condition} \u2192 ${preBatch8Destination(t.target, plan)}`).join("; ")],
    ["Fallback", `${n.fallback_commands.map(c => preBatch8CardCommand(c, plan)).join("\n") || "No additional instruction."} Remaining resources only; committed commands stand.`],
  ];
}

export function preBatch8OverrideSummary(n: FlowNode, plan: CombatPlanV2): string {
  return `${n.directive} ${n.commands.map(c => preBatch8CardCommand(c, plan)).join(" ")}${n.initiates.length ? ` Prepare once: ${n.initiates.map(id => plan.events.find(e => e.id === id)?.name ?? id).join(", ")}; follow its visible event rule.` : ""}`;
}

function preBatch8TerminalFields(plan: CombatPlanV2): [string, string][] {
  const terminals: [string, string][] = plan.terminals.map(t => [
    `Exit ${t.id}`,
    `${t.condition}. ${guardText(t.when, plan)} \u2192 ${t.outcome}`,
  ]);
  return [
    ...terminals,
    ["Beyond planned rounds", plan.continuing_combat],
    ["Continuing commands", plan.continuing_commands.map(c => preBatch8CommandText(c, plan)).join(" ")],
    ["Pending beyond horizon", "Keep original event records, cancellations and due windows; no restarted attempts or restored actions."],
    ...preBatch8InlineSlotFields(plan, plan.rounds.length + 1),
  ];
}

function preBatch8FieldsMarkdown(fields: [string, string][], lines = false): string {
  return fields
    .map(
      ([label, value]) =>
        `- **${markdownText(label)}:** ${lines ? value.split("\n").map(line => preBatch8InstructionLine(line, true)).join("  \n  ") : markdownText(value)}`
    )
    .join("\n");
}

function preBatch8FieldsHtml(fields: [string, string][], lines = false): string {
  const renderLines = (value: string) => value.split("\n").map(line => preBatch8InstructionLine(line, false)).join("<br>\n");
  return `<dl>${fields
    .map(([label, value]) => {
      const conditionalEvents = lines && /^Slot \d+ conditional event mechanics$/.test(label);
      const body = conditionalEvents
        ? value.split("\n\n").map(event => `<p>${renderLines(event)}</p>`).join("\n\n")
        : lines
          ? renderLines(value)
          : escapeHtml(value);
      return `<dt><strong>${escapeHtml(label)}</strong></dt><dd>${body}</dd>`;
    })
    .join("")}</dl>`;
}

export function renderPreBatch8CombatCardsMarkdown(plan: CombatPlanV2): string {
  const allEventFields = [...plan.events.flatMap(e => preBatch8EventFields(e, plan)), ...preparedFields(plan)];
  const manualRecords = allEventFields.filter(([label]) => label === "Event / manual record");
  const referenceFields = allEventFields.filter(([label]) => label !== "Event / manual record");
  const term = preBatch8TerminalFields(plan);
  const exitFields = term.filter(([label]) => label.startsWith("Exit "));
  const continuingFields = term.filter(([label]) => !label.startsWith("Exit "));

  const blocks = [
    "## Combat Round Cards",
    preBatch8FieldsMarkdown(openingFields(plan)),
    "### Execution order",
    ...executionRules(plan).map((s, i) => `${i + 1}. ${s}`),
    "### Event rules and manual records",
    ...EVENT_RULES.map(s => `- ${markdownText(s)}`),
    preBatch8FieldsMarkdown(manualRecords),
    `<details>\n<summary>Complete event rules and prepared mechanics</summary>\n\n${preBatch8FieldsMarkdown(referenceFields)}\n\n</details>`,
    "### End the fight when",
    preBatch8FieldsMarkdown(exitFields),
  ];

  for (const round of plan.rounds) {
    blocks.push(`### Round ${round.round}`, preBatch8FieldsMarkdown(preBatch8FlowNodeFields(round.primary, plan), true));
    for (const override of [...round.overrides].sort((a, b) => a.priority - b.priority)) {
      const heading = `Override ${override.priority}: ${markdownText(override.node.applies_when)}`;
      const expandedNode = `${preBatch8FieldsMarkdown(preBatch8FlowNodeFields(override.node, plan), true)}\n- **Mechanical details:** ${markdownText(override.node.details)}`;
      blocks.push(
        `<details>\n<summary>${heading} \u2014 ${markdownText(preBatch8OverrideSummary(override.node, plan))}</summary>\n\n${expandedNode}\n\n</details>`
      );
    }
  }
  blocks.push("### Continuing combat", preBatch8FieldsMarkdown(continuingFields, true));
  return blocks.join("\n\n");
}

export function renderPreBatch8CombatCardsHtml(plan: CombatPlanV2): string {
  const allEventFields = [...plan.events.flatMap(e => preBatch8EventFields(e, plan)), ...preparedFields(plan)];
  const manualRecords = allEventFields.filter(([label]) => label === "Event / manual record");
  const referenceFields = allEventFields.filter(([label]) => label !== "Event / manual record");
  const term = preBatch8TerminalFields(plan);
  const exitFields = term.filter(([label]) => label.startsWith("Exit "));
  const continuingFields = term.filter(([label]) => !label.startsWith("Exit "));

  return `<section data-combat-cards="1"><h2>Combat Round Cards</h2>${preBatch8FieldsHtml(openingFields(plan))}
<h3>Execution order</h3><ol>${executionRules(plan).map(p => `<li>${escapeHtml(p)}</li>`).join("")}</ol>
<h3>Event rules and manual records</h3><ul>${EVENT_RULES.map(s => `<li>${escapeHtml(s)}</li>`).join("")}</ul>${preBatch8FieldsHtml(manualRecords)}<details><summary>Complete event rules and prepared mechanics</summary>${preBatch8FieldsHtml(referenceFields)}</details>
<h3>End the fight when</h3>${preBatch8FieldsHtml(exitFields)}
${plan.rounds.map(r => `<article><h3>Round ${r.round}</h3>${preBatch8FieldsHtml(preBatch8FlowNodeFields(r.primary, plan), true)}${[...r.overrides].sort((a, b) => a.priority - b.priority).map(o => `<details><summary>Override ${o.priority}: ${escapeHtml(o.node.applies_when)} \u2014 ${escapeHtml(preBatch8OverrideSummary(o.node, plan))}</summary>${preBatch8FieldsHtml(preBatch8FlowNodeFields(o.node, plan), true)}<p>${escapeHtml(o.node.details)}</p></details>`).join("")}</article>`).join("")}<h3>Continuing combat</h3>${preBatch8FieldsHtml(continuingFields, true)}</section>`;
}
