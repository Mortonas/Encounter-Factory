import { describe, expect, it } from 'vitest';
import { CombatPlanSchema, CombatStateEnvelopeSchema } from './schema.js';
import { validateCombatPlan, compactnessWarnings } from './validation.js';
import { branchingCombatFixture, branchingState } from './fixture.js';

describe('combat flow contracts', () => {
  it('accepts branching disruption, early exits and beyond-horizon tactics with exact bindings', () => {
    const state = branchingState();
    expect(validateCombatPlan(state.combat_plan, state, true)).toEqual(state.combat_plan);
  });
  it.each(['start_round', 'end_round', 'next_turn'] as const)('rejects %s tells that cannot guarantee the declared actor response window', tell => {
    const plan = branchingCombatFixture(); plan.rounds[0].primary.tell_at = tell;
    expect(() => validateCombatPlan(plan)).toThrow('response cycle');
  });
  it('accepts a whole-round environment response window, not an initiative buffer', () => {
    const plan = branchingCombatFixture(); const n = plan.rounds[0].primary;
    n.tell_at = 'start_round'; n.execute_at = 'start_next_round'; n.timing_actor = 'Environment';
    n.commands = [{ actor: 'Environment', ability: 'Gate', resource: 'environment' }];
    expect(() => validateCombatPlan(plan)).not.toThrow();
  });
  it.each(['actor', 'ability', 'terrain', 'transition'] as const)('rejects a broken %s reference', kind => {
    const state = branchingState(); const n = state.combat_plan!.rounds[0].primary;
    if (kind === 'actor') n.commands[0].actor = 'Missing';
    if (kind === 'ability') n.commands[0].ability = 'Invented extra attack';
    if (kind === 'terrain') n.terrain = ['Missing'];
    if (kind === 'transition') n.transitions[0].target = 'missing';
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('unknown');
  });
  it('rejects duplicate action resources and override priorities', () => {
    const state = branchingState(); const plan = state.combat_plan!;
    plan.rounds[0].primary.commands.push({ ...plan.rounds[0].primary.commands[0] });
    plan.rounds[0].overrides[0].priority = 1;
    expect(() => validateCombatPlan(plan, state, true)).toThrow('duplicate');
  });
  it('rejects creature attacks charged to the environment instead of an action', () => {
    const state = branchingState();
    state.combat_plan!.rounds[0].primary.commands[0] = { actor: 'Captain', ability: 'Axe', resource: 'environment' };
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('resource');
  });
  it('rejects actions scheduled on another creature turn', () => {
    const state = branchingState();
    state.section_5_actors_structured!.actors.push({ ...state.section_5_actors_structured!.actors[0], name: 'Guard' });
    state.combat_plan!.rounds[0].primary.commands[0].actor = 'Guard';
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('turn');
  });
  it.each(['bonus_action', 'reaction', 'legendary_action', 'movement'] as const)('rejects relabeling an ordinary attack as %s', resource => {
    const state = branchingState();
    state.combat_plan!.rounds[0].primary.commands[0] = { actor: 'Captain', ability: 'Axe', resource };
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('resource');
  });
  it.each([
    { ability: 'Riposte', definition: 'Riposte (Reaction): When missed by an attack, strike back.', resource: 'reaction', timing: 'reaction_trigger', trigger: 'Captain is missed by an attack.' },
    { ability: 'Tail Swipe', definition: 'Tail Swipe (Costs 1 Legendary Action): Strike an adjacent foe.', resource: 'legendary_action', timing: 'legendary_window', trigger: 'At the end of another creature turn, if legendary actions remain.' },
    { ability: 'Skitter', definition: 'Skitter (Bonus Action): Disengage.', resource: 'bonus_action', timing: 'on_turn', trigger: undefined },
  ] as const)('accepts the existing cost and owner-specific window for $ability', ({ ability, definition, resource, timing, trigger }) => {
    const state = branchingState();
    state.section_5_actors_structured!.actors[0].actions.push(definition);
    const node = state.combat_plan!.rounds[0].primary;
    node.major_consequence = false; node.response_window = 'ordinary_action';
    node.execute_at = timing; node.execution_trigger = trigger;
    node.commands = [{ actor: 'Captain', ability, resource }];
    expect(() => validateCombatPlan(state.combat_plan, state, true)).not.toThrow();
    if (resource === 'reaction' || resource === 'legendary_action') {
      delete node.execution_trigger;
      expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('explicit existing ability');
    }
  });
  it('rejects round-boundary creature actions and spending passive traits as actions', () => {
    const state = branchingState();
    const node = state.combat_plan!.rounds[0].primary;
    node.major_consequence = false; node.execute_at = 'start_round';
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('own turn');
    node.execute_at = 'on_turn';
    state.section_5_actors_structured!.actors[0].traits.push('Iron Skin: Resistance to fire damage.');
    node.commands = [{ actor: 'Captain', ability: 'Iron Skin', resource: 'action' }];
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('passive traits');
  });
  it('rejects excessive special directives, extra counters and unsupported versions during hydration', () => {
    const plan = branchingCombatFixture(); plan.rounds[0].primary.special_directives = ['a', 'b', 'c'];
    expect(CombatPlanSchema.safeParse(plan).success).toBe(false);
    expect(CombatPlanSchema.safeParse({ ...branchingCombatFixture(), objective_counter: [{ name: 'x' }, { name: 'y' }] }).success).toBe(false);
    expect(CombatStateEnvelopeSchema.safeParse({ combat_plan: { ...branchingCombatFixture(), version: 9 } }).success).toBe(false);
    expect(CombatStateEnvelopeSchema.safeParse({ publisher_output: 'Legacy encounter' }).success).toBe(true);
  });
  it('flags verbosity without truncating essential rules', () => {
    const plan = branchingCombatFixture(); plan.rounds[0].primary.directive = 'Hold '.repeat(120);
    plan.rounds[0].overrides[0].node.directive = 'Retreat '.repeat(31);
    expect(compactnessWarnings(plan)).toEqual(expect.arrayContaining([expect.stringContaining('100 words'), expect.stringContaining('30 words')]));
    expect(validateCombatPlan(plan).rounds[0].primary.directive).toContain('Hold');
  });
  it('rejects later branches that revive a cancelled consequence', () => {
    const plan = branchingCombatFixture(); plan.rounds[1].overrides[0].node.event_id = 'cut_chain';
    expect(() => validateCombatPlan(plan)).toThrow('revives cancelled event');
  });
  it('rejects unreachable branches and cycles rather than padding the graph', () => {
    const plan = branchingCombatFixture(); plan.rounds[0].overrides[1].node.transitions[0].target = 'victory';
    expect(() => validateCombatPlan(plan)).toThrow('unreachable');
    const cycle = branchingCombatFixture(); cycle.rounds[1].primary.transitions[0].target = 'round_two';
    expect(() => validateCombatPlan(cycle)).toThrow('cycle');
  });
  it('consolidates branches with identical execution behavior', () => {
    const plan = branchingCombatFixture(); plan.rounds[0].overrides[0].node = { ...plan.rounds[0].primary, id: 'duplicate', applies_when: 'Same effect with a different story', tell: 'A different cosmetic description.' };
    expect(() => validateCombatPlan(plan)).toThrow('consolidate');
  });
});
