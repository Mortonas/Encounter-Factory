import type { LegacyCombatPlan as CombatPlan, LegacyCombatNode as CombatNode } from './schema.js';
import type { FullPipelineState } from '../types.js';

// Fictional, provider-free fixture shared across validation and every output.
// Frozen v1 compatibility data, not a new-generation example. Complete v2
// mechanics and source bindings are exercised by flowFixture.ts.
export function branchingCombatFixture(): CombatPlan {
  const node = (id: string, event: string, directive: string, target: string): CombatNode => ({
    id, event_id: event, goal: 'Secure the crossing', applies_when: 'Captain alive; gate intact',
    directive, commands: [{ actor: 'Captain', ability: 'Interact', resource: 'action' }],
    tell: 'The captain raises an axe toward the gate chain.', tell_at: 'on_turn', execute_at: 'next_turn', timing_actor: 'Captain',
    major_consequence: true, response_window: 'full_turn_cycle',
    intercept: 'Occupy the chain platform before the next Captain turn.',
    cancellation: 'Captain unable to reach or act at the chain.', cancels: [], terrain: ['Gate'], objectives: ['crossing'],
    special_directives: ['Cut the chain'], transitions: [{ condition: 'When this round ends', target }, { condition: 'Prisoner rescued', target: 'victory' }],
    fallback: 'Available guards Dodge at the gate using remaining actions; retreat if captain falls.',
    details: 'Cut requires the Captain action on the next turn. Chain AC 12, HP 15. Incapacitation cancels cutting; it never grants an extra attack.',
  });
  const primary = node('round_one', 'cut_chain', 'Prepare to cut the gate chain.', 'round_two');
  const cancelled = node('cancelled', 'defend_gate', 'Defend the gate; abandon cutting.', 'protected');
  cancelled.cancels = ['cut_chain']; cancelled.applies_when = 'Players secure the chain platform';
  cancelled.major_consequence = false; cancelled.response_window = 'ordinary_action'; cancelled.execute_at = 'on_turn';
  const bypass = node('bypass', 'withdraw', 'Disengage toward the river.', 'retreat');
  bypass.applies_when = 'Players bypass the gate'; bypass.execute_at = 'on_turn'; bypass.major_consequence = false; bypass.response_window = 'ordinary_action';
  const roundTwo = node('round_two', 'hold_gate', 'Hold the crossing; pressure the rescue route.', 'continuing_combat');
  const protectedNode = node('protected', 'protect_crossing', 'Defend the secured crossing; cutting stays cancelled.', 'continuing_combat');
  protectedNode.applies_when = 'Chain secured by players'; protectedNode.major_consequence = false; protectedNode.response_window = 'ordinary_action'; protectedNode.execute_at = 'on_turn';
  return {
    version: 1, opening: 'A prisoner is being led across the courtyard.', enemy_objective: 'Move the prisoner through the gate.', starting_positions: 'Captain at chain; guards at gate; party may approach from either bank.',
    objectives: [{ id: 'crossing', name: 'Gate chain', mechanics: 'AC 12, HP 15. Breaking the chain closes the gate. No extra actions.' }],
    objective_counter: null,
    rounds: [
      { round: 1, primary, overrides: [
        { priority: 2, node: bypass },
        { priority: 1, node: cancelled },
      ] },
      { round: 2, primary: roundTwo, overrides: [{ priority: 1, node: protectedNode }] },
    ],
    terminals: [{ id: 'victory', condition: 'Prisoner rescued', outcome: 'End combat immediately; the prisoner escapes safely.' }, { id: 'retreat', condition: 'Enemies reach river exit', outcome: 'End pursuit here; enemy escape changes the next scene.' }],
    continuing_combat: 'Available guards hold the gate with remaining actions. Target nearest exposed foe; retreat if the captain falls. Do not restart cancelled cutting.',
  };
}

export function branchingState(): FullPipelineState & { combat_plan: CombatPlan } {
  return {
    combat_plan: branchingCombatFixture(),
    mcd: { premise: { target_rounds: 2, setting: 'River Gate' }, party: { size: 4, avg_level: 5 }, parameters: { target_difficulty: 'Hard' } } as any,
    section_5_actors_structured: { actors: [{ name: 'Captain', actions: ['Axe: attack'], traits: [], phases: [], hp: 50, ac: 15, dpr: 12, type: 'Anchor', initiative_bonus: 2 }] } as any,
    section_4_zones_structured: { axes: [{ name: 'Gate', type: 'Hazard' }] } as any,
  };
}
