import { createHash } from "node:crypto";
import { z } from "zod";
import type { MathEngineTargets } from "../types.js";

export const F5EvidenceProvenanceSchema = z.enum([
  "synthetic_fixture",
  "existing_generated_output",
]);

export const F5DamageSourceSchema = z.object({
  id: z.string().min(1),
  source_name: z.string().min(1),
  source_kind: z.enum([
    "actor_attack",
    "actor_save",
    "gm_supplied_hazard",
    "optional_terrain_hazard",
    "environment_event",
  ]),
  ability: z.string().min(1),
  declared_damage: z.number().nonnegative(),
  resolution_assumption: z.enum(["on_hit", "failed_save", "automatic", "half_on_save"]),
  window: z.string().min(1),
  counts_toward_base_roster_dpr: z.boolean(),
  notes: z.string().min(1),
});

export const F5ExposedPcAssumptionsSchema = z.object({
  label: z.string().min(1),
  max_hp: z.number().positive(),
  current_hp: z.number().positive(),
  ac: z.number().int().positive(),
  save_assumption: z.string().min(1),
  defensive_assumptions: z.array(z.string().min(1)).min(1),
  exposure_assumptions: z.array(z.string().min(1)).min(1),
});

export const F5ResponseOptionSchema = z.object({
  id: z.string().min(1),
  responder: z.string().min(1),
  response: z.string().min(1),
  action_or_resource_cost: z.string().min(1),
  timing_window: z.string().min(1),
  effect_type: z.enum(["cancel", "mitigate", "escape", "stabilize", "reposition"]),
  mitigation_scope: z.string().min(1),
  specialist_dependency: z.string().nullable(),
  assumptions: z.string().min(1),
});

export const F5VariantKindSchema = z.enum([
  "focused_opening",
  "overlapping_hazard",
  "area_exposure",
]);

export const F5VariantInputSchema = z.object({
  variant_id: z.string().min(1),
  kind: F5VariantKindSchema,
  title: z.string().min(1),
  exposed_pc_count: z.number().int().min(1),
  sources: z.array(F5DamageSourceSchema).min(1),
  defensive_and_exposure_assumptions: z.array(z.string().min(1)).min(1),
  available_responses: z.array(F5ResponseOptionSchema).min(1),
});

export const F5ActorBudgetEntrySchema = z.object({
  name: z.string().min(1),
  role: z.string().min(1),
  hp: z.number().positive(),
  dpr: z.number().nonnegative(),
});

export const F5WorksheetInputSchema = z.object({
  worksheet_id: z.string().min(1),
  encounter_id: z.string().min(1),
  provenance: F5EvidenceProvenanceSchema,
  provenance_note: z.string().min(1),
  party_hp_pool: z.number().positive(),
  math_targets: z.object({
    sustained_dpr: z.number().nonnegative(),
    max_safe_dpr: z.number().positive(),
    lethality_limit: z.number().positive(),
    target_roster_hp: z.number().positive(),
  }),
  roster: z.array(F5ActorBudgetEntrySchema).min(1),
  exposed_pc: F5ExposedPcAssumptionsSchema,
  variants: z.array(F5VariantInputSchema).min(3),
}).superRefine((value, ctx) => {
  const kinds = new Set(value.variants.map(v => v.kind));
  for (const required of ["focused_opening", "overlapping_hazard", "area_exposure"] as const) {
    if (!kinds.has(required)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `F5 worksheet requires a ${required} variant.`,
        path: ["variants"],
      });
    }
  }
});

export type F5WorksheetInput = z.infer<typeof F5WorksheetInputSchema>;
export type F5VariantInput = z.infer<typeof F5VariantInputSchema>;
export type F5ResponseOption = z.infer<typeof F5ResponseOptionSchema>;

export const NotRunEvidenceSlotSchema = z.object({
  status: z.literal("NOT_RUN"),
  reason: z.string().min(1),
});

export const F5VariantSummarySchema = z.object({
  variant_id: z.string(),
  kind: F5VariantKindSchema,
  title: z.string(),
  exposed_pc_count: z.number().int().min(1),
  declared_actor_damage_on_primary_target: z.number().nonnegative(),
  declared_hazard_or_env_damage_on_primary_target: z.number().nonnegative(),
  declared_single_target_pressure: z.number().nonnegative(),
  declared_total_party_exposure: z.number().nonnegative(),
  exposed_pc_current_hp_ratio: z.number().nonnegative(),
  exposed_pc_max_hp_ratio: z.number().nonnegative(),
  party_hp_pool_ratio: z.number().nonnegative(),
  exceeds_exposed_pc_current_hp: z.boolean(),
  exceeds_single_pc_lethality_limit: z.boolean(),
  includes_damage_outside_base_roster_dpr: z.boolean(),
  overlap_above_roster_dpr_budget: z.number().nonnegative(),
  defensive_and_exposure_assumptions: z.array(z.string()),
  available_responses: z.array(F5ResponseOptionSchema),
  sources: z.array(F5DamageSourceSchema),
  survival_claim_boundary: z.string(),
});

export const F5BudgetComplianceSchema = z.object({
  declared_roster_hp: z.number().nonnegative(),
  target_roster_hp: z.number().positive(),
  roster_hp_matches_target: z.boolean(),
  declared_roster_dpr: z.number().nonnegative(),
  sustained_dpr_target: z.number().nonnegative(),
  max_safe_dpr_ceiling: z.number().positive(),
  single_pc_lethality_limit: z.number().positive(),
  roster_within_dpr_target_band: z.boolean(),
  roster_within_safe_dpr_ceiling: z.boolean(),
  budget_compliance_passed: z.boolean(),
  boundary_statement: z.string(),
});

export const F5WorksheetReportSchema = z.object({
  version: z.literal(1),
  worksheet_id: z.string(),
  encounter_id: z.string(),
  provenance: F5EvidenceProvenanceSchema,
  provenance_note: z.string(),
  input_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  exposed_pc: F5ExposedPcAssumptionsSchema,
  budget_compliance: F5BudgetComplianceSchema,
  variants: z.array(F5VariantSummarySchema),
  evidence_separation: z.object({
    automated_correctness: z.object({
      status: z.enum(["PASS", "REVIEW_REQUIRED", "FAIL"]),
      scope: z.string(),
      summary: z.string(),
    }),
    human_gm_observations: NotRunEvidenceSlotSchema,
    actual_table_evidence: NotRunEvidenceSlotSchema,
    live_provider_generation: NotRunEvidenceSlotSchema,
  }),
});

export type F5WorksheetReport = z.infer<typeof F5WorksheetReportSchema>;

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function roundRatio(numerator: number, denominator: number): number {
  return Math.round((numerator / denominator) * 1000) / 1000;
}

export function extractF5MathTargets(targets: MathEngineTargets) {
  return {
    sustained_dpr: targets.sustained_dpr,
    max_safe_dpr: targets.max_safe_dpr,
    lethality_limit: targets.lethality_limit,
    target_roster_hp: targets.target_roster_hp,
  };
}

function evaluateVariant(
  variant: F5VariantInput,
  input: F5WorksheetInput,
  declaredRosterDpr: number
) {
  const actorDamage = variant.sources
    .filter(s => s.counts_toward_base_roster_dpr)
    .reduce((sum, s) => sum + s.declared_damage, 0);
  const nonRosterDamage = variant.sources
    .filter(s => !s.counts_toward_base_roster_dpr)
    .reduce((sum, s) => sum + s.declared_damage, 0);
  const singleTargetPressure = actorDamage + nonRosterDamage;
  const totalPartyExposure =
    variant.kind === "area_exposure"
      ? singleTargetPressure * variant.exposed_pc_count
      : singleTargetPressure;
  const overlapAboveRosterBudget = Math.max(0, totalPartyExposure - declaredRosterDpr);

  return F5VariantSummarySchema.parse({
    variant_id: variant.variant_id,
    kind: variant.kind,
    title: variant.title,
    exposed_pc_count: variant.exposed_pc_count,
    declared_actor_damage_on_primary_target: actorDamage,
    declared_hazard_or_env_damage_on_primary_target: nonRosterDamage,
    declared_single_target_pressure: singleTargetPressure,
    declared_total_party_exposure: totalPartyExposure,
    exposed_pc_current_hp_ratio: roundRatio(singleTargetPressure, input.exposed_pc.current_hp),
    exposed_pc_max_hp_ratio: roundRatio(singleTargetPressure, input.exposed_pc.max_hp),
    party_hp_pool_ratio: roundRatio(totalPartyExposure, input.party_hp_pool),
    exceeds_exposed_pc_current_hp: singleTargetPressure >= input.exposed_pc.current_hp,
    exceeds_single_pc_lethality_limit: singleTargetPressure > input.math_targets.lethality_limit,
    includes_damage_outside_base_roster_dpr: nonRosterDamage > 0,
    overlap_above_roster_dpr_budget: overlapAboveRosterBudget,
    defensive_and_exposure_assumptions: variant.defensive_and_exposure_assumptions,
    available_responses: variant.available_responses,
    sources: variant.sources,
    survival_claim_boundary:
      "Declared on-hit / failed-save pressure only under explicit exposure assumptions; does not compute hit probability, save odds, or prove PC survival or TPK.",
  });
}

export function buildF5Worksheet(rawInput: F5WorksheetInput): F5WorksheetReport {
  const input = F5WorksheetInputSchema.parse(rawInput);
  const inputSha = sha256Canonical(input);

  const declaredRosterHp = input.roster.reduce((sum, a) => sum + a.hp, 0);
  const declaredRosterDpr = input.roster.reduce((sum, a) => sum + a.dpr, 0);
  const dprTolerance = input.math_targets.sustained_dpr * 0.1;
  const withinBand = Math.abs(declaredRosterDpr - input.math_targets.sustained_dpr) <= dprTolerance;
  const withinCeiling = declaredRosterDpr <= input.math_targets.max_safe_dpr;
  const hpMatches = declaredRosterHp === input.math_targets.target_roster_hp;
  const budgetCompliancePassed = hpMatches && withinBand && withinCeiling;

  const variants = input.variants.map(variant => evaluateVariant(variant, input, declaredRosterDpr));
  const anyReviewFlag = variants.some(
    v =>
      v.exceeds_exposed_pc_current_hp ||
      v.exceeds_single_pc_lethality_limit ||
      v.includes_damage_outside_base_roster_dpr
  );

  const automatedStatus = !budgetCompliancePassed
    ? "FAIL"
    : anyReviewFlag
      ? "REVIEW_REQUIRED"
      : "PASS";

  return F5WorksheetReportSchema.parse({
    version: 1,
    worksheet_id: input.worksheet_id,
    encounter_id: input.encounter_id,
    provenance: input.provenance,
    provenance_note: input.provenance_note,
    input_sha256: inputSha,
    exposed_pc: input.exposed_pc,
    budget_compliance: {
      declared_roster_hp: declaredRosterHp,
      target_roster_hp: input.math_targets.target_roster_hp,
      roster_hp_matches_target: hpMatches,
      declared_roster_dpr: declaredRosterDpr,
      sustained_dpr_target: input.math_targets.sustained_dpr,
      max_safe_dpr_ceiling: input.math_targets.max_safe_dpr,
      single_pc_lethality_limit: input.math_targets.lethality_limit,
      roster_within_dpr_target_band: withinBand,
      roster_within_safe_dpr_ceiling: withinCeiling,
      budget_compliance_passed: budgetCompliancePassed,
      boundary_statement:
        "Actor budget compliance validates declared roster HP and on-hit/failed-save DPR against deterministic MathEngine targets only. Passing roster budget checks does not prove that a focused opening, overlapping hazard, or area exposure is survivable for an exposed PC.",
    },
    variants,
    evidence_separation: {
      automated_correctness: {
        status: automatedStatus,
        scope:
          "Deterministic arithmetic on declared actor/hazard pressure, MathEngine budget compliance, and explicit assumption/response recording.",
        summary: budgetCompliancePassed
          ? anyReviewFlag
            ? "Roster meets MathEngine HP/DPR targets and independent safe ceiling, while one or more exposure variants exceed single-PC lethality threshold or layer non-roster hazard damage and require GM/response review."
            : "Roster meets MathEngine HP/DPR targets and independent safe ceiling; declared opening variants stay within single-PC lethality threshold under stated assumptions."
          : "Declared roster violates deterministic MathEngine HP, DPR target band, or independent max_safe_dpr ceiling.",
      },
      human_gm_observations: {
        status: "NOT_RUN",
        reason: "No actual GM has reviewed this worksheet packet; software arithmetic does not replace GM judgement.",
      },
      actual_table_evidence: {
        status: "NOT_RUN",
        reason: "No table playtest has been conducted for this scenario; survival and player response choices remain unobserved.",
      },
      live_provider_generation: {
        status: "NOT_RUN",
        reason: "Offline evaluation uses fixed existing fixtures only; no external provider generation was called.",
      },
    },
  });
}

function renderVariantMarkdown(v: F5WorksheetReport["variants"][number]): string {
  const sourceRows = v.sources.map(
    s => `| ${s.source_name} | ${s.source_kind} | ${s.ability} | ${s.declared_damage} | ${s.resolution_assumption} | ${s.counts_toward_base_roster_dpr ? "Yes" : "No (outside base roster DPR)"} | ${s.window} |`
  );
  const responseRows = v.available_responses.map(
    option => `| ${option.responder} | ${option.response} | ${option.action_or_resource_cost} | ${option.timing_window} | ${option.effect_type} | ${option.specialist_dependency ?? "None"} | ${option.mitigation_scope} | ${option.assumptions} |`
  );

  return [
    `#### ${v.title} (\`${v.variant_id}\` / ${v.kind})`,
    `- **Exposed PCs:** ${v.exposed_pc_count}`,
    `- **Declared primary-target pressure:** ${v.declared_single_target_pressure} (actor: ${v.declared_actor_damage_on_primary_target}, hazard/env: ${v.declared_hazard_or_env_damage_on_primary_target})`,
    `- **Declared total party exposure:** ${v.declared_total_party_exposure} (${Math.round(v.party_hp_pool_ratio * 100)}% of party HP pool)`,
    `- **Exposed PC ratios:** ${Math.round(v.exposed_pc_current_hp_ratio * 100)}% of current HP / ${Math.round(v.exposed_pc_max_hp_ratio * 100)}% of max HP`,
    `- **Threshold flags:** exceeds exposed PC current HP = ${v.exceeds_exposed_pc_current_hp ? "YES" : "NO"}; exceeds single-PC lethality limit = ${v.exceeds_single_pc_lethality_limit ? "YES" : "NO"}; damage outside base roster DPR = ${v.includes_damage_outside_base_roster_dpr ? "YES" : "NO"}; overlap above roster DPR budget = ${v.overlap_above_roster_dpr_budget}`,
    `- **Survival claim boundary:** ${v.survival_claim_boundary}`,
    "",
    "**Damage sources (declared on-hit / failed-save):**",
    "| Source | Kind | Ability | Declared Damage | Assumption | In Base Roster DPR? | Window |",
    "| --- | --- | --- | ---: | --- | --- | --- |",
    ...sourceRows,
    "",
    "**Defensive and exposure assumptions:**",
    ...v.defensive_and_exposure_assumptions.map(a => `- ${a}`),
    "",
    "**Conditional responses and prerequisites:**",
    "| Responder | Response | Cost | Window | Type | Specialist Dependency | Mitigation Scope | Assumptions |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...responseRows,
  ].join("\n");
}

export function renderF5WorksheetMarkdown(report: F5WorksheetReport): string {
  const b = report.budget_compliance;
  return [
    `### F5 Damage & Exposure Worksheet: ${report.worksheet_id}`,
    `- **Encounter ID:** ${report.encounter_id}`,
    `- **Provenance:** ${report.provenance} - ${report.provenance_note}`,
    `- **Input SHA-256:** \`${report.input_sha256}\``,
    "",
    "#### Evidence Separation",
    `- **Automated correctness:** ${report.evidence_separation.automated_correctness.status} - ${report.evidence_separation.automated_correctness.summary}`,
    `- **Human GM observations:** ${report.evidence_separation.human_gm_observations.status} - ${report.evidence_separation.human_gm_observations.reason}`,
    `- **Actual table evidence:** ${report.evidence_separation.actual_table_evidence.status} - ${report.evidence_separation.actual_table_evidence.reason}`,
    `- **Live provider generation:** ${report.evidence_separation.live_provider_generation.status} - ${report.evidence_separation.live_provider_generation.reason}`,
    "",
    "#### Actor Budget Compliance vs. Survival Claims",
    `- **Roster HP:** ${b.declared_roster_hp} vs deterministic target ${b.target_roster_hp} (${b.roster_hp_matches_target ? "PASS" : "FAIL"})`,
    `- **Declared Roster DPR:** ${b.declared_roster_dpr} vs target ${b.sustained_dpr_target} (+/-10% band: ${b.roster_within_dpr_target_band ? "PASS" : "FAIL"}) and independent ceiling ${b.max_safe_dpr_ceiling} (${b.roster_within_safe_dpr_ceiling ? "PASS" : "FAIL"})`,
    `- **Single-PC lethality reference limit:** ${b.single_pc_lethality_limit}`,
    `- **Boundary:** ${b.boundary_statement}`,
    "",
    "#### Exposed PC Baseline Assumptions",
    `- **Target:** ${report.exposed_pc.label} (AC ${report.exposed_pc.ac}, ${report.exposed_pc.current_hp}/${report.exposed_pc.max_hp} HP)`,
    `- **Save assumption:** ${report.exposed_pc.save_assumption}`,
    `- **Defensive assumptions:** ${report.exposed_pc.defensive_assumptions.join("; ")}`,
    `- **Exposure assumptions:** ${report.exposed_pc.exposure_assumptions.join("; ")}`,
    "",
    ...report.variants.flatMap(v => [renderVariantMarkdown(v), ""]),
  ].join("\n").trimEnd() + "\n";
}
