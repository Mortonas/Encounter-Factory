import { describe, expect, it } from 'vitest';
import { flowFixture, flowState, captainTurn, observed } from './flowFixture.js';
import { bindPreparedRules } from './flowValidation.js';
import { validateCombatPlan } from './validation.js';
import { renderCombatCardsMarkdown } from './presentation.js';
import { advance, emptyMemory, type Frame } from './testing/referenceModel.js';

function frame(changes: Partial<Frame> = {}): Frame {
  return { round: 1, window: captainTurn(), occurrence: 1,
    facts: Object.fromEntries(flowFixture().observations.map(o => [o.id, o.id === 'chain_reachable'])),
    unavailable: [], remaining: { 'Captain:action': 1, 'Captain:bonus_action': 1 }, committed: [], initiate: [], results: {}, ...changes };
}

describe('combat review regressions', () => {
  it.each(['attack', 'save'] as const)('enforces creature %s limits even when the prepared rule lives on terrain', kind => {
    const state = flowState();
    state.mechanics = { mechanics: { max_attack_bonus: 5, max_save_dc: 13, max_single_action_damage: 30 } } as any;
    const rule = structuredClone(state.section_5_actors_structured!.actors[0].prepared_rules![1]);
    if (kind === 'attack') rule.resolution.attack_bonus = 99;
    else {
      rule.ability = 'Binding Chant'; state.section_5_actors_structured!.actors[0].actions.push('Binding Chant (Action): Target makes a Dexterity save.');
      rule.resolution = { ...rule.resolution, kind: 'save', roll: 'Target rolls a Dexterity saving throw', dc: 99, attack_bonus: null, ac: null, hp: null, completion: 'on_success' };
    }
    state.section_4_zones_structured!.axes[0].prepared_rules = [rule];
    const plan = flowFixture(); plan.events[0].execution.source = { kind: 'terrain', owner: 'Gate', rule: rule.id };
    plan.events[0].execution.ability = rule.ability;
    expect(() => validateCombatPlan(bindPreparedRules(plan, state), state, true)).toThrow('authoritative attack/save');
  });

  it('compares bound mechanics by content rather than JSON object key order', () => {
    const state = flowState();
    state.section_5_actors_structured!.actors[0].prepared_rules = state.section_5_actors_structured!.actors[0].prepared_rules!.map(rule => ({
      ...Object.fromEntries(Object.entries(rule).reverse()), resolution: Object.fromEntries(Object.entries(rule.resolution).reverse()),
    })) as any;
    expect(() => validateCombatPlan(state.combat_plan, state, true)).not.toThrow();
  });

  it('rejects an event requiring two competing uses of the same resource in one window', () => {
    const plan = flowFixture(); plan.events[0].major_consequence = false; plan.events[0].due.after = 'same_window';
    expect(() => validateCombatPlan(plan)).toThrow('same-window');
  });

  it('uses a creature target current AC without inventing a constant; object destruction still requires fixed AC/HP', () => {
    const state = flowState(); const rule = state.section_5_actors_structured!.actors[0].prepared_rules![1];
    rule.target = 'Nearest exposed player character'; rule.prerequisites = ['Captain can reach the chosen target'];
    rule.resolution = { ...rule.resolution, ac: null, hp: null, completion: 'on_success', roll: 'Captain rolls 1d20 + 5', success: 'Apply the rolled damage to the chosen target.', failure: 'Miss: no damage.' };
    const plan = flowFixture(); plan.events = [];
    for (const round of plan.rounds) for (const n of [round.primary, ...round.overrides.map(o => o.node)]) n.initiates = [];
    plan.rounds[0].primary.commands[0] = { ...plan.rounds[0].primary.commands[0], ability: 'Axe', source: { kind: 'actor', owner: 'Captain', rule: rule.id } };
    state.combat_plan = bindPreparedRules(plan, state);
    expect(() => validateCombatPlan(state.combat_plan, state, true)).not.toThrow();
    expect(renderCombatCardsMarkdown(state.combat_plan).replace(/&#39;/g, "'")).toContain("target's current AC");
    const object = flowState(); object.section_5_actors_structured!.actors[0].prepared_rules![1].resolution.ac = null;
    object.combat_plan = bindPreparedRules(flowFixture(), object);
    expect(() => validateCombatPlan(object.combat_plan, object, true)).toThrow('fixed-HP');
  });

  it('cannot omit HP to bypass mechanics for an attack against an existing terrain object', () => {
    const state = flowState(); const r = state.section_5_actors_structured!.actors[0].prepared_rules![1].resolution;
    r.hp = null; r.completion = 'on_success';
    state.combat_plan = bindPreparedRules(flowFixture(), state);
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('object AC/HP');
  });
  it('does not treat hitting a fixed-HP object as completing its destruction', () => {
    const state = flowState(); state.section_5_actors_structured!.actors[0].prepared_rules![1].resolution.completion = 'on_success';
    state.combat_plan = bindPreparedRules(flowFixture(), state);
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('at_zero_hp');
  });
  it('rejects contradictory node/command and event/status conditions after composition', () => {
    const plan = flowFixture(); plan.rounds[0].primary.when = observed('chain_secured'); plan.rounds[0].primary.commands[0].when = observed('chain_secured', false);
    expect(() => validateCombatPlan(plan)).toThrow('contradictory');
    const event = flowFixture(); event.events[0].execution.when.events.push({ event: 'cut_chain', status: 'resolved' });
    expect(() => validateCombatPlan(event)).toThrow('contradictory');
    const free = flowFixture(); free.rounds[0].primary.when = observed('chain_secured'); free.events[0].when = observed('chain_secured', false);
    free.events[0].initiation.command = null; free.events[0].initiation.no_cost_reason = 'An explicit cost-free signal.';
    expect(() => validateCombatPlan(free)).toThrow('contradictory');
  });
});

describe('test reference model follows declared semantics', () => {
  it('gives an authored terminal outcome precedence immediately after initiation', () => {
    const plan = flowState().combat_plan; const e = plan.events[0];
    e.initiation.command = null; e.initiation.no_cost_reason = 'The existing signal starts the event.';
    e.cancellations = [{ scope: 'cancel_pending', when: observed('chain_secured'), reason: 'Secured chain interrupts pending attempts.' }];
    plan.terminals.unshift({ id: 'signal', condition: 'The signal begins', when: { facts: [], events: [{ event: e.id, status: 'pending' }] }, outcome: 'The signal ends this combat.' });
    const f = frame({ initiate: [e.id] }); f.facts.chain_secured = true;
    const result = advance(plan, emptyMemory(), f);
    expect(result.terminal).toBe('The signal ends this combat.'); expect(result.memory.events.cut_chain.status).toBe('pending'); expect(result.selected).toEqual([]);
  });

  it('applies pending cancellation immediately after initiation, before same-window resolution', () => {
    const plan = flowState().combat_plan; const e = plan.events[0];
    e.major_consequence = false; e.due.after = 'same_window'; e.initiation.command = null; e.initiation.no_cost_reason = 'Announce the ordinary attack.';
    e.cancellations = [{ scope: 'cancel_pending', when: observed('chain_secured'), reason: 'The secured chain stops any pending attempt.' }];
    const f = frame({ initiate: ['cut_chain'], results: { cut_chain: 'success' } }); f.facts.chain_secured = true;
    const result = advance(plan, emptyMemory(), f);
    expect(result.memory.events.cut_chain.status).toBe('cancelled'); expect(result.selected).not.toContain('execute_cut'); expect(result.memory.effects).toEqual([]);
  });

  it('rechecks node conditions after event initiation before committing normal or fallback commands', () => {
    const plan = flowState().combat_plan; const n = plan.rounds[0].primary;
    n.when.events.push({ event: 'cut_chain', status: 'not_started' });
    plan.events[0].initiation.command = null; plan.events[0].initiation.no_cost_reason = 'Announce the planned strike without a preparation action.';
    const result = advance(plan, emptyMemory(), frame({ initiate: ['cut_chain'] }));
    expect(result.memory.events.cut_chain.status).toBe('pending'); expect(result.selected).toEqual([]);
  });

  it('anchors next-round environmental events to actual round numbers', () => {
    const state = flowState(); const plan = state.combat_plan; const e = plan.events[0];
    const window = { actor: 'Environment', at: 'start_round' as const, trigger: null };
    e.initiation.command = null; e.initiation.no_cost_reason = 'An existing round-start hazard primes itself.'; e.initiation.window = window;
    const rule = { ...state.section_5_actors_structured!.actors[0].prepared_rules![1], ability: 'Gate', resource: 'environment' as const };
    state.section_4_zones_structured!.axes[0].prepared_rules = [rule];
    e.due = { after: 'next_round', window }; e.execution = { ...e.execution, actor: 'Environment', ability: 'Gate', resource: 'environment', window, source: { kind: 'terrain', owner: 'Gate', rule: rule.id } };
    const bound = bindPreparedRules(plan, state); expect(() => validateCombatPlan(bound, state, true)).not.toThrow();
    const initiated = advance(bound, emptyMemory(), frame({ round: 1, occurrence: 1, window, initiate: ['cut_chain'], remaining: { 'Environment:environment': 1 } }));
    const resolved = advance(bound, initiated.memory, frame({ round: 2, occurrence: 1, window, results: { cut_chain: 'failure' }, remaining: { 'Environment:environment': 1 } }));
    expect(resolved.memory.events.cut_chain.status).toBe('resolved');
  });
});
