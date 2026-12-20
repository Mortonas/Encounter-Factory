import type { FullPipelineState } from '../types.js';
import { bindPreparedRules } from './flowValidation.js';
import type { CombatPlanV2, FlowCommand, FlowNode, Guard, PreparedRule } from './contracts.js';
import { branchingState } from './fixture.js';

export const always = (): Guard => ({ facts: [], events: [] });
export const observed = (fact: string, equals = true): Guard => ({ facts: [{ fact, equals }], events: [] });
export const captainTurn = () => ({ actor: 'Captain', at: 'on_turn' as const, trigger: null });
export function command(id: string, ability = 'Dodge', priority = 40, actor = 'Captain'): FlowCommand {
  return { id, actor, ability, resource: ability === 'Move' ? 'movement' : 'action', amount: 1, priority, window: { actor, at: 'on_turn', trigger: null }, when: always(), source: null };
}
export function preparedRules(): PreparedRule[] {
  return [
    { id: 'prepare_cut', name: 'Brace for cutting', ability: 'Prepare Cut', target: 'Gate chain', prerequisites: ['Captain is available and adjacent to the unsecured chain'], resource: 'action', amount: 1,
      resolution: { kind: 'automatic', roll: null, attack_bonus: null, dc: null, ac: null, hp: null, damage: null, completion: 'on_success', success: 'Brace and announce the cut; make the attempt pending.', failure: 'If unavailable, do not initiate or spend an action.' } },
    { id: 'axe_chain', name: 'Axe against the gate chain', ability: 'Axe', target: 'Gate chain', prerequisites: ['Captain is available and adjacent to the unsecured chain'], resource: 'action', amount: 1,
      resolution: { kind: 'attack', roll: 'Captain rolls 1d20 + 5 against chain AC', attack_bonus: 5, dc: null, ac: 12, hp: 15, damage: '1d8+3', completion: 'at_zero_hp', success: 'Apply damage to remaining chain HP; close the gate only at zero HP.', failure: 'Miss: no damage. Resolve this attempt; the gate remains open.' } },
  ];
}

export function flowFixture(): CombatPlanV2 {
  const node = (id: string, round: number): FlowNode => ({
    id, applies_when: 'Combat remains contested', when: always(), goal: 'Hold the crossing', directive: 'Hold cover while guards protect the prisoner.',
    commands: [command(`${id}_captain`), command(`${id}_guard`, 'Dodge', 40, 'Guard')],
    fallback_commands: [command(`${id}_fallback`, 'Dodge', 90)], initiates: [], terrain: ['Gate'], objectives: ['crossing'],
    transitions: [{ condition: 'Prisoner rescued', target: 'victory' }, { condition: 'Enemies reach river exit', target: 'retreat' }, { condition: 'Still contested', target: round === 1 ? 'round_two' : 'continuing_combat' }],
    details: 'Normal actor resources only. Terminal conditions and independent event rules remain authoritative.',
  });
  const one = node('round_one', 1); one.initiates = ['cut_chain'];
  const secured = node('secured', 1); secured.when = observed('chain_secured'); secured.applies_when = 'Players secure the chain';
  secured.directive = 'Defend the secured gate.'; secured.commands[0].priority = 5; secured.commands[1].priority = 5;
  secured.fallback_commands[0].priority = 91;
  secured.transitions[2].target = 'protected';
  const bypass = node('bypass', 1); bypass.when = observed('gate_bypassed'); bypass.applies_when = 'Players bypass the gate';
  bypass.directive = 'Disengage toward the existing river exit if open.';
  bypass.commands = [command('bypass_move', 'Disengage', 2)]; bypass.commands[0].when = observed('escape_blocked', false);
  bypass.fallback_commands[0].priority = 92;
  const two = node('round_two', 2); const protectedNode = node('protected', 2);
  protectedNode.when = observed('chain_secured'); protectedNode.applies_when = 'Chain secured'; protectedNode.directive = 'Hold the secured crossing.';
  protectedNode.commands[0].priority = 5; protectedNode.commands[1].priority = 5; protectedNode.fallback_commands[0].priority = 91;
  const initiation = command('prepare_cut', 'Prepare Cut', 10); initiation.source = { kind: 'actor', owner: 'Captain', rule: 'prepare_cut' };
  const execution = command('execute_cut', 'Axe', 0); execution.source = { kind: 'actor', owner: 'Captain', rule: 'axe_chain' };
  execution.when = { facts: [{ fact: 'captain_unavailable', equals: false }, { fact: 'chain_reachable', equals: true }], events: [] };
  return {
    version: 2, opening: 'A prisoner crosses the courtyard.', enemy_objective: 'Escort the prisoner through the gate.', starting_positions: 'Captain beside chain; Guard at gate; party may approach either bank.',
    objectives: [{ id: 'crossing', name: 'Gate chain', mechanics: 'AC 12, HP 15. Damage persists; the gate closes only when chain HP reaches zero. Rescue ends combat only under the declared victory condition.' }], objective_counter: null,
    observations: [
      { id: 'captain_unavailable', description: 'Captain cannot act' }, { id: 'chain_secured', description: 'Players secure the chain' },
      { id: 'chain_reachable', description: 'Captain can reach the chain' }, { id: 'gate_bypassed', description: 'Players bypass the gate' },
      { id: 'escape_blocked', description: 'River escape route is blocked' }, { id: 'prisoner_rescued', description: 'Prisoner is rescued' }, { id: 'enemies_escaped', description: 'Enemies reach the river exit' },
    ],
    events: [{ id: 'cut_chain', name: 'Cut the gate chain', slot: 1,
      when: { facts: [{ fact: 'captain_unavailable', equals: false }, { fact: 'chain_reachable', equals: true }], events: [] },
      initiation: { instruction: 'Use Prepare Cut at the chain.', window: captainTurn(), command: initiation, no_cost_reason: null },
      tell: 'The captain braces an axe over the chain and shouts “Seal the gate!”', major_consequence: true,
      due: { after: 'next_actor_turn', window: captainTurn() }, execution,
      cancellations: [
        { scope: 'prevent_initiation', when: observed('chain_secured'), reason: 'A secured chain cannot be prepared for cutting.' },
        { scope: 'cancel_pending', when: observed('chain_secured'), reason: 'Securing the chain permanently stops this pending attempt.' },
        { scope: 'cancel_pending', when: observed('captain_unavailable'), reason: 'Incapacitation permanently stops this pending attempt even if the captain recovers.' },
        { scope: 'disable_before_initiation', when: observed('gate_bypassed'), reason: 'Abandon this unstarted attempt once the gate is bypassed.' },
      ], intercept: 'Secure the chain or prevent the Captain from acting before its next turn.', invalidation: 'cancel_pending',
      details: 'Spend preparation action now and a separate attack action next own turn. This is one attack, not automatic chain destruction. Any retry needs a separately prepared event.' }],
    rounds: [{ round: 1, primary: one, overrides: [{ priority: 1, node: secured }, { priority: 2, node: bypass }] }, { round: 2, primary: two, overrides: [{ priority: 1, node: protectedNode }] }],
    terminals: [{ id: 'victory', condition: 'Prisoner rescued', when: observed('prisoner_rescued'), outcome: 'End combat immediately; the prisoner escapes safely.' }, { id: 'retreat', condition: 'Enemies reach river exit', when: observed('enemies_escaped'), outcome: 'End pursuit here; enemy escape changes the next scene.' }],
    continuing_combat: 'Available guards hold the existing crossing. Keep pending attempts and their original due windows; never restore actions, chain HP, or cancelled cutting.',
    continuing_commands: [command('overflow_captain'), command('overflow_guard', 'Dodge', 40, 'Guard')], bindings: [],
  };
}
export function flowState(): FullPipelineState & { combat_plan: CombatPlanV2 } {
  const legacy = branchingState();
  const actors = legacy.section_5_actors_structured!;
  actors.actors[0].actions = ['Prepare Cut (Action): Brace at the chain and announce the attempt.', 'Axe: Melee attack +5, 1d8+3 damage.'];
  actors.actors[0].prepared_rules = preparedRules();
  actors.actors.push({ ...actors.actors[0], name: 'Guard', actions: [], prepared_rules: [] });
  legacy.section_4_zones_structured!.axes[0].objects = [{ name: 'Gate chain', ac: 12, hp: 15 }];
  return { ...legacy, combat_plan: bindPreparedRules(flowFixture(), legacy) };
}
