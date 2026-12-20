import { z } from "zod";
import { NotRunEvidenceSlotSchema } from "./evaluationWorksheet.js";

export const PlaytestDecisionEntrySchema = z.object({
  round: z.number().int().min(1),
  window_or_turn: z.string().min(1),
  actor_or_pc: z.string().min(1),
  situation: z.string().min(1),
  actual_decision: z.string().trim().min(1),
  alternatives_considered: z.string().min(1),
  meaningful_choice_observed: z.boolean(),
  notes: z.string(),
});

export const PlaytestConfusionEntrySchema = z.object({
  round: z.number().int().min(1),
  trigger_section: z.string().min(1),
  who: z.enum(["gm", "players", "both"]),
  confusion_description: z.string().min(1),
  observer_interruption_required: z.boolean(),
  severity: z.enum(["minor", "moderate", "critical_incident"]),
  resolution: z.string().min(1),
});

export const PlaytestControlEffectEntrySchema = z.object({
  round: z.number().int().min(1),
  effect_or_tactic: z.string().min(1),
  target: z.string().min(1),
  defense_cue_noticed: z.boolean(),
  resistance_or_cost_applied: z.string().min(1),
  progress_persisted: z.boolean(),
  silent_reset_or_erasure_incident: z.boolean(),
  notes: z.string(),
});

export const PlaytestLookupEventSchema = z.object({
  round: z.number().int().min(1),
  target_looked_up: z.string().min(1),
  category: z.enum(["event_outside_primary", "full_chart", "rulebook_or_stat_block"]),
  duration_seconds: z.number().nonnegative().nullable(),
  reason: z.string().min(1),
});

export const PlaytestSessionRecordSchema = z.object({
  session_id: z.string().regex(/^P\d{2}$/),
  mode: z.literal("table_playtest"),
  status: z.enum(["NOT_RUN", "COMPLETED"]),
  acceptance_case_ids: z.array(z.string().min(1)).min(1),
  encounter_id: z.string().nullable(),
  output_sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  presentation_variant: z.enum(["batch8_four_stage_v2", "pre_batch8_inlined_v2"]).nullable(),
  session_date: z.string().nullable(),
  table_context: z.object({
    gm_identifier: z.string().nullable(),
    gm_experience: z.string().nullable(),
    player_count: z.number().int().min(1).nullable(),
    party_summary: z.string().nullable(),
    actual_rounds: z.number().int().min(1).nullable(),
    combat_minutes: z.number().positive().nullable(),
    terrain_mode_and_placement_notes: z.string().nullable(),
  }),
  actual_decisions: z.array(PlaytestDecisionEntrySchema),
  confusion_log: z.array(PlaytestConfusionEntrySchema),
  control_effects_and_progress: z.array(PlaytestControlEffectEntrySchema),
  gm_lookup_burden: z.object({
    first_legal_directive_seconds: z.number().nonnegative().nullable(),
    event_mechanics_lookups_outside_primary_card: z.number().int().nonnegative().nullable(),
    full_chart_requests: z.number().int().nonnegative().nullable(),
    ordinary_rulebook_or_stat_block_lookups: z.number().int().nonnegative().nullable(),
    lookup_events: z.array(PlaytestLookupEventSchema),
  }),
  f5_and_social_observations: z.object({
    opening_pressure_notes: z.string().nullable(),
    overlapping_hazard_or_area_notes: z.string().nullable(),
    pc_responses_actually_used: z.string().nullable(),
    social_or_motive_exit_notes: z.string().nullable(),
  }),
  debrief: z.object({
    hardest_to_find: z.string().nullable(),
    conditional_slot_mistaken_for_active: z.boolean().nullable(),
    meaningful_decision_moments: z.string().nullable(),
    clarity_rating_1_to_5: z.number().int().min(1).max(5).nullable(),
    pacing_rating_1_to_5: z.number().int().min(1).max(5).nullable(),
    reading_effort_1_to_5: z.number().int().min(1).max(5).nullable(),
    observer_notes_separate_from_gm: z.string().nullable(),
  }),
}).superRefine((record, ctx) => {
  if (record.status === "NOT_RUN") {
    const { lookup_events, ...lookupCounts } = record.gm_lookup_burden;
    const hasEntries =
      record.actual_decisions.length > 0 ||
      record.confusion_log.length > 0 ||
      record.control_effects_and_progress.length > 0 ||
      lookup_events.length > 0;
    const hasMeasurements = [
      record.encounter_id, record.output_sha256, record.presentation_variant, record.session_date,
      ...Object.values(record.table_context), ...Object.values(lookupCounts),
      ...Object.values(record.f5_and_social_observations), ...Object.values(record.debrief),
    ].some(value => value !== null);
    if (hasEntries || hasMeasurements) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "NOT_RUN playtest slots must remain blank with no recorded entries or measurements.",
      });
    }
  } else {
    if (
      !record.encounter_id?.trim() ||
      !record.actual_decisions.length ||
      !record.session_date?.trim() ||
      !record.output_sha256 ||
      record.table_context.player_count === null ||
      record.table_context.actual_rounds === null ||
      record.table_context.combat_minutes === null ||
      record.gm_lookup_burden.event_mechanics_lookups_outside_primary_card === null
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "COMPLETED playtest records require encounter_id, at least one actual decision, session_date, immutable output_sha256, player_count, actual_rounds, combat_minutes, and event lookup count.",
      });
    }
  }
});

export const PlaytestInstrumentPacketSchema = z.object({
  version: z.literal(1),
  instrument_id: z.string().min(1),
  prepared_for_batch: z.literal("Batch 9"),
  related_gm_path_review_protocol: z.string().min(1),
  non_mixing_rules: z.array(z.string().min(1)).min(3),
  sessions: z.array(PlaytestSessionRecordSchema).min(1).refine(
    sessions => sessions.every(session => session.status === "NOT_RUN"),
    "Blank instrument accepts only NOT_RUN slots. Store completed session records separately."
  ),
  evidence_separation: z.object({
    automated_correctness_reference: z.string().min(1),
    human_gm_observations: NotRunEvidenceSlotSchema,
    actual_table_evidence: NotRunEvidenceSlotSchema,
    live_provider_generation: NotRunEvidenceSlotSchema,
  }),
});

export type PlaytestSessionRecord = z.infer<typeof PlaytestSessionRecordSchema>;
export type PlaytestInstrumentPacket = z.infer<typeof PlaytestInstrumentPacketSchema>;

function blankSession(sessionId: string, acceptanceCaseIds: string[]): PlaytestSessionRecord {
  return PlaytestSessionRecordSchema.parse({
    session_id: sessionId,
    mode: "table_playtest",
    status: "NOT_RUN",
    acceptance_case_ids: acceptanceCaseIds,
    encounter_id: null,
    output_sha256: null,
    presentation_variant: null,
    session_date: null,
    table_context: {
      gm_identifier: null,
      gm_experience: null,
      player_count: null,
      party_summary: null,
      actual_rounds: null,
      combat_minutes: null,
      terrain_mode_and_placement_notes: null,
    },
    actual_decisions: [],
    confusion_log: [],
    control_effects_and_progress: [],
    gm_lookup_burden: {
      first_legal_directive_seconds: null,
      event_mechanics_lookups_outside_primary_card: null,
      full_chart_requests: null,
      ordinary_rulebook_or_stat_block_lookups: null,
      lookup_events: [],
    },
    f5_and_social_observations: {
      opening_pressure_notes: null,
      overlapping_hazard_or_area_notes: null,
      pc_responses_actually_used: null,
      social_or_motive_exit_notes: null,
    },
    debrief: {
      hardest_to_find: null,
      conditional_slot_mistaken_for_active: null,
      meaningful_decision_moments: null,
      clarity_rating_1_to_5: null,
      pacing_rating_1_to_5: null,
      reading_effort_1_to_5: null,
      observer_notes_separate_from_gm: null,
    },
  });
}

export function createBlankPlaytestInstrument(): PlaytestInstrumentPacket {
  return PlaytestInstrumentPacketSchema.parse({
    version: 1,
    instrument_id: "batch9-table-playtest-instrument-v1",
    prepared_for_batch: "Batch 9",
    related_gm_path_review_protocol: "docs/COMBAT_FLOW_HUMAN_REVIEW_PROTOCOL.md",
    non_mixing_rules: [
      "Keep actual table playtest evidence strictly separate from automated software checks and GM-only path reviews.",
      "Leave unconducted sessions explicitly NOT_RUN; use a dash (-) for uncollected values, never zero.",
      "Do not substitute synthetic software test fixtures for actual completed version-2 generated packets when running table playtests.",
      "Keep event-mechanics lookups outside the primary card and full-chart requests separate from ordinary rulebook/stat-block lookups.",
    ],
    sessions: [
      blankSession("P01", ["A01"]),
      blankSession("P02", ["A02", "A03"]),
      blankSession("P03", ["A04"]),
      blankSession("P04", ["A05", "A10"]),
      blankSession("P05", ["A11", "A12"]),
    ],
    evidence_separation: {
      automated_correctness_reference:
        "See offline evaluation suite (server/combat/evaluationSuite.ts) for deterministic software verification only.",
      human_gm_observations: {
        status: "NOT_RUN",
        reason: "GM-only path reviews are tracked separately in docs/COMBAT_FLOW_HUMAN_REVIEW_RESULTS.md and have not been conducted.",
      },
      actual_table_evidence: {
        status: "NOT_RUN",
        reason: "Zero actual table playtests have been conducted; all 5 slots (P01-P05) are blank NOT_RUN templates.",
      },
      live_provider_generation: {
        status: "NOT_RUN",
        reason: "No live provider encounter packets were generated for this evaluation batch.",
      },
    },
  });
}

export function renderPlaytestInstrumentMarkdown(input: PlaytestInstrumentPacket): string {
  const packet = PlaytestInstrumentPacketSchema.parse(input);
  const summaryRows = packet.sessions.map(
    s =>
      `| ${s.session_id} | ${s.status} | ${s.acceptance_case_ids.join(", ")} | ${s.encounter_id ?? "-"} | ${s.table_context.player_count ?? "-"} | ${s.table_context.actual_rounds ?? "-"} | ${s.gm_lookup_burden.event_mechanics_lookups_outside_primary_card ?? "-"} / ${s.gm_lookup_burden.full_chart_requests ?? "-"} | ${s.confusion_log.filter(c => c.severity === "critical_incident").length || "-"} |`
  );

  return [
    "# Table Playtest Recording Instrument (Batch 9)",
    "",
    "**Status: `NOT_RUN` - prepared recording instrument only. No actual table playtests have been conducted.**",
    "",
    "## Evidence Separation",
    `- **Automated correctness (separate):** ${packet.evidence_separation.automated_correctness_reference}`,
    `- **Human GM path-review observations:** \`${packet.evidence_separation.human_gm_observations.status}\` - ${packet.evidence_separation.human_gm_observations.reason}`,
    `- **Actual table playtest evidence:** \`${packet.evidence_separation.actual_table_evidence.status}\` - ${packet.evidence_separation.actual_table_evidence.reason}`,
    `- **Live provider generation:** \`${packet.evidence_separation.live_provider_generation.status}\` - ${packet.evidence_separation.live_provider_generation.reason}`,
    "",
    "## Non-Mixing Rules",
    ...packet.non_mixing_rules.map(rule => `- ${rule}`),
    "",
    "## Session Summary Slots (A01-A05, A10-A12)",
    "",
    "A dash (`-`) means not collected, not zero.",
    "",
    "| Session | Status | Target Cases | Encounter ID | Players | Actual Rounds | Outside-Card / Chart Lookups | Critical Incidents |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...summaryRows,
    "",
    "## Per-Session Recording Template",
    "",
    "Copy this block into a separate record for each real table session. Mark it `COMPLETED` only after actual players and a GM have run an immutable version-2 packet. Include the encounter ID, output SHA-256, date, player count, rounds, combat minutes, event lookup count and at least one actual decision.",
    "",
    "- **Session ID & date:**",
    "- **Mode:** `table_playtest` (never merge with `path_review`)",
    "- **Target acceptance cases:**",
    "- **Encounter ID & immutable output SHA-256:**",
    "- **Presentation variant (`batch8_four_stage_v2` / `pre_batch8_inlined_v2`):**",
    "- **GM identifier & system experience:**",
    "- **Players / party composition / level:**",
    "- **Actual rounds / elapsed combat minutes:**",
    "- **Terrain mode & GM-owned placement notes:**",
    "",
    "### 1. Actual Decisions Log (Players & GM)",
    "| Round | Turn / Window | Actor / PC | Battlefield Situation | Actual Decision | Alternatives Considered | Meaningful Choice? (Y/N) | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    "| - | - | - | - | - | - | - | - |",
    "",
    "### 2. Confusion & Critical Incident Log",
    "| Round | Trigger Section | Who (GM / Players / Both) | What Caused Confusion | Observer Interruption? (Y/N) | Severity (`minor` / `moderate` / `critical_incident`) | Resolution |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    "| - | - | - | - | - | - | - |",
    "",
    "### 3. Control Effects, Defense Cues & Lasting Progress Log",
    "| Round | Control / Mastery Effect | Target | Defense Cue Noticed? (Y/N) | Resistance / Cost Applied | Progress Persisted? (Y/N) | Silent Reset / Erasure? (Y/N) | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    "| - | - | - | - | - | - | - | - |",
    "",
    "### 4. GM Lookup Burden Log",
    "- **Time to first legal enemy directive (seconds):** -",
    "- **Event-mechanics lookups outside current primary card:** -",
    "- **Requests to open full combat-flow chart:** -",
    "- **Ordinary rulebook or stat-block lookups (tracked separately):** -",
    "",
    "| Round | Target Looked Up | Category (`event_outside_primary` / `full_chart` / `rulebook_or_stat_block`) | Seconds | Reason |",
    "| --- | --- | --- | --- | --- |",
    "| - | - | - | - | - |",
    "",
    "### 5. Opening Pressure (F5) & Motive / Social Exit Observations",
    "- **Opening focused-damage pressure observed:**",
    "- **Overlapping hazard or area exposure observed:**",
    "- **PC / ally responses actually used before the next consequence:**",
    "- **Motive, leverage, negotiation, or fallback tactics observed:**",
    "",
    "### 6. Post-Session Debrief (Keep Observer Notes Separate from GM & Player Quotes)",
    "- **Hardest rule or card instruction to locate:**",
    "- **Was a conditional slot rule mistaken for an active event? (Y/N + details):**",
    "- **Where players made a meaningful tactical or social decision (or felt pressure disappear):**",
    "- **GM Clarity (1-5) / Table Pacing (1-5) / Reading Effort (1-5):** - / - / -",
    "- **Observer interpretation and uncertainty (kept separate from participant comments):**",
  ].join("\n") + "\n";
}
