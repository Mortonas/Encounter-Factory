import { load } from "cheerio";
import { z } from "zod";
import { mapEncounterResult } from "../../src/utils/encounterResult.js";
import { MathEngine } from "../services/mathEngine.js";
import { SimulationEngine } from "../services/simulationEngine.js";
import { generateStandaloneHtml } from "../services/htmlEngine.js";
import { buildObsidianMarkdown, buildVttMarkdown } from "../utils/exportBuilders.js";
import type { FullPipelineState } from "../types.js";
import { buildSetupAudit } from "./setupAudit.js";
import { auditMasteryConsistency, buildDefenseAudit, validateActorDefenses } from "./defensePolicy.js";
import { buildMotiveSocialAudit, validatePlanMotivesAndFallbacks } from "./motiveSocialPolicy.js";
import {
  composeStyledEncounter,
  nodeFields,
  renderCombatCardsHtml,
  renderCombatCardsMarkdown,
} from "./presentation.js";
import { validateCombatPlan } from "./validation.js";
import { CardComparisonReportSchema, compareCombatCardPresentations, renderCardComparisonMarkdown } from "./cardComparisonHarness.js";
import { buildF5Worksheet, F5WorksheetReportSchema, NotRunEvidenceSlotSchema, renderF5WorksheetMarkdown, sha256Canonical } from "./evaluationWorksheet.js";
import { buildFixedA01PacingScenarios, buildFixedA12F5WorksheetInput, buildFixedIntegratedEvaluationState } from "./evaluationFixtures.js";
import { flowState } from "./flowFixture.js";

export const OfflineCheckResultSchema = z.object({
  check_id: z.string(),
  acceptance_cases: z.array(z.string()),
  batch: z.string(),
  status: z.enum(["PASS", "FAIL"]),
  summary: z.string(),
  details: z.array(z.string()),
});

export const ParitySurfaceCheckSchema = z.object({
  surface: z.enum([
    "cards_markdown",
    "cards_html",
    "vtt_markdown",
    "obsidian_markdown",
    "standalone_html",
    "archive_live_projection",
  ]),
  passed: z.boolean(),
  missing_invariants: z.array(z.string()),
});

export const OfflineEvaluationReportSchema = z.object({
  version: z.literal(1),
  suite_id: z.literal("batch9-offline-fixed-set-v1"),
  fixture_hashes: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
  checks: z.array(OfflineCheckResultSchema),
  parity_surfaces: z.array(ParitySurfaceCheckSchema),
  f5_worksheet: F5WorksheetReportSchema,
  card_comparison: CardComparisonReportSchema,
  all_automated_checks_passed: z.boolean(),
  evidence_separation: z.object({
    automated_correctness: z.object({
      status: z.enum(["PASS", "FAIL"]),
      passed_count: z.number().int().nonnegative(),
      total_count: z.number().int().positive(),
      summary: z.string(),
    }),
    human_gm_observations: NotRunEvidenceSlotSchema,
    actual_table_evidence: NotRunEvidenceSlotSchema,
    live_provider_generation: NotRunEvidenceSlotSchema,
  }),
});

export type OfflineCheckResult = z.infer<typeof OfflineCheckResultSchema>;
export type ParitySurfaceCheck = z.infer<typeof ParitySurfaceCheckSchema>;
export type OfflineEvaluationReport = z.infer<typeof OfflineEvaluationReportSchema>;

function checkBatch4SetupAudit(state: FullPipelineState): OfflineCheckResult {
  const audit = buildSetupAudit(state);
  const allRequireSetup = audit.entries.length > 0 && audit.entries.every(e => e.physical_feasibility === "requires_gm_setup");
  const hasEventChecklist = audit.entries.some(e => e.kind === "event" && e.checklist.cue.trim().length > 0);
  const suggestions = audit.entries.filter(e => e.kind === "suggestion");
  const sharedBlueprintUses = suggestions.filter(e => e.registry_heuristic?.blueprint_id === "T-01");
  const distinctContextualReuse =
    sharedBlueprintUses.length >= 2 &&
    sharedBlueprintUses[0].contextual_review.cost !== sharedBlueprintUses[1].contextual_review.cost &&
    sharedBlueprintUses[0].contextual_review.exposure !== sharedBlueprintUses[1].contextual_review.exposure;
  const passed =
    allRequireSetup &&
    hasEventChecklist &&
    suggestions.length >= 2 &&
    distinctContextualReuse &&
    audit.generated_terrain === "requires_review";

  return {
    check_id: "batch4_honest_setup_audit",
    acceptance_cases: ["A05", "A10"],
    batch: "Batch 4",
    status: passed ? "PASS" : "FAIL",
    summary: passed
      ? `All ${audit.entries.length} setup audit entries keep physical_feasibility=requires_gm_setup; two T-01 contextual terrain uses show distinct cost/exposure reviews.`
      : "Setup audit failed honest feasibility, contextual terrain reuse, or checklist invariants.",
    details: [
      `Entries audited: ${audit.entries.length} (generated_terrain=${audit.generated_terrain}, supplied_terrain=${audit.supplied_terrain})`,
      `Physical feasibility requires GM setup for all entries: ${allRequireSetup}`,
      `Shared T-01 blueprint contextual uses with distinct cost & exposure: ${distinctContextualReuse} (${sharedBlueprintUses.length} uses)`,
    ],
  };
}

function checkBatch5PacingDurability(): OfflineCheckResult {
  const scenarios = buildFixedA01PacingScenarios();
  const shortT = MathEngine.generateTargets(scenarios.shortSkirmish.mcd, scenarios.shortSkirmish.ppp.power_profile);
  const holdoutT = MathEngine.generateTargets(scenarios.holdout.mcd, scenarios.holdout.ppp.power_profile);
  const climaxT = MathEngine.generateTargets(scenarios.climaxBoss.mcd, scenarios.climaxBoss.ppp.power_profile);

  const hpDifferentiated = shortT.target_roster_hp < holdoutT.target_roster_hp && shortT.target_roster_hp < climaxT.target_roster_hp;
  const ceilingPreserved =
    shortT.sustained_dpr <= shortT.max_safe_dpr &&
    holdoutT.sustained_dpr <= holdoutT.max_safe_dpr &&
    climaxT.sustained_dpr <= climaxT.max_safe_dpr;
  const complexityScaled =
    (shortT.complexity_budget?.maxConsequentialEvents ?? 0) <= (climaxT.complexity_budget?.maxConsequentialEvents ?? 0) &&
    (shortT.complexity_budget?.maxTerrainSuggestions ?? 0) <= (holdoutT.complexity_budget?.maxTerrainSuggestions ?? 0);
  const passed = hpDifferentiated && ceilingPreserved && complexityScaled;

  return {
    check_id: "batch5_pacing_durability",
    acceptance_cases: ["A01"],
    batch: "Batch 5",
    status: passed ? "PASS" : "FAIL",
    summary: passed
      ? `Pacing HP scales cleanly (skirmish ${shortT.target_roster_hp} < climax ${climaxT.target_roster_hp} / holdout ${holdoutT.target_roster_hp}) with independent safe DPR ceilings preserved.`
      : "Pacing durability or independent safe DPR ceiling invariant failed.",
    details: [
      `Short skirmish (2r): HP=${shortT.target_roster_hp}, DPR=${shortT.sustained_dpr}, ceiling=${shortT.max_safe_dpr}`,
      `Holdout (5r): HP=${holdoutT.target_roster_hp}, DPR=${holdoutT.sustained_dpr}, ceiling=${holdoutT.max_safe_dpr}`,
      `Climax boss (4r): HP=${climaxT.target_roster_hp}, DPR=${climaxT.sustained_dpr}, ceiling=${climaxT.max_safe_dpr}`,
    ],
  };
}

function checkBatch6LimitedDefenses(state: FullPipelineState): OfflineCheckResult {
  const actors = state.section_5_actors_structured?.actors;
  const targets = state.math_engine_targets;
  if (!actors || !targets) throw new Error("Integrated defense fixture requires actors and targets.");
  let validationError: string | null = null;
  try {
    validateActorDefenses(actors, targets, state);
  } catch (error) {
    validationError = error instanceof Error ? error.message : String(error);
  }
  const defenseAudit = buildDefenseAudit(state);
  const masteryChecks = auditMasteryConsistency(state);
  const captain = actors[0];
  const phase = captain?.phases?.[0];
  if (!phase) throw new Error("Integrated defense fixture requires a Captain phase.");
  const transition = SimulationEngine.executePhaseTransition(captain, phase, 2);

  const progressPreserved =
    transition.persistedState.spent_resources.includes("Reaction: Braced Footing (Round 1)") &&
    transition.persistedState.completed_objectives.includes("Chain damaged for 6 HP") &&
    transition.persistedState.resolved_consequences.includes("Gate warning bell silenced");
  const masteryViable = masteryChecks.length > 0 && masteryChecks.every(m => m.status === "viable");
  const actorDefensesClean =
    defenseAudit.actor_defenses.length > 0 &&
    defenseAudit.actor_defenses.every(a => a.stacking_status === "limited" && a.issues.length === 0);
  const passed =
    validationError === null &&
    actorDefensesClean &&
    defenseAudit.violations.length === 0 &&
    defenseAudit.phase_persistence_issues.length === 0 &&
    masteryViable &&
    progressPreserved;

  return {
    check_id: "batch6_limited_defenses_and_persistence",
    acceptance_cases: ["A02", "A03"],
    batch: "Batch 6",
    status: passed ? "PASS" : "FAIL",
    summary: passed
      ? "Deliberate limited defenses pass budget/cue/unavailability checks, mastery viability passes, and phase transition preserves spent resources and progress."
      : `Batch 6 check failed${validationError ? `: ${validationError}` : ""}.`,
    details: [
      `Defense audit: ${defenseAudit.summary} (violations: ${defenseAudit.violations.length})`,
      `Mastery checks: ${masteryChecks.map(m => `${m.mastery}=${m.status}`).join(", ")}`,
      `Phase transition preserved spent_resources=${transition.persistedState.spent_resources.length}, completed_objectives=${transition.persistedState.completed_objectives.length}, resolved_consequences=${transition.persistedState.resolved_consequences.length}`,
    ],
  };
}

function checkBatch7MotivesAndSocialExits(state: FullPipelineState): OfflineCheckResult {
  const plan = state.combat_plan;
  let validationError: string | null = null;
  if (plan?.version === 2) {
    try {
      validatePlanMotivesAndFallbacks(plan, state);
    } catch (error) {
      validationError = error instanceof Error ? error.message : String(error);
    }
  }
  const audit = buildMotiveSocialAudit(state);
  const stages = audit.social_leverage.stages;
  const allStagesSpecified =
    stages.acquire_leverage === "specified" &&
    stages.attempt_negotiation === "specified" &&
    stages.failed_negotiation === "specified" &&
    stages.terminal_exit === "specified";
  const passed =
    validationError === null &&
    audit.violations.length === 0 &&
    allStagesSpecified &&
    audit.motive_fallback.motive_clarity === "described" &&
    audit.motive_fallback.fallback_legality === "legal";

  return {
    check_id: "batch7_motives_social_exits_and_fallbacks",
    acceptance_cases: ["A04"],
    batch: "Batch 7",
    status: passed ? "PASS" : "FAIL",
    summary: passed
      ? "Separated social exit stages (leverage, negotiation, failure, terminal) and legal motive-consistent fallbacks pass with zero violations."
      : `Batch 7 check failed${validationError ? `: ${validationError}` : ""}.`,
    details: [
      `Motive/social audit: ${audit.summary} (violations: ${audit.violations.length})`,
      `Stages: leverage=${stages.acquire_leverage}, negotiate=${stages.attempt_negotiation}, fail=${stages.failed_negotiation}, exit=${stages.terminal_exit}`,
      `Motive clarity: ${audit.motive_fallback.motive_clarity}, fallback legality: ${audit.motive_fallback.fallback_legality}, multi-character: ${audit.social_leverage.multi_character_contribution}`,
    ],
  };
}

const ROUND_STAGES = [
  "Preparation:",
  "Warning:",
  "Due action:",
  "Interruption:",
];

const CORE_CARD_INVARIANTS = [
  "Immediate intent &amp; cost|Immediate intent & cost",
  ...ROUND_STAGES,
  "Prevent initiation (temporary)",
  "Cancel pending",
  "Permanently disable unstarted",
  "Shared rules",
  "AC 12",
  "object HP 15",
  "1d8+3",
  "Miss: no damage. Resolve this attempt; the gate remains open.",
  "End combat immediately; the prisoner escapes safely.",
  "Available guards hold the existing crossing.",
];

function checkSurfaceInvariants(
  surface: ParitySurfaceCheck["surface"],
  text: string,
  extraInvariants: string[] = []
): ParitySurfaceCheck {
  const missing: string[] = [];
  for (const spec of [...CORE_CARD_INVARIANTS, ...extraInvariants]) {
    const options = spec.split("|");
    if (!options.some(option => text.includes(option))) {
      missing.push(options[0]);
    }
  }
  return { surface, passed: missing.length === 0, missing_invariants: missing };
}

function checkEncounterHtml(surface: "standalone_html" | "archive_live_projection", html: string): ParitySurfaceCheck {
  const dom = load(html);
  dom("script, style, template, noscript, [hidden], [aria-hidden=true], details:not([open])").remove();
  const body = surface === "standalone_html" ? dom("article#content") : dom("body");
  const cards = body.find("[data-combat-cards]");
  const { missing_invariants: missing } = checkSurfaceInvariants(surface, cards.text());
  const rounds = cards.children("article");
  if (cards.length !== 1 || rounds.length !== 2) missing.push("Both round cards");
  rounds.each((index, element) => {
    const round = dom(element);
    const label = `Round ${index + 1}`;
    if (round.children("h3").text() !== label) missing.push(label);
    const instructions = round.children("dl").text();
    const lead = round.children("dl").children("dt").filter((_, term) => dom(term).text() === "Immediate intent & cost").next("dd").text();
    const directive = [
      "Prepare Cut the gate chain (if not started; Captain can act; Captain can reach the chain): Captain: Prepare Cut (1 action, Captain's turn, priority 10).",
      "Due if Cut the gate chain pending (next Captain turn from recorded initiation): Captain: Axe (1 action, Captain's turn, priority 0).",
    ][index];
    if (!directive || !lead.includes(directive)) missing.push(`${label}: expected immediate directive and cost`);
    for (const stage of ["Immediate intent & cost", ...ROUND_STAGES]) {
      if (!instructions.includes(stage)) missing.push(`${label}: ${stage}`);
    }
  });
  const actors = body.find(".stat-block");
  for (const [name, intent] of [["Captain", "Prepare Cut the gate chain"], ["Guard", "Guard: Dodge"]]) {
    const actor = actors.filter((_, element) => dom(element).find(".stat-block-name").text().trim() === name);
    const cue = actor.find("[data-actor-intent]").text();
    if (!cue.includes("Immediate intent & cost") || !cue.includes(intent)) missing.push(`${name}: ${intent}`);
  }
  return { surface, passed: missing.length === 0, missing_invariants: missing };
}

function checkObsidianActors(markdown: string): ParitySurfaceCheck {
  const check = checkSurfaceInvariants("obsidian_markdown", markdown, ["Braced Footing", "Social"]);
  const table = markdown.split(/^## Actors\s*$/m)[1]?.split(/^#{1,3} /m)[0] ?? "";
  const rows = table.split("\n").filter(line => line.startsWith("| ")).map(line => line.split(/(?<!\\)\|/).map(cell => cell.trim()));
  for (const [name, cue] of [
    ["Captain", "Prepare Cut the gate chain (if not started; Captain can act; Captain can reach the chain): Captain: Prepare Cut (1 action, Captain's turn, priority 10)."],
    ["Guard", "Guard: Dodge (1 action, Guard's turn, priority 40)."],
  ]) {
    const row = rows.find(cells => cells[1] === name);
    if (!row?.[6]?.includes(cue)) check.missing_invariants.push(`${name}: tactical script in Actors table`);
  }
  check.passed = check.missing_invariants.length === 0;
  return check;
}

async function checkBatch8CardsAndParity(
  state: FullPipelineState & { combat_plan: ReturnType<typeof flowState>["combat_plan"] }
) {
  const plan = state.combat_plan;
  let planValid = true; let planError: string | null = null; try { validateCombatPlan(plan, state, true); } catch (e) { planValid = false; planError = e instanceof Error ? e.message : String(e); }
  const actors = state.section_5_actors_structured?.actors;
  if (!actors || !state.styled_output || !state.publisher_output) throw new Error("Incomplete parity fixture.");

  const cardsMd = renderCombatCardsMarkdown(plan);
  const cardsHtml = renderCombatCardsHtml(plan);
  const vttMd = buildVttMarkdown(state);
  const obsidianMd = buildObsidianMarkdown(state);
  const styledComposed = composeStyledEncounter(state.styled_output, state.publisher_output, plan, actors);
  const live = mapEncounterResult(state).htmlContent;
  const archive = mapEncounterResult(JSON.parse(JSON.stringify(state)), "batch9-eval-parity").htmlContent;
  const projection = checkEncounterHtml("archive_live_projection", live);
  if (archive !== live) {
    projection.passed = false;
    projection.missing_invariants.push("Archived output matches live projection");
  }
  const standaloneHtml = await generateStandaloneHtml(styledComposed, "batch9-eval-parity", obsidianMd, state);

  const actorIntentNeedle = "Prepare Cut the gate chain";
  const defenseNeedle = "Braced Footing";
  const socialNeedle = "Social";

  const paritySurfaces: ParitySurfaceCheck[] = [
    checkSurfaceInvariants("cards_markdown", cardsMd),
    checkSurfaceInvariants("cards_html", cardsHtml),
    checkSurfaceInvariants("vtt_markdown", vttMd, [actorIntentNeedle, defenseNeedle, socialNeedle]),
    checkObsidianActors(obsidianMd),
    checkEncounterHtml("standalone_html", standaloneHtml),
    projection,
  ];

  const primaryLeadOk = plan.rounds.every(r => nodeFields(r.primary, plan)[0]?.[0] === "Immediate intent & cost");
  const canonicalPlan = flowState().combat_plan;
  const cardComparison = compareCombatCardPresentations(canonicalPlan, "fixture:flowState-v2", {
    kind: "synthetic_fixture",
    note: "Canonical immutable CombatPlanV2 from server/combat/flowFixture.ts; synthetic software fixture, not a real generated human-review packet.",
  });

  const allSurfacesPassed = paritySurfaces.every(s => s.passed);
  const passed = planValid && primaryLeadOk && allSurfacesPassed && cardComparison.all_rules_preserved;

  const check: OfflineCheckResult = {
    check_id: "batch8_four_stage_cards_and_export_parity",
    acceptance_cases: ["A11"],
    batch: "Batch 8",
    status: passed ? "PASS" : "FAIL",
    summary: passed
      ? "Four-stage cards, Immediate intent & cost lead, old/new rule preservation, and all 6 HTML/Markdown/VTT/Obsidian/standalone/archive surfaces pass parity."
      : "One or more four-stage card or multi-format parity invariants failed.",
    details: [
      `CombatPlanV2 schema/semantic/bound valid: ${planValid}${planError ? ` (${planError})` : ""}`,
      `Primary cards lead with Immediate intent & cost: ${primaryLeadOk}`,
      `Parity surfaces passed: ${paritySurfaces.filter(s => s.passed).length}/${paritySurfaces.length}`,
      `Old/new comparison rules preserved: ${cardComparison.rule_preservation.filter(r => r.parity_passed).length}/${cardComparison.rule_preservation.length}`,
    ],
  };

  return { check, paritySurfaces, cardComparison };
}

const EXPECTED_A12 = [
  {
    kind: "focused_opening", exposed_pc_count: 1,
    declared_actor_damage_on_primary_target: 90, declared_hazard_or_env_damage_on_primary_target: 0,
    declared_single_target_pressure: 90, declared_total_party_exposure: 90, overlap_above_roster_dpr_budget: 0,
    exposed_pc_current_hp_ratio: 2.647, exposed_pc_max_hp_ratio: 2.647, party_hp_pool_ratio: 0.563,
    exceeds_exposed_pc_current_hp: true, exceeds_single_pc_lethality_limit: true, includes_damage_outside_base_roster_dpr: false,
  },
  {
    kind: "overlapping_hazard", exposed_pc_count: 1,
    declared_actor_damage_on_primary_target: 90, declared_hazard_or_env_damage_on_primary_target: 14,
    declared_single_target_pressure: 104, declared_total_party_exposure: 104, overlap_above_roster_dpr_budget: 14,
    exposed_pc_current_hp_ratio: 3.059, exposed_pc_max_hp_ratio: 3.059, party_hp_pool_ratio: 0.65,
    exceeds_exposed_pc_current_hp: true, exceeds_single_pc_lethality_limit: true, includes_damage_outside_base_roster_dpr: true,
  },
  {
    kind: "area_exposure", exposed_pc_count: 3,
    declared_actor_damage_on_primary_target: 0, declared_hazard_or_env_damage_on_primary_target: 18,
    declared_single_target_pressure: 18, declared_total_party_exposure: 54, overlap_above_roster_dpr_budget: 0,
    exposed_pc_current_hp_ratio: 0.529, exposed_pc_max_hp_ratio: 0.529, party_hp_pool_ratio: 0.338,
    exceeds_exposed_pc_current_hp: false, exceeds_single_pc_lethality_limit: false, includes_damage_outside_base_roster_dpr: true,
  },
] as const;

export async function runOfflineEvaluationSuite(): Promise<OfflineEvaluationReport> {
  const integratedState = buildFixedIntegratedEvaluationState();
  const a01Scenarios = buildFixedA01PacingScenarios();
  const f5Input = buildFixedA12F5WorksheetInput();
  const f5Worksheet = buildF5Worksheet(f5Input);

  const check4 = checkBatch4SetupAudit(integratedState);
  const check5 = checkBatch5PacingDurability();
  const check6 = checkBatch6LimitedDefenses(integratedState);
  const check7 = checkBatch7MotivesAndSocialExits(integratedState);
  const { check: check8, paritySurfaces, cardComparison } = await checkBatch8CardsAndParity(integratedState);

  const mismatches = EXPECTED_A12.flatMap(expected => {
    const actual = f5Worksheet.variants.find(variant => variant.kind === expected.kind);
    if (!actual) return [`Missing ${expected.kind}`];
    const fields = Object.keys(expected) as (keyof typeof expected)[];
    return fields.filter(field => actual[field] !== expected[field])
      .map(field => `${expected.kind}.${field}: expected ${expected[field]}, got ${actual[field]}`);
  });
  const f5Passed =
    f5Worksheet.budget_compliance.budget_compliance_passed &&
    f5Worksheet.variants.length === EXPECTED_A12.length && mismatches.length === 0 &&
    f5Worksheet.evidence_separation.automated_correctness.status === "REVIEW_REQUIRED" &&
    f5Worksheet.evidence_separation.live_provider_generation.status === "NOT_RUN" &&
    f5Worksheet.evidence_separation.human_gm_observations.status === "NOT_RUN" &&
    f5Worksheet.evidence_separation.actual_table_evidence.status === "NOT_RUN";

  const check9: OfflineCheckResult = {
    check_id: "batch9_f5_damage_hazard_exposure_worksheet",
    acceptance_cases: ["A12"],
    batch: "Batch 9",
    status: f5Passed ? "PASS" : "FAIL",
    summary: f5Passed
      ? "Roster budget, focused and overlapping pressure, area exposure, HP ratios and threshold flags match the fixed fixture. Exposure still requires GM review."
      : `F5 worksheet failed: ${mismatches.join("; ") || "budget, variant count or evidence status mismatch"}.`,
    details: f5Worksheet.variants.map(
      v => `${v.variant_id}: single_target=${v.declared_single_target_pressure}, party_exposure=${v.declared_total_party_exposure}, exceeds_lethality=${v.exceeds_single_pc_lethality_limit}, outside_roster_dpr=${v.includes_damage_outside_base_roster_dpr}`
    ),
  };

  const checks = [check4, check5, check6, check7, check8, check9];
  const passedCount = checks.filter(c => c.status === "PASS").length;
  const allPassed = passedCount === checks.length;

  return OfflineEvaluationReportSchema.parse({
    version: 1,
    suite_id: "batch9-offline-fixed-set-v1",
    fixture_hashes: {
      a01_pacing_scenarios: sha256Canonical(a01Scenarios),
      integrated_evaluation_state: sha256Canonical(integratedState),
      canonical_flow_plan: cardComparison.plan_sha256,
      a12_f5_worksheet_input: f5Worksheet.input_sha256,
    },
    checks,
    parity_surfaces: paritySurfaces,
    f5_worksheet: f5Worksheet,
    card_comparison: cardComparison,
    all_automated_checks_passed: allPassed,
    evidence_separation: {
      automated_correctness: {
        status: allPassed ? "PASS" : "FAIL",
        passed_count: passedCount,
        total_count: checks.length,
        summary: `${passedCount}/${checks.length} offline automated checks passed against fixed synthetic fixtures with zero provider calls.`,
      },
      human_gm_observations: {
        status: "NOT_RUN",
        reason:
          "No human GM path reviews have been conducted. Existing repo fixtures are synthetic software fixtures or pre-v2 legacy diagnostics; actual completed v2 packets and 3-5 real GMs are required under docs/COMBAT_FLOW_HUMAN_REVIEW_PROTOCOL.md.",
      },
      actual_table_evidence: {
        status: "NOT_RUN",
        reason:
          "No actual table playtests with players have been conducted. Use docs/TABLE_PLAYTEST_INSTRUMENT.md to record real sessions separately.",
      },
      live_provider_generation: {
        status: "NOT_RUN",
        reason: "Offline evaluation strictly prohibits external provider encounter generation and secret reads.",
      },
    },
  });
}

export function renderOfflineEvaluationReportMarkdown(report: OfflineEvaluationReport): string {
  const hashRows = Object.entries(report.fixture_hashes).map(([k, v]) => `| \`${k}\` | \`${v}\` |`);
  const checkRows = report.checks.map(
    c => `| \`${c.check_id}\` | ${c.batch} | ${c.acceptance_cases.join(", ")} | **${c.status}** | ${c.summary} |`
  );
  const parityRows = report.parity_surfaces.map(
    p => `| \`${p.surface}\` | **${p.passed ? "PASS" : "FAIL"}** | ${p.missing_invariants.length ? p.missing_invariants.join("; ") : "None"} |`
  );

  return [
    "# Batch 9 Offline Evaluation Report & Reproducible Artifacts",
    "",
    "This report is generated deterministically from fixed existing software fixtures with **zero external provider calls**.",
    "",
    "## 1. Evidence Separation Summary",
    "",
    "| Evidence Category | Status | Scope / Notes |",
    "| --- | --- | --- |",
    `| **Automated correctness (offline synthetic fixtures)** | **${report.evidence_separation.automated_correctness.status}** (${report.evidence_separation.automated_correctness.passed_count}/${report.evidence_separation.automated_correctness.total_count}) | ${report.evidence_separation.automated_correctness.summary} |`,
    `| **Human GM observations (path review)** | **${report.evidence_separation.human_gm_observations.status}** | ${report.evidence_separation.human_gm_observations.reason} |`,
    `| **Actual table evidence (player playtests)** | **${report.evidence_separation.actual_table_evidence.status}** | ${report.evidence_separation.actual_table_evidence.reason} |`,
    `| **Live provider encounter generation** | **${report.evidence_separation.live_provider_generation.status}** | ${report.evidence_separation.live_provider_generation.reason} |`,
    "",
    "## 2. Fixed Fixture Provenance & Immutable SHA-256 Digests",
    "",
    "| Fixture Input | SHA-256 |",
    "| --- | --- |",
    ...hashRows,
    "",
    "### Repository Artifact Inventory (Honest Provenance)",
    "- `server/combat/flowFixture.ts` (`flowState()` / `flowFixture()`): canonical synthetic `CombatPlanV2` software fixture (used for A11 card comparison, reference oracle, and parity checks; not an actual generated human-review packet).",
    "- `server/services/handlers/mechanicalBaseline.fixture.ts` (`mechanicalBaseline()`): canonical synthetic Level-5 baseline party/MCD/PPP fixture (used for A01/A12 deterministic `MathEngine` worksheets).",
    "- `examples/fictional-encounter/briefing.json` & `encounter.md` (*The Bell Beneath Ashfall*): curated prose example without a `CombatPlanV2` payload.",
    "- `Generated/Diagnostics/{Cursed_Swarm,Eldritch_Inquisitors,Shadow-Bound_Titan}`: private/denylisted pre-CombatFlowV2 legacy diagnostic outputs lacking `CombatPlanV2`; excluded from public release and unsuitable as completed v2 human-review packets.",
    "- `docs/COMBAT_FLOW_HUMAN_REVIEW_PROTOCOL.md` & `docs/COMBAT_FLOW_HUMAN_REVIEW_RESULTS.md`: prepared GM path-review protocol and blank `NOT_RUN` results sheet.",
    "- `docs/TABLE_PLAYTEST_INSTRUMENT.md`: Batch 9 blank `NOT_RUN` table-playtest recording instrument for actual decisions, confusion, control effects, and GM lookup burden.",
    "",
    "## 3. Offline Automated Check Matrix (Batches 4-9)",
    "",
    "| Check ID | Batch | Cases | Status | Summary |",
    "| --- | --- | --- | --- | --- |",
    ...checkRows,
    "",
    "### Multi-Format Export & Archive Parity Matrix (Batch 8 / A11)",
    "| Output Surface | Status | Missing Invariants |",
    "| --- | --- | --- |",
    ...parityRows,
    "",
    "## 4. Reproducible F5 Worksheet Artifact (A12)",
    "",
    renderF5WorksheetMarkdown(report.f5_worksheet).trimEnd(),
    "",
    "## 5. Deterministic Old vs. New Structural Card Comparison Artifact (A11)",
    "",
    renderCardComparisonMarkdown(report.card_comparison).trimEnd(),
    "",
    "## 6. Human GM Review & Actual Table Playtest Status (`NOT_RUN`)",
    "",
    "- **GM Path Review (A11 old vs. new cards):** `NOT_RUN`. Follow [COMBAT_FLOW_HUMAN_REVIEW_PROTOCOL.md](COMBAT_FLOW_HUMAN_REVIEW_PROTOCOL.md) and record sessions in [COMBAT_FLOW_HUMAN_REVIEW_RESULTS.md](COMBAT_FLOW_HUMAN_REVIEW_RESULTS.md) once actual completed version-2 packets and 3-5 real GMs are available.",
    "- **Table Playtests (A01-A05, A10-A12):** `NOT_RUN`. Record actual player/GM decisions, confusion, control effects, and GM lookup burden in [TABLE_PLAYTEST_INSTRUMENT.md](TABLE_PLAYTEST_INSTRUMENT.md). Never merge table playtest records with GM path reviews or automated checks.",
  ].join("\n") + "\n";
}
