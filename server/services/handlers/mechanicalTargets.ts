import type { FullPipelineState, MechanicsBlock, MathEngineTargets } from '../../types.js';
import { MathEngine } from '../mathEngine.js';
import { ZodMcdSchema, ZodPppSchema, ZodMechanicsSchema, ZodMechanistSchema } from '../../types.js';
import { validateRosterEconomy } from './rosterEconomy.js';

/** Loading completed legacy records is unchanged; resuming execution requires current invariants. */
export function validateRetainedMechanicalState(state: FullPipelineState, requireMechanics: boolean, requireActors: boolean): FullPipelineState {
  if (!state.mechanics && !state.section_5_actors_structured && !requireMechanics && !requireActors) return state;
  if (!state.ppp) throw new Error('MISSING RETAINED PROFILE: regenerate the profile and dependent mechanics before resuming.');
  const baseline = hydrateMechanicalBaseline(state);
  const targets = validateMechanicalBudgets(state.mechanics?.mechanics, baseline);
  const mechanics = ZodMechanicsSchema.parse(state.mechanics);
  let roster = state.section_5_actors_structured;
  if (roster || requireActors) {
    roster = ZodMechanistSchema.parse(roster);
    const hp = roster.actors.reduce((sum, actor) => sum + actor.hp, 0);
    if (hp !== targets.target_roster_hp) throw new Error(`ROSTER HP MISMATCH: ${hp}; deterministic target is ${targets.target_roster_hp}.`);
    validateRosterEconomy(roster.actors, targets);
  }
  return { ...baseline, mechanics, section_5_actors_structured: roster, math_engine_targets: targets };
}

export function hydrateMechanicalBaseline(state: FullPipelineState): FullPipelineState {
  if (!state?.mcd) throw new Error('MISSING MECHANICAL BASELINE: a hydrated briefing is required.');
  return { ...state, mcd: ZodMcdSchema.parse(state.mcd),
    ppp: state.ppp === undefined ? undefined : ZodPppSchema.parse(state.ppp) };
}

/** Recompute from upstream inputs; cached or caller-supplied targets are not authority. */
export function validateMechanicalBudgets(
  mechanics: MechanicsBlock['mechanics'] | undefined,
  state: FullPipelineState,
): MathEngineTargets {
  const baseline = hydrateMechanicalBaseline(state);
  const targets = MathEngine.generateTargets(baseline.mcd, baseline.ppp?.power_profile);
  const comparisons = [
    ['ROSTER HP', mechanics?.total_roster_hp, targets?.target_roster_hp],
    ['ACTION BUDGET', mechanics?.action_budget?.target_effective_actions, targets?.target_action_budget],
    ['REACTION BUDGET', mechanics?.action_budget?.reaction_budget, targets?.reaction_budget],
  ] as const;
  const errors: string[] = [];
  for (const [label, actual, expected] of comparisons) {
    if (!Number.isSafeInteger(expected) || expected <= 0) {
      errors.push(`${label}: invalid deterministic baseline ${expected}.`);
    } else if (actual !== expected) {
      errors.push(`${label} MISMATCH: received ${actual}; deterministic target is ${expected}.`);
    }
  }
  if (errors.length) throw new Error(`CRITICAL MATH VIOLATION:\n${errors.join('\n')}`);
  return targets;
}
