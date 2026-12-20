import { z } from "zod";
import type { CombatPlanV2, FlowNode } from "./contracts.js";
import { nodeFields, renderCombatCardsHtml, renderCombatCardsMarkdown } from "./presentation.js";
import { NotRunEvidenceSlotSchema, sha256Canonical } from "./evaluationWorksheet.js";
import {
  HISTORICAL_BASELINE_PROVENANCE,
  preBatch8FlowNodeFields,
  preBatch8OverrideSummary,
  renderPreBatch8CombatCardsHtml,
  renderPreBatch8CombatCardsMarkdown,
} from "./preBatch8BaselineRenderer.js";

export {
  HISTORICAL_BASELINE_PROVENANCE,
  preBatch8FlowNodeFields,
  renderPreBatch8CombatCardsHtml,
  renderPreBatch8CombatCardsMarkdown,
};

export const CURRENT_PRESENTATION_PROVENANCE = {
  variant_id: "batch8_four_stage_v2" as const,
  introduced_commit: "2f90647af209f693f2875eae7c3888489d01189b",
  merged_commit: "b8b5a848a17ea6e0da6a1afd00551bc2c265e6fc",
  source_files: ["server/combat/flowPresentation.ts", "server/combat/presentation.ts"],
  description:
    "Batch-8 simplified CombatPlanV2 cards: leads with Immediate intent & cost, organizes inline events into Preparation / Warning / Due action / Interruption, and centralizes lifecycle boilerplate under Shared rules.",
};

const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

export const VariantStructuralMetricsSchema = z.object({
  variant_id: z.enum(["pre_batch8_inlined_v2", "batch8_four_stage_v2"]),
  leading_primary_field_label: z.string(),
  has_four_stage_event_headings: z.boolean(),
  has_centralized_shared_rules: z.boolean(),
  repeated_invalid_due_boilerplate_count: z.number().int().nonnegative(),
  primary_card_word_counts: z.array(z.object({ round: z.number().int(), words: z.number().int() })),
  override_summary_word_counts: z.array(z.object({ round: z.number().int(), priority: z.number().int(), words: z.number().int() })),
  markdown_word_count: z.number().int().nonnegative(),
  markdown_char_count: z.number().int().nonnegative(),
  html_char_count: z.number().int().nonnegative(),
});

export const RulePreservationCheckSchema = z.object({
  check_id: z.string(),
  description: z.string(),
  present_in_pre_batch8_md: z.boolean(),
  present_in_pre_batch8_html: z.boolean(),
  present_in_batch8_md: z.boolean(),
  present_in_batch8_html: z.boolean(),
  parity_passed: z.boolean(),
});

const protocolSlots = ["S01", "S02", "S03", "S04", "S05"].map((session_id, index) => ({
  session_id,
  presentation_order: index % 2 === 0 ? "pre_batch8_then_batch8" : "batch8_then_pre_batch8",
  mode: "path_review",
  status: "NOT_RUN",
}));

export const CardComparisonReportSchema = z.object({
  version: z.literal(1),
  encounter_id: z.string(),
  plan_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  fixture_provenance: z.enum(["synthetic_fixture", "existing_generated_output"]),
  fixture_provenance_note: z.string(),
  baseline_provenance: z.object({
    variant_id: z.literal("pre_batch8_inlined_v2"),
    source_commit: z.string(),
    source_branch_at_capture: z.string(),
    source_files: z.array(z.string()),
    description: z.string(),
  }),
  current_provenance: z.object({
    variant_id: z.literal("batch8_four_stage_v2"),
    introduced_commit: z.string(),
    merged_commit: z.string(),
    source_files: z.array(z.string()),
    description: z.string(),
  }),
  baseline_metrics: VariantStructuralMetricsSchema,
  current_metrics: VariantStructuralMetricsSchema,
  rule_preservation: z.array(RulePreservationCheckSchema),
  all_rules_preserved: z.boolean(),
  protocol_assignment_template: z.array(
    z.object({
      session_id: z.string(),
      presentation_order: z.enum(["pre_batch8_then_batch8", "batch8_then_pre_batch8"]),
      mode: z.literal("path_review"),
      status: z.literal("NOT_RUN"),
    })
  ).length(protocolSlots.length).refine(slots => slots.every((slot, index) =>
    slot.session_id === protocolSlots[index]?.session_id && slot.presentation_order === protocolSlots[index]?.presentation_order
  ), "S01-S05 must alternate presentation order, starting with pre-Batch-8."),
  evidence_separation: z.object({
    automated_correctness: z.object({
      status: z.enum(["PASS", "FAIL"]),
      summary: z.string(),
    }),
    human_gm_observations: NotRunEvidenceSlotSchema,
    actual_table_evidence: NotRunEvidenceSlotSchema,
    live_provider_generation: NotRunEvidenceSlotSchema,
  }),
  rendered: z.object({
    pre_batch8_markdown: z.string(),
    pre_batch8_html: z.string(),
    batch8_markdown: z.string(),
    batch8_html: z.string(),
  }),
});

export type CardComparisonReport = z.infer<typeof CardComparisonReportSchema>;

function measureVariant(
  plan: CombatPlanV2,
  variantId: "pre_batch8_inlined_v2" | "batch8_four_stage_v2",
  md: string,
  html: string
) {
  const fieldsFn =
    variantId === "pre_batch8_inlined_v2"
      ? preBatch8FlowNodeFields
      : (n: FlowNode, p: CombatPlanV2) => nodeFields(n, p);
  const overrideFn =
    variantId === "pre_batch8_inlined_v2"
      ? preBatch8OverrideSummary
      : (n: FlowNode, p: CombatPlanV2) => nodeFields(n, p)[0]?.[1] ?? "";

  const firstPrimaryFields = plan.rounds[0] ? fieldsFn(plan.rounds[0].primary, plan) : [];
  const primaryWordCounts = plan.rounds.map(r => ({
    round: r.round,
    words: wordCount(fieldsFn(r.primary, plan).map(([, value]) => value).join(" ")),
  }));
  const overrideWordCounts = plan.rounds.flatMap(r =>
    [...r.overrides]
      .sort((a, b) => a.priority - b.priority)
      .map(o => ({ round: r.round, priority: o.priority, words: wordCount(overrideFn(o.node, plan)) }))
  );

  const hasFourStages =
    md.includes("Preparation:") &&
    md.includes("Warning:") &&
    md.includes("Due action:") &&
    md.includes("Interruption:");

  const repeatedBoilerplate = (md.match(/If invalid when due/g) ?? []).length;

  return VariantStructuralMetricsSchema.parse({
    variant_id: variantId,
    leading_primary_field_label: firstPrimaryFields[0]?.[0] ?? "",
    has_four_stage_event_headings: hasFourStages,
    has_centralized_shared_rules: md.includes("### Shared rules"),
    repeated_invalid_due_boilerplate_count: repeatedBoilerplate,
    primary_card_word_counts: primaryWordCounts,
    override_summary_word_counts: overrideWordCounts,
    markdown_word_count: wordCount(md),
    markdown_char_count: md.length,
    html_char_count: html.length,
  });
}

function buildRulePreservationChecks(
  plan: CombatPlanV2,
  oldMd: string,
  oldHtml: string,
  newMd: string,
  newHtml: string
) {
  const checks: z.infer<typeof RulePreservationCheckSchema>[] = [];
  const addCheck = (id: string, description: string, needle: string) => {
    const presentOldMd = oldMd.includes(needle);
    const presentOldHtml = oldHtml.includes(needle);
    const presentNewMd = newMd.includes(needle);
    const presentNewHtml = newHtml.includes(needle);
    checks.push({
      check_id: id,
      description,
      present_in_pre_batch8_md: presentOldMd,
      present_in_pre_batch8_html: presentOldHtml,
      present_in_batch8_md: presentNewMd,
      present_in_batch8_html: presentNewHtml,
      parity_passed: presentOldMd && presentOldHtml && presentNewMd && presentNewHtml,
    });
  };

  for (const event of plan.events) {
    addCheck(`event:${event.id}:name`, `Event name (${event.name})`, event.name);
    addCheck(`event:${event.id}:tell`, `Event tell (${event.id})`, event.tell);
    addCheck(`event:${event.id}:intercept`, `Event intercept (${event.id})`, event.intercept);
    addCheck(`event:${event.id}:exec`, `Event execution ability (${event.execution.ability})`, event.execution.ability);
    for (const c of event.cancellations) {
      addCheck(`event:${event.id}:cancel:${c.scope}:${c.reason.slice(0, 18)}`, `Cancellation reason (${c.scope})`, c.reason);
    }
  }
  for (const binding of plan.bindings) {
    const r = binding.mechanics.resolution;
    if (r.ac !== null) addCheck(`binding:${binding.source.rule}:ac`, `Object/target AC (${r.ac})`, `AC ${r.ac}`);
    if (r.hp !== null) addCheck(`binding:${binding.source.rule}:hp`, `Object HP (${r.hp})`, `object HP ${r.hp}`);
    if (r.damage) addCheck(`binding:${binding.source.rule}:damage`, `Damage (${r.damage})`, r.damage);
    addCheck(`binding:${binding.source.rule}:failure`, `Failure outcome (${binding.source.rule})`, r.failure);
  }
  for (const terminal of plan.terminals) {
    addCheck(`terminal:${terminal.id}`, `Declared exit (${terminal.id})`, terminal.outcome);
  }
  addCheck("continuing_combat", "Continuing combat guidance", plan.continuing_combat);
  return checks;
}

export function compareCombatCardPresentations(
  plan: CombatPlanV2,
  encounterId: string,
  provenance: { kind: "synthetic_fixture" | "existing_generated_output"; note: string }
): CardComparisonReport {
  const immutablePlan = structuredClone(plan);
  const planSha = sha256Canonical(immutablePlan);

  const oldMd = renderPreBatch8CombatCardsMarkdown(immutablePlan);
  const oldHtml = renderPreBatch8CombatCardsHtml(immutablePlan);
  const newMd = renderCombatCardsMarkdown(immutablePlan);
  const newHtml = renderCombatCardsHtml(immutablePlan);

  const baselineMetrics = measureVariant(immutablePlan, "pre_batch8_inlined_v2", oldMd, oldHtml);
  const currentMetrics = measureVariant(immutablePlan, "batch8_four_stage_v2", newMd, newHtml);
  const rulePreservation = buildRulePreservationChecks(immutablePlan, oldMd, oldHtml, newMd, newHtml);
  const allPreserved = rulePreservation.every(c => c.parity_passed);

  return CardComparisonReportSchema.parse({
    version: 1,
    encounter_id: encounterId,
    plan_sha256: planSha,
    fixture_provenance: provenance.kind,
    fixture_provenance_note: provenance.note,
    baseline_provenance: HISTORICAL_BASELINE_PROVENANCE,
    current_provenance: CURRENT_PRESENTATION_PROVENANCE,
    baseline_metrics: baselineMetrics,
    current_metrics: currentMetrics,
    rule_preservation: rulePreservation,
    all_rules_preserved: allPreserved,
    protocol_assignment_template: protocolSlots,
    evidence_separation: {
      automated_correctness: {
        status: allPreserved ? "PASS" : "FAIL",
        summary: allPreserved
          ? `Both pre-Batch-8 and Batch-8 renderers preserve all ${rulePreservation.length} checked event/binding/exit/continuing rules on immutable plan SHA-256 ${planSha.slice(0, 12)}.`
          : "One or more mechanical rules were lost across old/new presentation variants.",
      },
      human_gm_observations: {
        status: "NOT_RUN",
        reason:
          "Structural diff does not measure human lookup speed, comprehension, or clarity. Conduct counterbalanced path reviews using docs/COMBAT_FLOW_HUMAN_REVIEW_PROTOCOL.md on actual completed v2 generated packets.",
      },
      actual_table_evidence: {
        status: "NOT_RUN",
        reason: "No table playtest has compared or run these cards with players.",
      },
      live_provider_generation: {
        status: "NOT_RUN",
        reason: "Comparison uses an immutable existing fixture with zero provider calls.",
      },
    },
    rendered: {
      pre_batch8_markdown: oldMd,
      pre_batch8_html: oldHtml,
      batch8_markdown: newMd,
      batch8_html: newHtml,
    },
  });
}

export function renderCardComparisonMarkdown(report: CardComparisonReport): string {
  const b = report.baseline_metrics;
  const c = report.current_metrics;
  const roundCounts = (m: typeof b) => m.primary_card_word_counts.map(r => `R${r.round}: ${r.words}w`).join(", ");

  return [
    `### Old vs. New Card Structural Comparison: ${report.encounter_id}`,
    `- **Immutable Plan SHA-256:** \`${report.plan_sha256}\``,
    `- **Fixture Provenance:** ${report.fixture_provenance} - ${report.fixture_provenance_note}`,
    `- **Historical Baseline Provenance:** \`${report.baseline_provenance.variant_id}\` from git commit \`${report.baseline_provenance.source_commit}\` (${report.baseline_provenance.source_branch_at_capture}; files: ${report.baseline_provenance.source_files.join(", ")})`,
    `- **Current Renderer Provenance:** \`${report.current_provenance.variant_id}\` introduced at \`${report.current_provenance.introduced_commit}\`, merged at \`${report.current_provenance.merged_commit}\` (files: ${report.current_provenance.source_files.join(", ")})`,
    "",
    "#### Evidence Separation",
    `- **Automated correctness:** ${report.evidence_separation.automated_correctness.status} - ${report.evidence_separation.automated_correctness.summary}`,
    `- **Human GM observations:** ${report.evidence_separation.human_gm_observations.status} - ${report.evidence_separation.human_gm_observations.reason}`,
    `- **Actual table evidence:** ${report.evidence_separation.actual_table_evidence.status} - ${report.evidence_separation.actual_table_evidence.reason}`,
    `- **Live provider generation:** ${report.evidence_separation.live_provider_generation.status} - ${report.evidence_separation.live_provider_generation.reason}`,
    "",
    "#### Side-by-Side Structural Metrics (Same Immutable Plan)",
    "| Metric | Pre-Batch 8 (`2eba9c9`) | Current Batch 8 (`b8b5a84`) |",
    "| --- | --- | --- |",
    `| Leading primary-card field | ${b.leading_primary_field_label} | ${c.leading_primary_field_label} |`,
    `| Four-stage event headings | ${b.has_four_stage_event_headings ? "Yes" : "No"} | ${c.has_four_stage_event_headings ? "Yes" : "No"} |`,
    `| Centralized Shared rules section | ${b.has_centralized_shared_rules ? "Yes" : "No"} | ${c.has_centralized_shared_rules ? "Yes" : "No"} |`,
    `| Repeated 'If invalid when due' boilerplate | ${b.repeated_invalid_due_boilerplate_count} | ${c.repeated_invalid_due_boilerplate_count} |`,
    `| Primary card word counts (diagnostic only) | ${roundCounts(b)} | ${roundCounts(c)} |`,
    `| Total Markdown words / chars | ${b.markdown_word_count}w / ${b.markdown_char_count}c | ${c.markdown_word_count}w / ${c.markdown_char_count}c |`,
    `| Total HTML chars | ${b.html_char_count}c | ${c.html_char_count}c |`,
    `| Mechanical rule preservation | ${report.all_rules_preserved ? "ALL PRESERVED" : "DRIFT DETECTED"} (${report.rule_preservation.filter(r => r.parity_passed).length}/${report.rule_preservation.length}) | ${report.all_rules_preserved ? "ALL PRESERVED" : "DRIFT DETECTED"} (${report.rule_preservation.filter(r => r.parity_passed).length}/${report.rule_preservation.length}) |`,
    "",
    "#### Counterbalanced Human GM A/B Review Protocol Assignment Template (NOT_RUN)",
    "| Session | Presentation Order | Mode | Status |",
    "| --- | --- | --- | --- |",
    ...report.protocol_assignment_template.map(
      s => `| ${s.session_id} | ${s.presentation_order} | ${s.mode} | ${s.status} |`
    ),
  ].join("\n") + "\n";
}
