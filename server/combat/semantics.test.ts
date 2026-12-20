import { describe, expect, it } from 'vitest';
import { flowFixture, flowState, command, captainTurn, observed } from './flowFixture.js';
import { validateCombatPlan } from './validation.js';
import { advance, emptyMemory, type Frame } from './testing/referenceModel.js';
import { CombatPlanSchema, CombatFlowResponseSchema, toProvider } from './schema.js';
import { z } from 'zod';
import { bindPreparedRules } from './flowValidation.js';

const frame = (changes: Partial<Frame> = {}): Frame => ({
  round: 1, window: captainTurn(), occurrence: 1,
  facts: Object.fromEntries(flowFixture().observations.map(o => [o.id, o.id === 'chain_reachable'])),
  unavailable: [], remaining: { 'Captain:action': 1, 'Guard:action': 1 }, committed: [], initiate: [], results: {}, ...changes,
});
const input = (facts: Record<string, boolean>, rest: Partial<Frame> = {}) => { const f = frame(rest); return { ...f, facts: { ...f.facts, ...facts } }; };

describe('authored v2 event semantics (test reference model, no live tracker)', () => {
  it('binds complete mechanics and validates the fictional plan', () => {
    const state = flowState(); expect(validateCombatPlan(state.combat_plan, state, true)).toEqual(state.combat_plan);
  });
  it('does not initiate from applicability/card selection and spends preparation once', () => {
    const plan = flowState().combat_plan;
    const passive = advance(plan, emptyMemory(), frame()); expect(passive.memory.events).toEqual({});
    const start = advance(plan, emptyMemory(), frame({ initiate: ['cut_chain'] }));
    expect(start.selected).toContain('prepare_cut'); expect(start.remaining['Captain:action']).toBe(0);
    expect(start.memory.events.cut_chain).toEqual({ status: 'pending', due: 2 });
    const again = advance(plan, start.memory, frame({ initiate: ['cut_chain'], remaining: { 'Captain:action': 0 } }));
    expect(again.selected).not.toContain('prepare_cut'); expect(again.memory.events.cut_chain.due).toBe(2);
  });
  it.each(['success', 'failure'] as const)('spends a separate execution action, resolves %s once and never repeats', result => {
    const plan = flowState().combat_plan;
    const start = advance(plan, emptyMemory(), frame({ initiate: ['cut_chain'] }));
    const due = advance(plan, start.memory, frame({ round: 2, occurrence: 2, results: { cut_chain: result } }));
    expect(due.selected).toContain('execute_cut'); expect(due.remaining['Captain:action']).toBe(0);
    expect(due.memory.events.cut_chain.status).toBe('resolved'); expect(due.memory.effects).toHaveLength(1);
    const later = advance(plan, due.memory, frame({ round: 5, occurrence: 5, initiate: ['cut_chain'] }));
    expect(later.selected).not.toContain('execute_cut'); expect(later.memory.effects).toEqual(due.memory.effects);
  });
  it('keeps temporary prevention distinct from permanent pre-initiation disabling', () => {
    const plan = flowState().combat_plan;
    const prevent = advance(plan, emptyMemory(), input({ chain_secured: true }, { initiate: ['cut_chain'] }));
    expect(prevent.memory.events.cut_chain).toBeUndefined();
    const clear = advance(plan, prevent.memory, frame({ initiate: ['cut_chain'] })); expect(clear.memory.events.cut_chain.status).toBe('pending');
    const disabled = advance(plan, emptyMemory(), input({ gate_bypassed: true }, { initiate: ['cut_chain'] }));
    expect(disabled.memory.events.cut_chain.status).toBe('unavailable');
    expect(advance(plan, disabled.memory, frame({ initiate: ['cut_chain'] })).selected).not.toContain('prepare_cut');
  });
  it('applies independent disruptions, cancellation persists after recovery and cannot erase resolved effects', () => {
    const plan = flowState().combat_plan;
    const start = advance(plan, emptyMemory(), frame({ initiate: ['cut_chain'] }));
    const stopped = advance(plan, start.memory, input({ chain_secured: true, captain_unavailable: true, gate_bypassed: true, escape_blocked: true }, { unavailable: ['Captain'] }));
    expect(stopped.memory.events.cut_chain.status).toBe('cancelled');
    const recovered = advance(plan, stopped.memory, frame({ round: 4, occurrence: 4 })); expect(recovered.selected).not.toContain('execute_cut');
    const completed = advance(plan, start.memory, frame({ round: 2, occurrence: 2, results: { cut_chain: 'success' } }));
    const later = advance(plan, completed.memory, input({ chain_secured: true }, { round: 4, occurrence: 4 }));
    expect(later.memory.events.cut_chain.status).toBe('resolved'); expect(later.memory.effects).toEqual(completed.memory.effects);
  });
  it('uses command priorities rather than override selection; independent actors still act', () => {
    const plan = flowState().combat_plan;
    const captain = advance(plan, emptyMemory(), input({ chain_secured: true, gate_bypassed: true }));
    expect(captain.selected).toContain('bypass_move'); expect(captain.selected).not.toContain('secured_captain');
    const guard = advance(plan, captain.memory, input({ chain_secured: true, gate_bypassed: true }, { window: { actor: 'Guard', at: 'on_turn', trigger: null } }));
    expect(guard.selected).toContain('secured_guard');
  });
  it('fallback cannot displace commitments or reuse spent resources', () => {
    const plan = flowState().combat_plan; plan.rounds[0].primary.commands[0].when = observed('escape_blocked');
    const fallback = advance(plan, emptyMemory(), frame()); expect(fallback.selected).toContain('round_one_fallback');
    const spent = advance(plan, emptyMemory(), frame({ remaining: { 'Captain:action': 0 } })); expect(spent.selected).toEqual([]);
    const prior = command('already_committed');
    const committed = advance(plan, emptyMemory(), frame({ committed: [prior] })); expect(committed.selected).toEqual([]); expect(committed.committed).toEqual([prior]);
  });
  it('crosses forecast rounds/horizon without early resolution; invalid due attempts cancel', () => {
    const plan = flowState().combat_plan;
    const start = advance(plan, emptyMemory(), frame({ initiate: ['cut_chain'] }));
    const changed = advance(plan, start.memory, frame({ round: 3, occurrence: 1 })); expect(changed.memory.events.cut_chain.status).toBe('pending');
    const due = advance(plan, changed.memory, frame({ round: 3, occurrence: 2, results: { cut_chain: 'failure' } })); expect(due.selected).toContain('execute_cut');
    const blocked = advance(plan, start.memory, input({ chain_reachable: false }, { round: 2, occurrence: 2 })); expect(blocked.memory.events.cut_chain.status).toBe('cancelled');
    const spent = advance(plan, start.memory, frame({ round: 2, occurrence: 2, remaining: { 'Captain:action': 0 } })); expect(spent.memory.events.cut_chain.status).toBe('cancelled');
  });
  it('uses the due actor window regardless of initiative order or card changes', () => {
    const plan = flowState().combat_plan;
    const start = advance(plan, emptyMemory(), frame({ initiate: ['cut_chain'] }));
    for (const round of [1, 2, 3]) {
      const other = advance(plan, start.memory, frame({ round, occurrence: 2, window: { actor: 'Guard', at: 'on_turn', trigger: null } }));
      expect(other.selected).not.toContain('execute_cut'); expect(other.memory.events.cut_chain.status).toBe('pending');
    }
  });
  it('resolves an expressly cost-free ordinary initiation in its declared same window', () => {
    const plan = flowState().combat_plan; const e = plan.events[0];
    e.major_consequence = false; e.due.after = 'same_window';
    e.initiation.command = null; e.initiation.no_cost_reason = 'Announce an ordinary attack without a separate preparation action.';
    const result = advance(plan, emptyMemory(), frame({ initiate: ['cut_chain'], results: { cut_chain: 'failure' } }));
    expect(result.selected).toContain('execute_cut'); expect(result.remaining['Captain:action']).toBe(0);
    expect(result.memory.events.cut_chain.status).toBe('resolved');
  });
  it('terminates only on declared terminals and preserves existing ally/terrain constraints', () => {
    const plan = flowState().combat_plan;
    const victory = advance(plan, emptyMemory(), input({ prisoner_rescued: true }, { initiate: ['cut_chain'] })); expect(victory.terminal).toContain('End combat'); expect(victory.selected).toEqual([]);
    const secured = advance(plan, emptyMemory(), input({ chain_secured: true })); expect(secured.terminal).toBeUndefined();
    const route = advance(plan, emptyMemory(), input({ gate_bypassed: true, escape_blocked: true })); expect(route.selected).not.toContain('bypass_move');
  });
});

describe('v2 publication contracts', () => {
  it('rejects ties, but permits structured mutual exclusion', () => {
    const plan = flowFixture(); const c = plan.rounds[0].primary.commands[0];
    c.priority = 10; expect(() => validateCombatPlan(plan)).toThrow('equal-priority');
    c.when = { facts: [], events: [{ event: 'cut_chain', status: 'resolved' }] };
    expect(() => validateCombatPlan(plan)).not.toThrow();
  });
  it('requires complete source resolution, faithful object stats and supported abilities', () => {
    const state = flowState(); state.section_5_actors_structured!.actors[0].prepared_rules![1].resolution.damage = null;
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('damage');
    const object = flowState(); object.section_4_zones_structured!.axes[0].objects![0].hp = 30;
    expect(() => validateCombatPlan(object.combat_plan, object, true)).toThrow('object AC/HP');
    const missing = flowFixture(); missing.events[0].execution.source = null;
    expect(() => validateCombatPlan(missing)).toThrow('prepared mechanical rule');
  });
  it('snapshots bindings and invalidates commands when upstream sources or fallbacks change', () => {
    const state = flowState(); state.section_5_actors_structured!.actors[0].prepared_rules![1].resolution.attack_bonus = 6;
    expect(state.combat_plan.bindings[1].mechanics.resolution.attack_bonus).toBe(5);
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('authoritative upstream');
    const fallback = flowState(); fallback.combat_plan.rounds[0].primary.fallback_commands[0].ability = 'Invented Escape';
    expect(() => validateCombatPlan(fallback.combat_plan, fallback, true)).toThrow('unknown ability');
  });
  it('enforces authoritative damage caps on bound rules, including spaced expressions', () => {
    const state = flowState();
    state.mechanics = { mechanics: { max_attack_bonus: 5, max_save_dc: 13, max_single_action_damage: 10 } } as any;
    state.section_5_actors_structured!.actors[0].prepared_rules![1].resolution.damage = ' 10d8 + 3 ';
    state.combat_plan = bindPreparedRules(flowFixture(), state);
    expect(() => validateCombatPlan(state.combat_plan, state, true)).toThrow('single-action damage cap');
  });
  it('checks separate timing/costs, references and the two-pending-slot bound', () => {
    const plan = flowFixture(); plan.events[0].initiation.no_cost_reason = 'free';
    expect(() => validateCombatPlan(plan)).toThrow('distinguish paid');
    const timing = flowFixture(); timing.events[0].due.after = 'same_window'; expect(() => validateCombatPlan(timing)).toThrow('response cycle');
    const missing = flowFixture(); missing.events[0].cancellations[0].when = observed('unknown'); expect(() => validateCombatPlan(missing)).toThrow('unknown observation');
    const slots = flowFixture(); const second = structuredClone(slots.events[0]); second.id = 'second'; second.initiation.command!.id = 'second_prep'; second.execution.id = 'second_exec';
    second.initiation.command!.priority = 11; second.execution.priority = 1;
    slots.events.push(second); slots.rounds[0].primary.initiates.push('second');
    expect(() => validateCombatPlan(slots)).toThrow('shared pending slot');
    second.when.events.push({ event: 'cut_chain', status: 'resolved' }); expect(() => validateCombatPlan(slots)).not.toThrow();
  });
  it('preserves provider nullable types and real alternatives without treating every union as nullable', () => {
    const variants = toProvider(z.toJSONSchema(z.union([z.object({ check: z.number() }), z.object({ automatic: z.boolean() })])));
    expect(variants.anyOf).toHaveLength(2); expect(variants.nullable).not.toBe(true);
    const plan = CombatFlowResponseSchema.properties!.plan;
    expect(plan.properties!.version.minimum).toBe(2); expect(plan.properties!.bindings).toBeUndefined();
    expect(plan.properties!.events.items!.properties!.initiation.properties!.command.nullable).toBe(true);
    expect(CombatPlanSchema.safeParse(flowFixture()).success).toBe(true);
  });
});
