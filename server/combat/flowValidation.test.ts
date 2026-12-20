import { describe, expect, it } from 'vitest';
import { ZodActorPhaseSchema } from '../types.js';
import { bindPreparedRules, validateFlowPlan } from './flowValidation.js';
import { flowState, observed } from './flowFixture.js';
import type { FlowCommand } from './contracts.js';

function phase(type: 'ROUND_TIMER' | 'HP_THRESHOLD' | 'ACTOR_DEATH' | 'ENVIRONMENTAL_FLUX' = 'ROUND_TIMER', value = 5) {
  return ZodActorPhaseSchema.parse({
    phase_id: 'late_phase', trigger: { type, value }, hp_pool_behavior: 'CONTINUOUS',
    state_overrides: { new_actions: ['Late Axe: Melee attack +5, 1d8+3 damage.'] },
    narrative_beat: 'The captain gains Late Axe only after this phase activates.',
    counter_play: { trigger: 'Disarm the captain', effect: 'Prevent the attack' }, environment_shift: null,
  });
}

function fixture() {
  const state = flowState();
  const actor = state.section_5_actors_structured!.actors[0];
  actor.phases = [phase()];
  actor.prepared_rules!.push({ ...structuredClone(actor.prepared_rules![1]), id: 'late_axe', ability: 'Late Axe' });
  const plan = state.combat_plan;
  plan.events = [];
  for (const round of plan.rounds) for (const node of [round.primary, ...round.overrides.map(o => o.node)]) node.initiates = [];
  const restrict = (command: FlowCommand) => {
    command.ability = 'Late Axe';
    command.source = { kind: 'actor', owner: 'Captain', rule: 'late_axe' };
  };
  const validate = () => validateFlowPlan(bindPreparedRules(plan, state), state, true);
  return { state, actor, plan, restrict, validate };
}

describe('phase-restricted combat flow abilities', () => {
  it.each(['primary', 'override', 'fallback', 'continuing'] as const)('rejects a round-five action in an earlier %s context', context => {
    const f = fixture();
    const node = f.plan.rounds[0].primary;
    const command = context === 'primary' ? node.commands[0]
      : context === 'override' ? f.plan.rounds[0].overrides[0].node.commands[0]
        : context === 'fallback' ? node.fallback_commands[0] : f.plan.continuing_commands[0];
    f.restrict(command);
    expect(f.validate).toThrow(/phase.*not guaranteed active/i);
  });

  it.each(['initiation', 'execution'] as const)('rejects a future-phase action in event %s', context => {
    const f = fixture();
    const original = flowState().combat_plan.events[0];
    f.plan.events = [original];
    f.plan.rounds[0].primary.initiates = [original.id];
    f.restrict(context === 'initiation' ? original.initiation.command! : original.execution);
    expect(f.validate).toThrow(/phase.*not guaranteed active/i);
  });

  it('accepts a timer action on its activation round and later cards', () => {
    const f = fixture(); f.actor.phases = [phase('ROUND_TIMER', 2)];
    f.restrict(f.plan.rounds[1].primary.commands[0]);
    f.restrict(f.plan.continuing_commands[0]);
    expect(f.validate).not.toThrow();
  });

  it('accepts an existing base action while an unrelated future phase is inactive', () => {
    expect(fixture().validate).not.toThrow();
  });

  it.each(['HP_THRESHOLD', 'ACTOR_DEATH', 'ENVIRONMENTAL_FLUX'] as const)('rejects an unfulfilled %s phase even on later cards', type => {
    const f = fixture(); f.actor.phases = [phase(type, 1)];
    f.restrict(f.plan.continuing_commands[0]);
    expect(f.validate).toThrow(/phase.*not guaranteed active/i);
  });

  it('does not infer phase activation from prose, unrelated observations or runtime placeholders', () => {
    const f = fixture(); f.actor.phases = [phase('HP_THRESHOLD', 0.5)];
    f.actor.current_phase_id = 'late_phase';
    f.plan.observations.push({ id: 'phase_active', description: 'The captain is in late_phase.' });
    const node = f.plan.rounds[0].primary;
    node.when = observed('phase_active'); node.applies_when = 'Late phase active';
    f.restrict(node.commands[0]);
    expect(f.validate).toThrow(/phase.*not guaranteed active/i);
  });

  it('requires preceding conditional phases before a later timer phase', () => {
    const f = fixture();
    const prerequisite = phase('HP_THRESHOLD', 0.5); prerequisite.phase_id = 'bloodied'; prerequisite.state_overrides.new_actions = [];
    f.actor.phases = [prerequisite, phase('ROUND_TIMER', 2)];
    f.restrict(f.plan.rounds[1].primary.commands[0]);
    expect(f.validate).toThrow(/phase.*not guaranteed active/i);
  });

  it('keeps phase actions unavailable through their transition delay', () => {
    const f = fixture(); f.actor.phases = [{ ...phase('ROUND_TIMER', 2), transition_overhead: 1 }];
    f.restrict(f.plan.rounds[1].primary.commands[0]);
    expect(f.validate).toThrow(/phase.*not guaranteed active/i);
    f.plan.rounds[1].primary.commands[0] = flowState().combat_plan.rounds[1].primary.commands[0];
    f.restrict(f.plan.continuing_commands[0]);
    expect(f.validate).not.toThrow();
  });

  it('does not let a base action name hide a different phase-only definition', () => {
    const f = fixture();
    f.actor.actions.push('Late Axe: Melee attack +3, 1d4 damage.');
    f.restrict(f.plan.rounds[0].primary.commands[0]);
    expect(f.validate).toThrow(/phase.*not guaranteed active/i);
  });

  it('allows an identical base definition repeated in a future phase', () => {
    const f = fixture(); f.actor.actions.push(f.actor.phases![0].state_overrides.new_actions[0]);
    f.restrict(f.plan.rounds[0].primary.commands[0]);
    expect(f.validate).not.toThrow();
  });

  it('does not bypass phase restrictions when the prepared rule is stored on terrain', () => {
    const f = fixture(); const c = f.plan.rounds[0].primary.commands[0]; f.restrict(c);
    f.state.section_4_zones_structured!.axes[0].prepared_rules = [structuredClone(f.actor.prepared_rules!.at(-1)!)];
    c.source = { kind: 'terrain', owner: 'Gate', rule: 'late_axe' };
    expect(f.validate).toThrow(/phase.*not guaranteed active/i);
  });
});
