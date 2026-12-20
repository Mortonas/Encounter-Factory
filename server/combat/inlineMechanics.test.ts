import { describe, expect, it } from 'vitest';
import { flowState, observed } from './flowFixture.js';
import { nodeFields, terminalFields, renderCombatCardsMarkdown } from './presentation.js';
import { bindPreparedRules } from './flowValidation.js';
import { compactnessWarnings, validateCombatPlan } from './validation.js';
import { branchingCombatFixture } from './fixture.js';
import { guardText } from './flowPresentation.js';

const text = (fields: [string, string][]) => fields.map(([, value]) => value).join(' ');
const slots = (fields: [string, string][]) => fields.filter(([label]) => label.startsWith('Slot '));

describe('readable preparation cards', () => {
  it('keeps runnable mechanics while removing repeated lifecycle explanations from the primary card', () => {
    const plan = flowState().combat_plan;
    const first = text(nodeFields(plan.rounds[0].primary, plan));
    const later = text(nodeFields(plan.rounds[1].primary, plan));
    expect(first.split(/\s+/).length).toBeLessThan(370); // Previous canonical fixture: 471 words.
    expect(later.split(/\s+/).length).toBeLessThan(310); // Previous canonical fixture: 389 words.
    for (const value of ['Preparation:', 'Start once if not started', 'Captain can act', 'Warning:', 'Tell at initiation', 'Due action:', 'If pending, due next Captain turn', 'Intercept:', 'Interruption:', 'Prevent initiation (temporary):', 'Cancel pending:', 'Permanently disable unstarted:', 'See Shared rules.']) expect(first).toContain(value);
    expect(first).not.toContain('Captain cannot act: no');
    expect(first).toContain('\nSuccess:'); expect(first).toContain('\nFailure:');
    expect(compactnessWarnings(plan)).toContainEqual(expect.stringContaining('100 words'));
  });
  it('does not guess opposites of arbitrary authored observations', () => {
    const plan = flowState().combat_plan;
    expect(guardText(observed('captain_unavailable', false), plan)).toBe('Captain can act');
    expect(guardText(observed('escape_blocked', false), plan)).toBe('Not (River escape route is blocked)');
    plan.observations[0].description = 'Captain cannot act unless the bell rings';
    expect(guardText(observed('captain_unavailable', false), plan)).toBe('Not (Captain cannot act unless the bell rings)');
  });
});

describe('render-time event mechanics on primary cards', () => {
  it('prints complete initiation and execution mechanics on the first primary card without changing plan data', () => {
    const plan = flowState().combat_plan; const before = JSON.stringify(plan);
    const fields = nodeFields(plan.rounds[0].primary, plan); const card = text(fields);
    expect(slots(fields)).toHaveLength(1);
    for (const value of ['Start once if not started', "Captain: Prepare Cut (1 action, Captain's turn, priority 10)", "Captain: Axe (1 action, Captain's turn, priority 0)", 'AC 12', 'object HP 15', 'damage 1d8+3', 'next Captain turn', 'Miss: no damage.', 'adjacent to the unsecured chain', 'Cancel pending: Captain cannot act']) expect(card).toContain(value);
    expect(card).toContain('not started'); expect(card).toContain('If pending');
    expect(text(slots(fields))).not.toContain('☐');
    expect(JSON.stringify(plan)).toBe(before);
  });
  it('carries due mechanics into later primary cards and continuing combat without repeating initiation', () => {
    const plan = flowState().combat_plan;
    for (const fields of [nodeFields(plan.rounds[1].primary, plan), terminalFields(plan)]) {
      const carry = text(slots(fields));
      for (const value of ['If pending', 'recorded initiation', 'Captain: Axe (1 action', 'AC 12', 'object HP 15', '1d8+3', 'Cancel pending', 'See Shared rules.']) expect(carry).toContain(value);
      expect(renderCombatCardsMarkdown(plan)).toContain('resolved');
      expect(carry).not.toContain('Start once if not started');
      expect(carry).toContain('Carried from Round 1');
    }
  });
  it('includes an event introduced only by a matching override and identifies its authored initiation conditions', () => {
    const state = flowState(); const plan = state.combat_plan;
    plan.rounds[0].primary.initiates = [];
    const override = plan.rounds[0].overrides[0].node;
    override.initiates = ['cut_chain']; override.when = observed('escape_blocked'); override.applies_when = 'River route blocked';
    plan.events[0].initiation.command!.priority = 1;
    expect(() => validateCombatPlan(plan, state, true)).not.toThrow();
    const card = text(nodeFields(plan.rounds[0].primary, plan));
    expect(card).toContain('River route blocked'); expect(card).toContain('River escape route is blocked');
    expect(card).toContain('Start once if not started'); expect(card).toContain('AC 12');
  });
  it('does not show future events early or choose one event identity when a pending slot can be reused', () => {
    const state = flowState(); const plan = state.combat_plan;
    const second = structuredClone(plan.events[0]); second.id = 'second_cut'; second.name = 'Second chain cut';
    second.when.events.push({ event: 'cut_chain', status: 'resolved' });
    second.initiation.command!.id = 'prepare_second'; second.initiation.command!.priority = 12;
    second.execution.id = 'execute_second'; second.execution.priority = 1;
    plan.events.push(second); plan.rounds[1].primary.initiates.push(second.id);
    expect(() => validateCombatPlan(plan, state, true)).not.toThrow();
    expect(text(nodeFields(plan.rounds[0].primary, plan))).not.toContain('Second chain cut');
    const fields = nodeFields(plan.rounds[1].primary, plan);
    expect(slots(fields)).toHaveLength(1);
    expect(text(slots(fields))).toContain('Cut the gate chain'); expect(text(slots(fields))).toContain('Second chain cut');
    expect(text(slots(fields))).toContain('cut_chain'); expect(text(slots(fields))).toContain('second_cut');
  });
  it.each(['resolved', 'cancelled', 'not_started'] as const)('does not present an old event as pending when the current card explicitly requires %s', status => {
    const plan = flowState().combat_plan;
    plan.rounds[1].primary.when.events.push({ event: 'cut_chain', status });
    expect(slots(nodeFields(plan.rounds[1].primary, plan))).toEqual([]);
  });
  it('carries only the pre-initiation disable rule without due action when the current card explicitly requires unavailable', () => {
    const plan = flowState().combat_plan;
    plan.rounds[1].primary.when.events.push({ event: 'cut_chain', status: 'unavailable' });
    const fields = nodeFields(plan.rounds[1].primary, plan);
    expect(slots(fields)).toEqual([
      [
        'Slot 1 conditional event mechanics',
        'Cut the gate chain [cut_chain].\nInterruption:\nPermanently disable unstarted: Players bypass the gate — Abandon this unstarted attempt once the gate is bypassed.',
      ],
    ]);
    expect(text(fields)).not.toContain('Due action:');
    expect(text(fields)).not.toContain('Due if Cut the gate chain pending');
    expect(text(fields)).not.toContain('Captain: Axe');
  });
  it('groups potential events by their two authored slots in stable order', () => {
    const state = flowState(); const plan = state.combat_plan;
    const other = structuredClone(plan.events[0]); other.id = 'other'; other.name = 'Other attempt'; other.slot = 2;
    other.initiation.command!.id = 'prepare_other'; other.initiation.command!.priority = 12;
    other.execution.id = 'execute_other'; other.execution.priority = 1;
    plan.events.unshift(other); plan.rounds[1].primary.initiates.push('other');
    expect(() => validateCombatPlan(plan, state, true)).not.toThrow();
    expect(slots(nodeFields(plan.rounds[1].primary, plan)).map(([label]) => label)).toEqual(['Slot 1 conditional event mechanics', 'Slot 2 conditional event mechanics']);
  });
  it('inlines DC resolution and existing reaction triggers from the same source rules', () => {
    const state = flowState(); const plan = state.combat_plan; const event = plan.events[0];
    const rule = state.section_5_actors_structured!.actors[0].prepared_rules![1];
    rule.id = 'release'; rule.ability = 'Release Lever'; rule.target = 'Gate lever';
    rule.resolution = { kind: 'check', roll: 'Captain rolls 1d20+4 Dexterity', attack_bonus: null, dc: 17, ac: null, hp: null, damage: null, completion: 'on_success', success: 'Release the lever.', failure: 'Lever jams; resolve this attempt.' };
    state.section_5_actors_structured!.actors[0].actions.push('Release Lever (Action): Dexterity check.');
    event.execution.ability = rule.ability; event.execution.source!.rule = rule.id;
    state.combat_plan = bindPreparedRules(plan, state);
    expect(() => validateCombatPlan(state.combat_plan, state, true)).not.toThrow();
    let card = text(nodeFields(state.combat_plan.rounds[1].primary, state.combat_plan));
    expect(card).toContain('DC 17'); expect(card).toContain('Release the lever.'); expect(card).toContain('Lever jams');
    const reactive = state.combat_plan.events[0];
    const source = state.section_5_actors_structured!.actors[0].prepared_rules![1];
    source.resource = 'reaction'; state.section_5_actors_structured!.actors[0].actions.push('Release Lever (Reaction): When missed by an attack, trigger the lever.');
    state.section_5_actors_structured!.actors[0].actions = state.section_5_actors_structured!.actors[0].actions.filter(a => !a.startsWith('Release Lever (Action)'));
    reactive.major_consequence = false; reactive.execution.window.at = 'reaction_trigger'; reactive.execution.resource = 'reaction';
    reactive.execution.window.trigger = 'Captain is missed by an attack'; reactive.due = { after: 'same_window', window: { ...reactive.execution.window } };
    reactive.initiation = { instruction: 'Announce the existing lever reaction.', window: { ...reactive.execution.window }, command: null, no_cost_reason: 'The existing reaction trigger is observed without a preparation action.' };
    state.combat_plan = bindPreparedRules(state.combat_plan, state);
    expect(() => validateCombatPlan(state.combat_plan, state, true)).not.toThrow();
    card = text(nodeFields(state.combat_plan.rounds[0].primary, state.combat_plan));
    expect(card).toContain('reaction trigger (Captain): Captain is missed by an attack');
    expect(text(nodeFields(state.combat_plan.rounds[1].primary, state.combat_plan))).not.toContain('reaction trigger (Captain): Captain is missed by an attack');
  });
  it('preserves complete mechanics when the reading target is exceeded and leaves legacy cards alone', () => {
    const plan = flowState().combat_plan;
    plan.bindings.find(b => b.source.rule === 'axe_chain')!.mechanics.resolution.failure = 'Retain this full failure rule. '.repeat(25);
    expect(text(nodeFields(plan.rounds[1].primary, plan))).toContain('Retain this full failure rule. '.repeat(25));
    expect(compactnessWarnings(plan)).toContainEqual(expect.stringContaining('100 words'));
    const legacy = branchingCombatFixture();
    expect(renderCombatCardsMarkdown(legacy)).not.toContain('Slot 1');
    expect(renderCombatCardsMarkdown(legacy)).toContain('Cancellation:');
  });
});
