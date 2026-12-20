import { createHash } from "node:crypto";
import { load } from "cheerio";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as projection from "../../src/utils/encounterResult.js";
import * as standalone from "../services/htmlEngine.js";
import * as exports from "../utils/exportBuilders.js";
import { buildObsidianMarkdown } from "../utils/exportBuilders.js";
import * as worksheet from "./evaluationWorksheet.js";
import { mapEncounterResult } from "../../src/utils/encounterResult.js";
import { buildFixedA12F5WorksheetInput, buildFixedIntegratedEvaluationState } from "./evaluationFixtures.js";
import {
  buildF5Worksheet,
  F5WorksheetInputSchema,
  renderF5WorksheetMarkdown,
  sha256Canonical,
} from "./evaluationWorksheet.js";
import {
  CardComparisonReportSchema,
  compareCombatCardPresentations,
  CURRENT_PRESENTATION_PROVENANCE,
  HISTORICAL_BASELINE_PROVENANCE,
  renderCardComparisonMarkdown,
} from "./cardComparisonHarness.js";
import {
  renderOfflineEvaluationReportMarkdown,
  runOfflineEvaluationSuite,
} from "./evaluationSuite.js";
import {
  createBlankPlaytestInstrument,
  PlaytestSessionRecordSchema,
  renderPlaytestInstrumentMarkdown,
} from "./playtestInstrument.js";
import { captainTurn, flowState } from "./flowFixture.js";
import { advance, emptyMemory, type Frame } from "./testing/referenceModel.js";

afterEach(() => { vi.restoreAllMocks(); });

function baseFrame(plan: ReturnType<typeof flowState>["combat_plan"], round: number, factOverrides: Record<string, boolean> = {}): Frame {
  return {
    round,
    window: captainTurn(),
    occurrence: round,
    facts: {
      ...Object.fromEntries(plan.observations.map(({ id }) => [id, id === "chain_reachable"])),
      ...factOverrides,
    },
    unavailable: [],
    remaining: { "Captain:action": 1 },
    committed: [],
    initiate: [],
    results: {},
  };
}

describe("Batch 9 (A12 / F5): reproducible damage, overlapping hazard & area exposure worksheet", () => {
  it("S4 separates area responses by cost, timing and effect and prints their assumptions", () => {
    const report = buildF5Worksheet(buildFixedA12F5WorksheetInput());
    const options = report.variants.find(variant => variant.kind === "area_exposure")?.available_responses;
    expect(options?.find(option => option.response === "Dodge")).toMatchObject({
      action_or_resource_cost: expect.stringMatching(/action/i), timing_window: expect.stringMatching(/before/i),
      mitigation_scope: expect.stringMatching(/advantage.*Dexterity sav/i),
    });
    expect(options?.find(option => option.response === "Absorb Elements")).toMatchObject({
      action_or_resource_cost: expect.stringMatching(/reaction.*slot/i), timing_window: expect.stringMatching(/taking fire damage/i),
      mitigation_scope: expect.stringMatching(/resistance.*fire/i),
    });
    expect(options?.find(option => option.response === "Evasion")).toMatchObject({
      action_or_resource_cost: expect.stringMatching(/passive/i), timing_window: expect.stringMatching(/Dexterity sav/i),
      mitigation_scope: expect.stringMatching(/no damage on success.*half on failure/i),
    });
    const markdown = renderF5WorksheetMarkdown(report);
    for (const variant of report.variants) {
      for (const option of variant.available_responses) expect(markdown).toContain(option.assumptions);
    }
  });

  it("computes deterministic, reproducible F5 pressure across focused opening, overlapping hazard, and area exposure while separating budget compliance from survival claims", () => {
    const input = buildFixedA12F5WorksheetInput();
    const reportA = buildF5Worksheet(input);
    const reportB = buildF5Worksheet(structuredClone(input));

    expect(reportA.input_sha256).toBe(reportB.input_sha256);
    expect(renderF5WorksheetMarkdown(reportA)).toBe(renderF5WorksheetMarkdown(reportB));

    // Actor budget compliance passes against deterministic MathEngine targets.
    expect(reportA.budget_compliance.budget_compliance_passed).toBe(true);
    expect(reportA.budget_compliance.roster_hp_matches_target).toBe(true);
    expect(reportA.budget_compliance.roster_within_dpr_target_band).toBe(true);
    expect(reportA.budget_compliance.roster_within_safe_dpr_ceiling).toBe(true);
    expect(reportA.budget_compliance.boundary_statement).toContain("does not prove");

    // Focused opening, overlapping hazard, and area exposure are all evaluated with responses.
    const focused = reportA.variants.find(variant => variant.kind === "focused_opening");
    const overlapping = reportA.variants.find(variant => variant.kind === "overlapping_hazard");
    const area = reportA.variants.find(variant => variant.kind === "area_exposure");
    if (!focused || !overlapping || !area) throw new Error("Expected all three A12 variants.");

    expect(focused.declared_actor_damage_on_primary_target).toBe(reportA.budget_compliance.declared_roster_dpr);
    expect(focused.includes_damage_outside_base_roster_dpr).toBe(false);
    expect(focused.exceeds_single_pc_lethality_limit).toBe(true);
    expect(focused.available_responses.length).toBeGreaterThanOrEqual(2);

    expect(overlapping.declared_hazard_or_env_damage_on_primary_target).toBe(14);
    expect(overlapping.declared_single_target_pressure).toBe(focused.declared_single_target_pressure + 14);
    expect(overlapping.includes_damage_outside_base_roster_dpr).toBe(true);
    expect(overlapping.exceeds_exposed_pc_current_hp).toBe(true);
    expect(overlapping.overlap_above_roster_dpr_budget).toBe(14);

    expect(area.exposed_pc_count).toBe(3);
    expect(area.declared_single_target_pressure).toBe(18);
    expect(area.declared_total_party_exposure).toBe(54);
    expect(area.available_responses.some(r => r.effect_type === "reposition")).toBe(true);

    // Budget compliance passes, yet exposure flags REVIEW_REQUIRED - never conflated with survival proof.
    expect(reportA.evidence_separation.automated_correctness.status).toBe("REVIEW_REQUIRED");
    expect(reportA.evidence_separation.human_gm_observations.status).toBe("NOT_RUN");
    expect(reportA.evidence_separation.actual_table_evidence.status).toBe("NOT_RUN");
    expect(reportA.evidence_separation.live_provider_generation.status).toBe("NOT_RUN");

    const md = renderF5WorksheetMarkdown(reportA);
    expect(md).toContain("Actor Budget Compliance vs. Survival Claims");
    expect(md).toContain("Human GM observations:** NOT_RUN");
    expect(md).toContain("Actual table evidence:** NOT_RUN");
    expect(md).toContain("Live provider generation:** NOT_RUN");
  });

  it("flags FAIL on budget compliance when roster DPR exceeds independent safe ceiling or HP drifts", () => {
    const input = buildFixedA12F5WorksheetInput();
    input.roster[0].dpr = input.math_targets.max_safe_dpr + 10;
    const report = buildF5Worksheet(input);

    expect(report.budget_compliance.roster_within_safe_dpr_ceiling).toBe(false);
    expect(report.budget_compliance.budget_compliance_passed).toBe(false);
    expect(report.evidence_separation.automated_correctness.status).toBe("FAIL");
  });

  it("rejects incomplete F5 worksheet inputs missing required exposure variants", () => {
    const input = buildFixedA12F5WorksheetInput();
    input.variants = input.variants.filter(v => v.kind !== "area_exposure");
    expect(() => F5WorksheetInputSchema.parse(input)).toThrow(/area_exposure/);
  });
});

describe("Batch 9 (A11): deterministic old/new structural card comparison harness & historical provenance", () => {
  it("S1 matches both original 2eba9c9 renderer outputs for flowState", () => {
    const { rendered } = compareCombatCardPresentations(flowState().combat_plan, "fixture:flowState-v2", {
      kind: "synthetic_fixture", note: "Original renderer digest comparison",
    });
    expect.soft(createHash("sha256").update(rendered.pre_batch8_markdown).digest("hex"))
      .toBe("65fc5b7e5f2117dbe9236a52d5ed5038065b58235524721d6d91d8cc54c1a4f5");
    expect.soft(createHash("sha256").update(rendered.pre_batch8_html).digest("hex"))
      .toBe("1bcc3ba8a69fcbdb4c4b0a4c282244683cd9d3af92ac1aa9142eb166cea2892d");
  });

  it("S6 alternates every protocol slot and rejects a 4:1 assignment", () => {
    const report = compareCombatCardPresentations(flowState().combat_plan, "fixture:flowState-v2", {
      kind: "synthetic_fixture", note: "Protocol template validation",
    });
    expect(report.protocol_assignment_template.map(slot => [slot.session_id, slot.presentation_order])).toEqual([
      ["S01", "pre_batch8_then_batch8"], ["S02", "batch8_then_pre_batch8"], ["S03", "pre_batch8_then_batch8"],
      ["S04", "batch8_then_pre_batch8"], ["S05", "pre_batch8_then_batch8"],
    ]);
    report.protocol_assignment_template[3].presentation_order = "pre_batch8_then_batch8";
    expect(CardComparisonReportSchema.safeParse(report).success).toBe(false);
  });

  it("compares exact pre-Batch-8 (2eba9c9) vs Batch-8 (b8b5a84) layouts on the same immutable plan while preserving every rule", () => {
    const plan = flowState().combat_plan;
    const beforeHash = sha256Canonical(plan);

    const report = compareCombatCardPresentations(plan, "fixture:flowState-v2", {
      kind: "synthetic_fixture",
      note: "Canonical immutable CombatPlanV2 fixture for structural A/B comparison.",
    });

    expect(sha256Canonical(plan)).toBe(beforeHash);
    expect(report.plan_sha256).toBe(beforeHash);
    expect(report.baseline_provenance.source_commit).toBe(HISTORICAL_BASELINE_PROVENANCE.source_commit);
    expect(report.current_provenance.merged_commit).toBe(CURRENT_PRESENTATION_PROVENANCE.merged_commit);

    // Structural differences match historical pre-Batch-8 vs Batch-8 contracts.
    expect(report.baseline_metrics.leading_primary_field_label).toBe("Applies when");
    expect(report.baseline_metrics.has_four_stage_event_headings).toBe(false);
    expect(report.baseline_metrics.has_centralized_shared_rules).toBe(false);
    expect(report.baseline_metrics.repeated_invalid_due_boilerplate_count).toBeGreaterThan(0);

    expect(report.current_metrics.leading_primary_field_label).toBe("Immediate intent & cost");
    expect(report.current_metrics.has_four_stage_event_headings).toBe(true);
    expect(report.current_metrics.has_centralized_shared_rules).toBe(true);
    expect(report.current_metrics.repeated_invalid_due_boilerplate_count).toBe(0);

    // Mechanical rule preservation across old/new HTML & Markdown.
    expect(report.all_rules_preserved).toBe(true);
    expect(report.rule_preservation.length).toBeGreaterThanOrEqual(10);
    expect(report.rule_preservation.every(r => r.parity_passed)).toBe(true);

    // Counterbalanced A/B human protocol slots remain NOT_RUN.
    expect(report.protocol_assignment_template).toHaveLength(5);
    expect(report.protocol_assignment_template.every(s => s.status === "NOT_RUN")).toBe(true);
    expect(report.protocol_assignment_template.map(s => s.presentation_order)).toContain("pre_batch8_then_batch8");
    expect(report.protocol_assignment_template.map(s => s.presentation_order)).toContain("batch8_then_pre_batch8");

    expect(report.evidence_separation.automated_correctness.status).toBe("PASS");
    expect(report.evidence_separation.human_gm_observations.status).toBe("NOT_RUN");
    expect(report.evidence_separation.actual_table_evidence.status).toBe("NOT_RUN");

    const md = renderCardComparisonMarkdown(report);
    expect(md).toContain(beforeHash);
    expect(md).toContain("2eba9c9160e504d77127d8da98cf7a48ec644ee4");
    expect(md).toContain("b8b5a848a17ea6e0da6a1afd00551bc2c265e6fc");
    expect(md).toContain("NOT_RUN");
  });
});

describe("Batch 9: aggregate parity and arithmetic mutations", () => {
  it("S2 rejects another round's instructions under the original heading", async () => {
    const state = buildFixedIntegratedEvaluationState();
    const html = await standalone.generateStandaloneHtml(state.styled_output ?? "", "mutation", buildObsidianMarkdown(state), state);
    const dom = load(html);
    const rounds = dom("#content [data-combat-cards] > article");
    rounds.first().children("dl").html(rounds.eq(1).children("dl").html() ?? "");
    vi.spyOn(standalone, "generateStandaloneHtml").mockResolvedValueOnce(dom.html());
    const report = await runOfflineEvaluationSuite();
    expect(report.parity_surfaces.find(surface => surface.surface === "standalone_html")?.passed).toBe(false);
    expect(report.all_automated_checks_passed).toBe(false);
  });

  it.each(["Captain", "Guard"])("S7 rejects an empty %s tactical cell despite cues elsewhere", async name => {
    const markdown = buildObsidianMarkdown(buildFixedIntegratedEvaluationState());
    const mutated = markdown.replace(new RegExp(`^(\\| ${name} \\|[^\\n]+?\\|[^\\n]+?\\|[^\\n]+?\\|[^\\n]+?\\|)[^\\n]+\\|$`, "m"), "$1 |\n");
    expect(mutated).not.toBe(markdown);
    vi.spyOn(exports, "buildObsidianMarkdown").mockReturnValueOnce(mutated);
    const report = await runOfflineEvaluationSuite();
    expect(report.parity_surfaces.find(surface => surface.surface === "obsidian_markdown")?.passed).toBe(false);
    expect(report.all_automated_checks_passed).toBe(false);
  });

  it.each(["body", "cards", "actor", "first round content"])("S2 rejects missing standalone %s despite intact embedded Markdown", async missing => {
    const state = buildFixedIntegratedEvaluationState();
    const markdown = buildObsidianMarkdown(state);
    const html = await standalone.generateStandaloneHtml(state.styled_output ?? "", "mutation", markdown, state);
    const dom = load(html);
    const payload = dom("script").text();
    expect(payload).toContain("Prepare Cut the gate chain");
    expect(payload).toContain("Interruption:");
    if (missing === "body") dom("#content").html("<main>Empty encounter body</main>");
    if (missing === "cards") dom("#content [data-combat-cards]").remove();
    if (missing === "first round content") dom("#content [data-combat-cards] > article").first().children("dl").wrap("<details></details>");
    if (missing === "actor") dom("#content .stat-block [data-actor-intent]").first().remove();
    expect(dom("script").text()).toBe(payload);
    vi.spyOn(standalone, "generateStandaloneHtml").mockResolvedValueOnce(dom.html());
    const report = await runOfflineEvaluationSuite();
    expect(report.parity_surfaces.find(surface => surface.surface === "standalone_html")?.passed).toBe(false);
    expect(report.all_automated_checks_passed).toBe(false);
  });

  it("S2 fails when the shared live/archive mapper drops the encounter", async () => {
    const result = mapEncounterResult(buildFixedIntegratedEvaluationState());
    vi.spyOn(projection, "mapEncounterResult").mockReturnValue({ ...result, htmlContent: "<main>Empty</main>" });
    const report = await runOfflineEvaluationSuite();
    expect(report.parity_surfaces.find(surface => surface.surface === "archive_live_projection")?.passed).toBe(false);
    expect(report.all_automated_checks_passed).toBe(false);
  });

  it.each([
    ["focused_opening", { declared_single_target_pressure: 89 }],
    ["overlapping_hazard", { overlap_above_roster_dpr_budget: 0 }],
    ["area_exposure", { declared_total_party_exposure: 18 }],
    ["area_exposure", { includes_damage_outside_base_roster_dpr: false }],
  ] as const)("S3 rejects incorrect %s results in the aggregate report: %j", async (kind, change) => {
    const mutated = buildF5Worksheet(buildFixedA12F5WorksheetInput());
    const variant = mutated.variants.find(entry => entry.kind === kind);
    if (!variant) throw new Error(`Missing ${kind} fixture`);
    Object.assign(variant, change);
    vi.spyOn(worksheet, "buildF5Worksheet").mockReturnValueOnce(mutated);
    const report = await runOfflineEvaluationSuite();
    expect(report.checks.find(check => check.acceptance_cases.includes("A12"))?.status).toBe("FAIL");
    expect(report.all_automated_checks_passed).toBe(false);
    expect(report.evidence_separation.automated_correctness).toMatchObject({ status: "FAIL", passed_count: 5 });
  });

});

describe("Batch 9: offline fixed-set evaluation suite (Batches 4-9 + export/archive parity + reference oracle)", () => {
  it("passes all offline checks against fixed existing fixtures and separates automated vs NOT_RUN human/table evidence", async () => {
    const report = await runOfflineEvaluationSuite();

    expect(report.all_automated_checks_passed).toBe(true);
    expect(report.checks).toHaveLength(6);
    for (const check of report.checks) {
      expect(check.status, `Check ${check.check_id}: ${check.summary}`).toBe("PASS");
    }

    // All 6 HTML / Markdown / VTT / Obsidian / standalone / archive surfaces pass parity.
    expect(report.parity_surfaces).toHaveLength(6);
    for (const surface of report.parity_surfaces) {
      expect(surface.passed, `Surface ${surface.surface} missing: ${surface.missing_invariants.join(", ")}`).toBe(true);
    }

    // Also verify frontend live/archive projection (mapEncounterResult) matches server parity invariants.
    const state = buildFixedIntegratedEvaluationState();
    const projected = mapEncounterResult(state, "batch9-projected");
    expect(projected.htmlContent).toContain("Immediate intent &amp; cost");
    expect(projected.htmlContent).toContain("Preparation:");
    expect(projected.htmlContent).toContain("Warning:");
    expect(projected.htmlContent).toContain("Due action:");
    expect(projected.htmlContent).toContain("Interruption:");
    expect(projected.htmlContent).toContain("Prevent initiation (temporary)");
    expect(projected.htmlContent).toContain("Cancel pending");
    expect(projected.htmlContent).toContain("Permanently disable unstarted");
    expect(projected.htmlContent).toContain("Shared rules");
    expect(projected.htmlContent).toContain("Prepare Cut the gate chain");

    expect(report.evidence_separation.automated_correctness.status).toBe("PASS");
    expect(report.evidence_separation.human_gm_observations.status).toBe("NOT_RUN");
    expect(report.evidence_separation.actual_table_evidence.status).toBe("NOT_RUN");
    expect(report.evidence_separation.live_provider_generation.status).toBe("NOT_RUN");

    const md = renderOfflineEvaluationReportMarkdown(report);
    expect(md).toContain("Evidence Separation Summary");
    expect(md).toContain("batch6_limited_defenses_and_persistence");
    expect(md).toContain("batch7_motives_social_exits_and_fallbacks");
    expect(md).toContain("batch8_four_stage_cards_and_export_parity");
    expect(md).toContain("batch9_f5_damage_hazard_exposure_worksheet");
    expect(md).toContain("**NOT_RUN**");
  });

  it("verifies all 9 CombatPlanV2 protocol path cases via test-only referenceModel oracle", () => {
    const plan = flowState().combat_plan;

    // 1. Delayed consequential event: initiation -> pending -> due -> failed execution resolves once.
    const r1 = advance(plan, emptyMemory(), { ...baseFrame(plan, 1), initiate: ["cut_chain"] });
    expect(r1.memory.events.cut_chain).toEqual({ status: "pending", due: 2 });
    const r2Fail = advance(plan, r1.memory, { ...baseFrame(plan, 2), results: { cut_chain: "failure" } });
    expect(r2Fail.memory.events.cut_chain?.status).toBe("resolved");
    expect(r2Fail.memory.effects).toContain("Miss: no damage. Resolve this attempt; the gate remains open.");

    // 2. Temporary prevention before starting keeps event not_started; clearing allows initiation.
    const blocked = advance(plan, emptyMemory(), {
      ...baseFrame(plan, 1, { chain_secured: true }),
      initiate: ["cut_chain"],
    });
    expect(blocked.memory.events.cut_chain).toBeUndefined();
    const unblocked = advance(plan, blocked.memory, { ...baseFrame(plan, 1), initiate: ["cut_chain"] });
    expect(unblocked.memory.events.cut_chain).toEqual({ status: "pending", due: 2 });

    // 3. Pending disruption cancels permanently even after actor recovers.
    const disrupted = advance(plan, r1.memory, baseFrame(plan, 2, { captain_unavailable: true }));
    expect(disrupted.memory.events.cut_chain?.status).toBe("cancelled");
    const recovered = advance(plan, disrupted.memory, { ...baseFrame(plan, 3), initiate: ["cut_chain"] });
    expect(recovered.memory.events.cut_chain?.status).toBe("cancelled");

    // 4. Permanent disable before initiation marks unstarted event unavailable.
    const disabled = advance(plan, emptyMemory(), {
      ...baseFrame(plan, 1, { gate_bypassed: true }),
      initiate: ["cut_chain"],
    });
    expect(disabled.memory.events.cut_chain?.status).toBe("unavailable");

    // 5. Overlapping conditions follow explicit command priority order without conflict.
    const overlap = advance(plan, emptyMemory(), baseFrame(plan, 1, { chain_secured: true, gate_bypassed: true }));
    expect(overlap.selected).toContain("bypass_move");
    expect(overlap.selected).not.toContain("secured_captain");

    // 6. Invalid due execution cancels permanently rather than delaying to a later round.
    const invalidDue = advance(plan, r1.memory, baseFrame(plan, 2, { chain_reachable: false }));
    expect(invalidDue.memory.events.cut_chain?.status).toBe("cancelled");
    const round3AfterInvalid = advance(plan, invalidDue.memory, baseFrame(plan, 3));
    expect(round3AfterInvalid.memory.events.cut_chain?.status).toBe("cancelled");

    // 7. Early declared terminal exit stops immediately.
    const earlyExit = advance(plan, r1.memory, baseFrame(plan, 2, { prisoner_rescued: true }));
    expect(earlyExit.terminal).toBe("End combat immediately; the prisoner escapes safely.");

    // 8. Prolonged combat beyond planned rounds uses continuing_commands without resetting cancelled events.
    const prolonged = advance(plan, disrupted.memory, baseFrame(plan, 4));
    expect(prolonged.selected).toContain("overflow_captain");
    expect(prolonged.memory.events.cut_chain?.status).toBe("cancelled");

    // 9. Authored slot reuse: a resolved/cancelled event cannot restart on its own; a separate authored event may use slot 1.
    const secondEvent = {
      ...plan.events[0],
      id: "cut_chain_retry",
      name: "Second authored chain cut",
      slot: 1 as const,
      when: { facts: plan.events[0].when.facts, events: [{ event: "cut_chain", status: "resolved" as const }] },
    };
    const reusePlan = {
      ...plan,
      events: [...plan.events, secondEvent],
      rounds: plan.rounds.map(r => (r.round === 2 ? { ...r, primary: { ...r.primary, initiates: ["cut_chain_retry"] } } : r)),
    };
    const reuseR2 = advance(reusePlan, r2Fail.memory, { ...baseFrame(reusePlan, 2), initiate: ["cut_chain_retry"] });
    expect(reuseR2.memory.events.cut_chain?.status).toBe("resolved");
    expect(reuseR2.memory.events.cut_chain_retry).toEqual({ status: "pending", due: 3 });
  });
});

function buildValidCompletedPlaytestFixture() {
  const blank = createBlankPlaytestInstrument().sessions[0];
  return {
    ...blank,
    status: "COMPLETED" as const,
    encounter_id: "real-v2-encounter-01",
    output_sha256: "a".repeat(64),
    presentation_variant: "batch8_four_stage_v2" as const,
    session_date: "2026-12-10",
    table_context: {
      gm_identifier: "GM-01",
      gm_experience: "5 years 5e",
      player_count: 4,
      party_summary: "4x Lv5 balanced party",
      actual_rounds: 3,
      combat_minutes: 42,
      terrain_mode_and_placement_notes: "Terrain suggestions on; buttress placed beside west pier.",
    },
    actual_decisions: [
      {
        round: 1,
        window_or_turn: "PC Fighter turn",
        actor_or_pc: "Fighter",
        situation: "Captain braced at the gate chain with visible tell.",
        actual_decision: "Shoved Guard away and secured the chain instead of attacking Captain.",
        alternatives_considered: "Focused melee burst on Captain.",
        meaningful_choice_observed: true,
        notes: "Visible tell prompted objective play.",
      },
    ],
    confusion_log: [
      {
        round: 2,
        trigger_section: "Slot 1 Interruption",
        who: "gm" as const,
        confusion_description: "Briefly checked whether incapacitating Captain allowed retry next round.",
        observer_interruption_required: false,
        severity: "minor" as const,
        resolution: "Confirmed Cancel pending is permanent from primary card.",
      },
    ],
    control_effects_and_progress: [
      {
        round: 1,
        effect_or_tactic: "Push mastery",
        target: "Captain",
        defense_cue_noticed: true,
        resistance_or_cost_applied: "Captain spent 1/round Reaction (Braced Footing) to reduce push by 10 ft.",
        progress_persisted: true,
        silent_reset_or_erasure_incident: false,
        notes: "Second Push succeeded cleanly once Reaction was spent.",
      },
    ],
    gm_lookup_burden: {
      first_legal_directive_seconds: 28,
      event_mechanics_lookups_outside_primary_card: 0,
      full_chart_requests: 0,
      ordinary_rulebook_or_stat_block_lookups: 2,
      lookup_events: [
        {
          round: 1,
          target_looked_up: "Grapple escape DC",
          category: "rulebook_or_stat_block" as const,
          duration_seconds: 12,
          reason: "Checked standard grapple rule.",
        },
      ],
    },
    f5_and_social_observations: {
      opening_pressure_notes: "Focused opening threatened caster; Shield mitigated one hit.",
      overlapping_hazard_or_area_notes: "Optional buttress did not overlap Round 1 spawn.",
      pc_responses_actually_used: "Shield reaction + Fighter shove.",
      social_or_motive_exit_notes: "Party secured chain and opened parley in Round 3.",
    },
    debrief: {
      hardest_to_find: "Continuing combat transition",
      conditional_slot_mistaken_for_active: false,
      meaningful_decision_moments: "Round 1 chain vs burst choice",
      clarity_rating_1_to_5: 4,
      pacing_rating_1_to_5: 4,
      reading_effort_1_to_5: 2,
      observer_notes_separate_from_gm: "GM scanned primary card without opening full chart.",
    },
  };
}

describe("Batch 9: table-playtest recording instrument", () => {
  it("S5 rejects every individual observation in a NOT_RUN slot, including zero and false", () => {
    const blank = createBlankPlaytestInstrument().sessions[0];
    const completed = buildValidCompletedPlaytestFixture();
    for (const group of ["table_context", "gm_lookup_burden", "f5_and_social_observations", "debrief"] as const) {
      for (const [field, value] of Object.entries(completed[group])) {
        const record = { ...blank, [group]: { ...blank[group], [field]: value } };
        expect.soft(PlaytestSessionRecordSchema.safeParse(record).success, `${group}.${field}`).toBe(false);
      }
    }
    for (const field of ["encounter_id", "output_sha256", "presentation_variant", "session_date", "actual_decisions", "confusion_log", "control_effects_and_progress"] as const) {
      expect.soft(PlaytestSessionRecordSchema.safeParse({ ...blank, [field]: completed[field] }).success, field).toBe(false);
    }
  });

  it.each([{ encounter_id: null }, { encounter_id: "  " }, { actual_decisions: [] }])(
    "S5 rejects incomplete COMPLETED evidence: %j", change => {
      expect(PlaytestSessionRecordSchema.safeParse({ ...buildValidCompletedPlaytestFixture(), ...change }).success).toBe(false);
    }
  );

  it("S5 accepts a completed record separately but not in a blank packet", () => {
    const packet = createBlankPlaytestInstrument();
    packet.sessions[0] = PlaytestSessionRecordSchema.parse(buildValidCompletedPlaytestFixture());
    expect(() => renderPlaytestInstrumentMarkdown(packet)).toThrow(/NOT_RUN/);
  });

  it("produces a blank NOT_RUN 5-session recording packet covering decisions, confusion, control effects, and GM lookup burden", () => {
    const packet = createBlankPlaytestInstrument();
    expect(packet.sessions).toHaveLength(5);
    expect(packet.sessions.every(s => s.status === "NOT_RUN" && s.mode === "table_playtest")).toBe(true);
    expect(packet.evidence_separation.human_gm_observations.status).toBe("NOT_RUN");
    expect(packet.evidence_separation.actual_table_evidence.status).toBe("NOT_RUN");
    expect(packet.evidence_separation.live_provider_generation.status).toBe("NOT_RUN");

    const md = renderPlaytestInstrumentMarkdown(packet);
    expect(md).toContain("Status: `NOT_RUN`");
    expect(md).toContain("Actual Decisions Log");
    expect(md).toContain("Confusion & Critical Incident Log");
    expect(md).toContain("Control Effects, Defense Cues & Lasting Progress Log");
    expect(md).toContain("GM Lookup Burden Log");
    expect(md).toContain("Opening Pressure (F5) & Motive / Social Exit Observations");
  });

  it("enforces strict NOT_RUN blankness and COMPLETED completeness invariants on playtest records", () => {
    const blank = createBlankPlaytestInstrument().sessions[0];

    expect(() =>
      PlaytestSessionRecordSchema.parse({
        ...blank,
        table_context: { ...blank.table_context, player_count: 4 },
      })
    ).toThrow(/NOT_RUN/);

    expect(() =>
      PlaytestSessionRecordSchema.parse({
        ...blank,
        status: "COMPLETED",
      })
    ).toThrow(/COMPLETED/);

    const validCompleted = PlaytestSessionRecordSchema.parse(buildValidCompletedPlaytestFixture());
    expect(validCompleted.status).toBe("COMPLETED");
  });
});
