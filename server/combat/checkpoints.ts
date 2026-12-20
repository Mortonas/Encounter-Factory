import { createHash } from 'node:crypto';
import { PIPELINE_DEFINITION, PIPELINE_VERSION, LEGACY_STEP_IDS } from '../pipelineDefinition.js';
import { ZodMcdSchema, ZodPppSchema, ZodMechanicsSchema, ZodMechanistSchema, ZodCartographerSchema, ZodNarrativeSchema, ZodAuditorSchema, ZodSummaristSchema, ZodPublisherSchema, ZodStylistSchema, type FullPipelineState, type Job } from '../types.js';
import { validateCombatPlan } from './validation.js';
import { maxTerrainSuggestions, terrainPolicyMatches, validateActorTerrainIndependence } from './terrainPolicy.js';
import { validateActorDefenses, validateBalanceDefenses } from './defensePolicy.js';
import { validateBalanceMotives, validateCartographerMotives, validateMechanistMotives, validatePlanMotivesAndFallbacks } from './motiveSocialPolicy.js';

export const STEP_OUTPUTS: Record<string, (keyof FullPipelineState)[]> = {
  BOT_0_BRIEFING: ['mcd'], BOT_6_PROFILER: ['ppp'], BOT_4_BALANCE: ['mechanics', 'math_engine_targets'],
  COMBAT_FLOW_DRAFT: ['combat_flow_draft'], BOT_3_MECHANIST: ['section_5_actors_structured', 'section_5_actors', 'phase_breakdown'],
  BOT_2_CARTOGRAPHER: ['section_4_zones_structured', 'section_4_zones', 'section_6_timeline', 'hazard_targets'],
  COMBAT_FLOW_RECONCILE: ['combat_plan', 'combat_flow_warnings'], BOT_1_NARRATIVE: ['section_1_3_8_narrative'],
  BOT_5_AUDITOR: ['auditor_report'], BOT_9_SUMMARIST: ['section_10_tactical_summary'],
  BOT_8_PUBLISHER: ['section_7_8_publisher', 'publisher_output', 'tactical_briefing', 'vtt_section'],
  BOT_10_STYLIST: ['section_9_10_stylist', 'styled_output', 'final_output_raw'],
};

export function checkpoint(state: FullPipelineState) {
  return state.pipeline_checkpoint ??= { version: PIPELINE_VERSION, next_step: PIPELINE_DEFINITION[0].id, audit_attempts: 0, auditor_feedback: '', inputs: {}, generation_attempts: {} };
}

export function invalidateFrom(state: FullPipelineState, index: number) {
  const meta = checkpoint(state);
  for (const step of PIPELINE_DEFINITION.slice(index)) {
    for (const key of STEP_OUTPUTS[step.id]) delete state[key];
    delete meta.inputs[step.id];
    // Attempt consumption is input-fingerprinted separately, so a restart
    // cannot reset it. Changed inputs create a different attempt key.
  }
  state.simulation_warnings = [];
  meta.next_step = PIPELINE_DEFINITION[index]?.id ?? 'done';
}

export function inputFingerprint(state: FullPipelineState, index: number): string {
  const input = PIPELINE_DEFINITION.slice(0, index).flatMap(s => STEP_OUTPUTS[s.id]).map(k => [k, state[k]]);
  // Re-run unfinished pre-Batch-7 balance/flow/mechanist/audit jobs; completed jobs return before resume validation.
  if (PIPELINE_DEFINITION[index]?.id === 'BOT_4_BALANCE') input.push(['math_pacing_version', 'batch5'], ['defense_policy_version', 'batch6'], ['motive_social_policy_version', 'batch7']);
  if (PIPELINE_DEFINITION[index]?.id === 'COMBAT_FLOW_DRAFT') input.push(['motive_social_policy_version', 'batch7']);
  if (PIPELINE_DEFINITION[index]?.id === 'BOT_3_MECHANIST') input.push(['defense_policy_version', 'batch6'], ['motive_social_policy_version', 'batch7']);
  if (PIPELINE_DEFINITION[index]?.id === 'BOT_2_CARTOGRAPHER') input.push(['motive_social_policy_version', 'batch7']);
  if (PIPELINE_DEFINITION[index]?.id === 'COMBAT_FLOW_RECONCILE') input.push(['motive_social_policy_version', 'batch7']);
  if (PIPELINE_DEFINITION[index]?.id === 'BOT_5_AUDITOR') input.push(['setup_audit_version', '1'], ['defense_policy_version', 'batch6'], ['motive_social_policy_version', 'batch7']);
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

export function validOutput(state: FullPipelineState, id: string): boolean {
  try {
    switch (id) {
      case 'BOT_0_BRIEFING': return ZodMcdSchema.safeParse(state.mcd).success;
      case 'BOT_6_PROFILER': return ZodPppSchema.safeParse(state.ppp).success;
      case 'BOT_4_BALANCE': {
        if (!state.math_engine_targets?.complexity_budget || !state.math_engine_targets?.defense_budget) return false;
        const parsed = ZodMechanicsSchema.safeParse(state.mechanics);
        if (!parsed.success) return false;
        validateBalanceDefenses(parsed.data.mechanics, state.math_engine_targets);
        validateBalanceMotives(parsed.data.mechanics, state, parsed.data.section_7);
        return true;
      }
      case 'COMBAT_FLOW_DRAFT': {
        const plan = validateCombatPlan(state.combat_flow_draft, state);
        if (plan.version !== 2) return false;
        validatePlanMotivesAndFallbacks(plan, state);
        return true;
      }
      case 'BOT_3_MECHANIST': {
        const { actors } = ZodMechanistSchema.parse(state.section_5_actors_structured);
        validateActorTerrainIndependence(state, actors);
        validateActorDefenses(actors, state.math_engine_targets, state);
        validateMechanistMotives(actors, state);
        return true;
      }
      case 'BOT_2_CARTOGRAPHER': {
        const output = ZodCartographerSchema.parse(state.section_4_zones_structured);
        validateCartographerMotives(output, state);
        const mcd = state.mcd;
        const policy = mcd?.terrain_policy;
        if (!mcd || !policy) return !!output.grid_dimensions && output.axes.length > 0;
        return !output.grid_dimensions && !output.axes.length && !output.section_4_zones && !output.section_6_timeline &&
          (output.suggestions !== undefined) === policy.generateSuggestions &&
          (output.suggestions?.length ?? 0) <= maxTerrainSuggestions(mcd.premise);
      }
      case 'COMBAT_FLOW_RECONCILE': {
        const plan = validateCombatPlan(state.combat_plan, state, true);
        if (plan.version !== 2) return false;
        validatePlanMotivesAndFallbacks(plan, state);
        return true;
      }
      case 'BOT_1_NARRATIVE': return ZodNarrativeSchema.safeParse(state.section_1_3_8_narrative).success;
      case 'BOT_5_AUDITOR': return ZodAuditorSchema.safeParse(state.auditor_report).success && state.auditor_report?.validation_passed === true;
      case 'BOT_9_SUMMARIST': return ZodSummaristSchema.safeParse(state.section_10_tactical_summary).success;
      case 'BOT_8_PUBLISHER': return ZodPublisherSchema.safeParse(state.section_7_8_publisher).success && !!state.publisher_output;
      case 'BOT_10_STYLIST': return ZodStylistSchema.safeParse(state.section_9_10_stylist).success;
      default: return false;
    }
  } catch { return false; }
}

export function resumeEncounter(job: Job): number {
  if (job.status === 'done') return PIPELINE_DEFINITION.length;
  const state = job.finalState ??= {};
  const oldFlowContract = state.combat_flow_draft?.version === 1 || state.combat_plan?.version === 1;
  const terrainChanged = !!state.mcd && !terrainPolicyMatches(state, job.setup);
  if (oldFlowContract || terrainChanged) {
    const attempts = checkpoint(state).generation_attempts;
    // Carry consumed budgets across the contract change even though replacement
    // draft/actor/terrain data will give reconciliation a new fingerprint.
    for (const [key, count] of Object.entries(attempts)) {
      const match = key.match(/^(COMBAT_FLOW_DRAFT|COMBAT_FLOW_RECONCILE):[^:]+:(\d+)$/);
      if (match) {
        const upgradeKey = `contract-upgrade:${match[1]}:${match[2]}`;
        attempts[upgradeKey] = Math.max(attempts[upgradeKey] ?? 0, count);
      }
    }
  }
  if (job.pipelineVersion !== PIPELINE_VERSION || oldFlowContract || terrainChanged) {
    for (const event of job.events) event.stepId ??= job.pipelineVersion !== PIPELINE_VERSION ? LEGACY_STEP_IDS[event.index] : PIPELINE_DEFINITION[event.index]?.id;
    const firstInvalid = PIPELINE_DEFINITION.slice(0, 3).findIndex((s, i) => !validOutput(state, s.id) ||
      (state.pipeline_checkpoint?.inputs[s.id] !== undefined && state.pipeline_checkpoint.inputs[s.id] !== inputFingerprint(state, i)));
    const index = terrainChanged ? 0 : firstInvalid < 0 ? 3 : firstInvalid;
    invalidateFrom(state, index);
    for (let i = 0; i < index; i++) checkpoint(state).inputs[PIPELINE_DEFINITION[i].id] = inputFingerprint(state, i);
    job.pipelineVersion = PIPELINE_VERSION;
    return index;
  }
  const meta = checkpoint(state);
  const intended = meta.next_step === 'done' ? PIPELINE_DEFINITION.length : PIPELINE_DEFINITION.findIndex(s => s.id === meta.next_step);
  for (let i = 0; i < Math.max(0, intended); i++) {
    const id = PIPELINE_DEFINITION[i].id;
    if (!validOutput(state, id) || meta.inputs[id] !== inputFingerprint(state, i)) {
      invalidateFrom(state, i);
      return i;
    }
  }
  return Math.max(0, intended);
}
