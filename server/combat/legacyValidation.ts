import type { FullPipelineState } from '../types.js';
import { LegacyCombatPlanSchema as CombatPlanSchema, type LegacyCombatPlan as CombatPlan, type LegacyCombatNode as CombatNode } from './schema.js';
const combatNodes = (plan: CombatPlan): CombatNode[] => plan.rounds.flatMap(r => [r.primary, ...r.overrides.map(o => o.node)]);

const words = (value: string) => value.trim().split(/\s+/).filter(Boolean).length;
const readable = (value: string) => value.replace(/_/g, ' ');
const executionTiming = (node: CombatNode) => `${readable(node.execute_at)} (${node.timing_actor})${node.execution_trigger ? `: ${node.execution_trigger}` : ''}`;
function destination(id: string, plan?: CombatPlan): string {
  if (!plan) return id;
  if (id === 'continuing_combat') return 'Beyond planned rounds';
  const terminal = plan.terminals.find(t => t.id === id);
  if (terminal) return terminal.outcome;
  for (const r of plan.rounds) {
    const node = [r.primary, ...r.overrides.map(o => o.node)].find(n => n.id === id);
    if (node) return `Round ${r.round}: ${node.directive}`;
  }
  return id;
}
function removedEvents(node: CombatNode, plan?: CombatPlan): string {
  return node.cancels.map(id => plan ? combatNodes(plan).find(n => n.event_id === id)?.directive || id : id).join('; ');
}
export function overrideSummary(node: CombatNode, plan?: CombatPlan): string {
  return `${node.directive} Tell ${readable(node.tell_at)}; execute ${executionTiming(node)}. Cancel: ${node.cancellation}.${node.cancels.length ? ` Permanently stop: ${removedEvents(node, plan)}.` : ''} Exit: ${node.transitions.map(t => `${t.condition} → ${destination(t.target, plan)}`).join('; ')}.`;
}
export function compactFields(node: CombatNode, plan?: CombatPlan): [string, string][] {
  return [
    ['Applies when', node.applies_when],
    ['Enemy goal / directive', `${node.goal} — ${node.directive}. Execute: ${executionTiming(node)}. Resources: ${node.commands.map(c => `${c.actor}: ${c.ability} [${readable(c.resource)}]`).join('; ')}.`],
    ['Tell', `${node.tell} (${readable(node.tell_at)}; ${node.timing_actor}).`],
    ['Intercept', `${node.intercept} Cancellation: ${node.cancellation}. Response: ${readable(node.response_window)}.${node.cancels.length ? ` Permanently stop: ${removedEvents(node, plan)}.` : ''}`],
    ['Transition / exit', node.transitions.map(t => `${t.condition} → ${destination(t.target, plan)}`).join('; ')],
    ['Fallback', node.fallback],
  ];
}

export function compactnessWarnings(plan: CombatPlan): string[] {
  return plan.rounds.flatMap(r => [
    ...(words(compactFields(r.primary, plan).map(([, v]) => v).join(' ')) > 100 ? [`Round ${r.round}: primary card exceeds 100 words; retain essential rules.`] : []),
    ...r.overrides.filter(o => words(overrideSummary(o.node, plan)) > 30).map(o => `Round ${r.round}: override ${o.priority} exceeds 30 words; retain essential rules.`),
  ]);
}

function signature(node: CombatNode): string {
  return JSON.stringify([node.directive, node.commands, node.tell_at, node.execute_at, node.execution_trigger, node.timing_actor, node.cancellation, node.cancels, node.transitions, node.fallback]);
}

export function validateCombatPlan(input: unknown, state?: FullPipelineState, bound = false): CombatPlan {
  const plan = CombatPlanSchema.parse(input);
  const nodes = combatNodes(plan);
  const errors: string[] = [];
  const allIds = [...nodes.map(n => n.id), ...plan.terminals.map(t => t.id), 'continuing_combat'];
  if (new Set(allIds).size !== allIds.length) errors.push('Node and terminal IDs must be unique (continuing_combat is reserved).');
  if (new Set(plan.objectives.map(o => o.id)).size !== plan.objectives.length) errors.push('Objective IDs must be unique.');
  const horizon = state?.mcd?.premise.target_rounds;
  if (horizon && plan.rounds.length !== horizon) errors.push(`Plan must cover exactly ${horizon} target rounds.`);
  const events = new Set(nodes.map(n => n.event_id));
  const roundById = new Map(plan.rounds.flatMap(r => [r.primary, ...r.overrides.map(o => o.node)].map(n => [n.id, r.round] as const)));
  for (const [index, round] of plan.rounds.entries()) {
    if (round.round !== index + 1) errors.push('Round numbers must be consecutive from 1.');
    const priorities = round.overrides.map(o => o.priority);
    if (new Set(priorities).size !== priorities.length) errors.push(`Round ${round.round}: duplicate override priorities.`);
    const variants = [round.primary, ...round.overrides.map(o => o.node)];
    if (new Set(variants.map(signature)).size !== variants.length) errors.push(`Round ${round.round}: consolidate equivalent branches.`);
  }
  for (const node of nodes) {
    for (const command of node.commands) validateCommandTiming(node, command, errors);
    if (node.major_consequence && !(node.response_window === 'full_turn_cycle' && (
      (node.tell_at === 'on_turn' && node.execute_at === 'next_turn' && node.timing_actor !== 'Environment') ||
      (node.tell_at === 'start_round' && node.execute_at === 'start_next_round' && node.timing_actor === 'Environment')
    ))) errors.push(`${node.id}: major consequence needs a full response cycle anchored to one actor or round.`);
    if (node.cancels.includes(node.event_id)) errors.push(`${node.id}: cannot execute its own cancelled event.`);
    for (const cancelled of node.cancels) if (!events.has(cancelled)) errors.push(`${node.id}: unknown cancelled event ${cancelled}.`);
    for (const objective of node.objectives) if (!plan.objectives.some(o => o.id === objective)) errors.push(`${node.id}: unknown objective ${objective}.`);
    for (const transition of node.transitions) {
      if (!allIds.includes(transition.target)) errors.push(`${node.id}: unknown transition ${transition.target}.`);
      const targetRound = roundById.get(transition.target);
      if (targetRound !== undefined && targetRound < (roundById.get(node.id) || 1)) errors.push(`${node.id}: transition cannot return to an earlier round.`);
    }
  }
  // A cancellation branch may never lead back to execution of that event,
  // even after reconverging with another round. Only declared transitions are
  // followed; terminal/overflow nodes end this structural traversal.
  const byId = new Map(nodes.map(n => [n.id, n]));
  const visited = new Set<string>();
  const active = new Set<string>();
  const visit = (id: string) => {
    if (active.has(id)) { errors.push(`Graph cycle at ${id}; use continuing_combat for prolonged fights.`); return; }
    const node = byId.get(id);
    if (visited.has(id) || !node) return;
    visited.add(id); active.add(id);
    for (const t of node.transitions) visit(t.target);
    active.delete(id);
  };
  for (const n of [plan.rounds[0].primary, ...plan.rounds[0].overrides.map(o => o.node)]) visit(n.id);
  for (const n of nodes) if (!visited.has(n.id)) errors.push(`${n.id}: unreachable branch; connect it or consolidate it.`);
  for (const source of nodes.filter(n => n.cancels.length)) {
    const pending = source.transitions.map(t => t.target);
    const seen = new Set<string>();
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      const next = byId.get(id);
      if (!next) continue;
      if (source.cancels.includes(next.event_id)) errors.push(`${source.id}: transition revives cancelled event ${next.event_id}.`);
      pending.push(...next.transitions.map(t => t.target));
    }
  }
  if (bound && state) validateBindings(plan, state, errors);
  if (errors.length) throw new Error(`[COMBAT_FLOW_INVALID] ${errors.join(' ')}`);
  return plan;
}

function validateCommandTiming(node: CombatNode, command: CombatNode['commands'][number], errors: string[]) {
  const fail = (reason: string) => errors.push(`${node.id}: ${reason}`);
  if (command.actor === 'Environment') {
    if (command.resource !== 'environment' || node.timing_actor !== 'Environment' || !['start_round', 'start_next_round', 'end_round'].includes(node.execute_at)) fail('environment commands need the environment resource and an explicit round window.');
    return;
  }
  if (command.resource === 'environment') fail(`${command.actor} cannot use the environment resource for creature abilities.`);
  if (command.actor !== node.timing_actor) fail(`${command.actor} cannot spend resources on ${node.timing_actor}'s turn/window; split directives by acting creature.`);
  if (['action', 'bonus_action', 'movement'].includes(command.resource) && !['on_turn', 'next_turn'].includes(node.execute_at)) fail(`${command.resource} must execute on the acting creature's own turn.`);
  if (command.resource === 'reaction' && (node.execute_at !== 'reaction_trigger' || !node.execution_trigger)) fail('reaction resource requires reaction_trigger timing and an explicit existing ability trigger.');
  if (command.resource === 'legendary_action' && (node.execute_at !== 'legendary_window' || !node.execution_trigger)) fail('legendary_action resource requires legendary_window timing and an explicit existing ability window.');
}

export function abilityResource(definition: string, ordinaryAction: boolean): string | undefined {
  // Actor abilities are prose today. Require an explicit cost marker for
  // off-turn/bonus abilities; do not infer executable actions from passive traits.
  const marker = definition.match(/(?:^|[(:.;])\s*(?:(?:as|using|costs?)\s+)?(?:an?\s+|\d+\s+)?(legendary action|bonus action|reaction|action|movement)\b/i)?.[1]?.toLowerCase();
  return marker?.replace(/ /g, '_') || (ordinaryAction ? 'action' : undefined);
}

function validateBindings(plan: CombatPlan, state: FullPipelineState, errors: string[]) {
  const actors = state.section_5_actors_structured?.actors ?? [];
  const terrain = state.section_4_zones_structured?.axes ?? [];
  const basic = ['Move', 'Dodge', 'Dash', 'Disengage', 'Help', 'Interact'];
  for (const node of combatNodes(plan)) {
    if (node.timing_actor !== 'Environment' && !actors.some(a => a.name === node.timing_actor)) errors.push(`${node.id}: unknown timing actor ${node.timing_actor}.`);
    for (const name of node.terrain) if (!terrain.some(t => t.name === name)) errors.push(`${node.id}: unknown terrain ${name}.`);
    for (const command of node.commands) {
      if (command.actor === 'Environment') {
        if (command.resource !== 'environment' || !node.terrain.includes(command.ability)) errors.push(`${node.id}: environment commands must reference a bound terrain axis.`);
        continue;
      }
      const actor = actors.find(a => a.name === command.actor);
      if (!actor) { errors.push(`${node.id}: unknown actor ${command.actor}.`); continue; }
      const actionDefinitions = [...(actor.actions ?? []), ...(actor.phases ?? []).flatMap(p => p.state_overrides.new_actions ?? [])];
      const traitDefinitions = [...(actor.traits ?? []), ...(actor.phases ?? []).flatMap(p => p.state_overrides.added_traits ?? [])];
      const matches = (definition: string) => definition === command.ability || definition.startsWith(`${command.ability}:`) || definition.startsWith(`${command.ability}.`) || definition.startsWith(`${command.ability} (`);
      const action = actionDefinitions.find(matches);
      const trait = traitDefinitions.find(matches);
      if (basic.includes(command.ability) && command.resource !== (command.ability === 'Move' ? 'movement' : 'action')) errors.push(`${node.id}: ${command.ability} must use its ordinary resource, not an extra reaction or bonus action.`);
      if (!basic.includes(command.ability)) {
        if (!action && !trait) errors.push(`${node.id}: unknown ability ${command.ability} for ${actor.name}.`);
        else if (command.resource !== abilityResource(action || trait || '', !!action)) errors.push(`${node.id}: ${command.ability} resource must match its existing action/trait cost; passive traits grant no actions.`);
      }
    }
    const spent = node.commands.filter(c => ['action', 'bonus_action', 'reaction'].includes(c.resource)).map(c => `${c.actor}:${c.resource}`);
    if (new Set(spent).size !== spent.length) errors.push(`${node.id}: duplicate action resources; combine multiattack into its existing action.`);
  }
}
