import type { ActorPhase, FullPipelineState } from '../types.js';
import { CombatPlanV2Schema, PreparedRuleSchema, flowCommands, type CombatPlanV2, type FlowCommand, type Guard, type RuleReference, type PreparedRule } from './contracts.js';
import { abilityResource } from './legacyValidation.js';
import { complexityBudgetFor } from './terrainPolicy.js';

export const referenceKey = (s: RuleReference) => JSON.stringify([s.kind, s.owner, s.rule]);
export const combineGuards = (...guards: Guard[]): Guard => ({ facts: guards.flatMap(g => g.facts), events: guards.flatMap(g => g.events) });
export function guardsOverlap(a: Guard, b: Guard): boolean {
  return !a.facts.some(x => b.facts.some(y => x.fact === y.fact && x.equals !== y.equals)) &&
    !a.events.some(x => b.events.some(y => x.event === y.event && x.status !== y.status));
}
export function commandsCompete(a: FlowCommand, b: FlowCommand): boolean {
  return a.actor === b.actor && a.resource === b.resource && a.window.actor === b.window.actor && a.window.at === b.window.at;
}
export function preparedRule(state: FullPipelineState, source: RuleReference): PreparedRule | undefined {
  const owner = source.kind === 'actor' ? state.section_5_actors_structured?.actors.find(a => a.name === source.owner) : state.section_4_zones_structured?.axes.find(a => a.name === source.owner);
  const rule = owner?.prepared_rules?.find(r => r.id === source.rule);
  if (!rule) return undefined;
  // Hydrated upstream sections are passthrough data. Validate and canonicalize
  // source keys before comparing them with the schema-parsed saved binding.
  const parsed = PreparedRuleSchema.safeParse(rule);
  if (!parsed.success) throw new Error(`[COMBAT_FLOW_INVALID] Invalid prepared rule ${source.owner}/${source.rule}: ${parsed.error.message}`);
  return parsed.data;
}
export function bindPreparedRules(plan: CombatPlanV2, state: FullPipelineState): CombatPlanV2 {
  const references = new Map(flowCommands(plan).flatMap(c => c.source ? [[referenceKey(c.source), c.source] as const] : []));
  return { ...plan, bindings: [...references.values()].map(source => {
    const mechanics = preparedRule(state, source);
    if (!mechanics) throw new Error(`[COMBAT_FLOW_INVALID] Missing prepared rule ${source.owner}/${source.rule}; repair upstream mechanics, not math.`);
    return { source: { ...source }, mechanics: structuredClone(mechanics) };
  }) };
}

export function ruleErrors(rule: PreparedRule): string[] {
  const errors: string[] = []; const r = rule.resolution;
  if (r.kind === 'automatic' ? r.roll !== null : !r.roll) errors.push('roll must be explicit for attack/check/save and null for an expressly automatic prepared rule');
  if (r.kind === 'attack' && (r.attack_bonus === null || !r.damage)) errors.push('attack needs attack bonus and damage; null AC uses the target current AC');
  if (r.hp !== null && r.ac === null) errors.push('a fixed-HP object needs explicit target AC');
  if (r.kind === 'attack' && r.hp !== null && r.completion !== 'at_zero_hp') errors.push('attacks against fixed-HP objects must use at_zero_hp completion; a hit is not destruction');
  if (['check', 'save'].includes(r.kind) && r.dc === null) errors.push('check/save needs DC');
  if (r.completion === 'at_zero_hp' && (r.hp === null || r.ac === null || !r.damage || r.kind !== 'attack')) errors.push('destruction needs an attack, object AC/HP and damage; damaging is not destroying');
  if (r.damage && !/^\s*(?:\d+d\d+(?:\s*[+-]\s*\d+)?|\d+)\s*$/i.test(r.damage)) errors.push('damage must be a concrete dice expression or number');
  const dice = r.damage?.trim().match(/^(\d+)d(\d+)/i);
  if (dice && (Number(dice[1]) < 1 || Number(dice[2]) < 2)) errors.push('damage dice need a positive count and at least two sides');
  return errors.map(e => `${rule.id}: ${e}.`);
}

function validateWindow(c: FlowCommand, errors: string[]) {
  const fail = (s: string) => errors.push(`${c.id}: ${s}`);
  if (c.actor !== c.window.actor) fail('command must use its own actor window.');
  if (c.actor === 'Environment') {
    if (c.resource !== 'environment' || !['start_round', 'end_round'].includes(c.window.at)) fail('Environment needs environment resource and round timing.');
  } else {
    if (c.resource === 'environment') fail('creatures cannot spend environment resources.');
    if (['action', 'bonus_action', 'movement'].includes(c.resource) && c.window.at !== 'on_turn') fail('ordinary resources require the actor own turn.');
    if (c.resource === 'reaction' && (c.window.at !== 'reaction_trigger' || !c.window.trigger)) fail('reaction needs its existing trigger.');
    if (c.resource === 'legendary_action' && (c.window.at !== 'legendary_window' || !c.window.trigger)) fail('legendary action needs its existing window.');
  }
  if (['action', 'bonus_action', 'reaction'].includes(c.resource) && c.amount !== 1) fail('ordinary action resource amount must be one.');
}

export function validateFlowPlan(input: unknown, state?: FullPipelineState, bound = false): CombatPlanV2 {
  const plan = CombatPlanV2Schema.parse(input); const errors: string[] = [];
  const nodes = plan.rounds.flatMap(r => [r.primary, ...r.overrides.map(o => o.node)]);
  const commands = flowCommands(plan);
  if (state?.mcd?.terrain_policy && (
    nodes.some(node => node.terrain.length) ||
    commands.some(command => command.actor === 'Environment' || command.source?.kind === 'terrain') ||
    plan.bindings.some(binding => binding.source.kind === 'terrain')
  )) {
    errors.push('Base encounter must use actor mechanics without generated terrain or Environment commands.');
  }
  const facts = new Set(plan.observations.map(f => f.id)); const eventIds = new Set(plan.events.map(e => e.id));
  const nodeIds = [...nodes.map(n => n.id), ...plan.terminals.map(t => t.id), 'continuing_combat'];
  const unique = (values: string[], label: string) => { if (new Set(values).size !== values.length) errors.push(`Duplicate ${label}.`); };
  unique(nodeIds, 'node/terminal IDs'); unique(commands.map(c => c.id), 'command IDs'); unique(plan.events.map(e => e.id), 'event IDs');
  unique(plan.observations.map(f => f.id), 'observation IDs'); unique(plan.objectives.map(o => o.id), 'objective IDs');
  unique(plan.bindings.map(b => referenceKey(b.source)), 'binding references');
  const guard = (g: Guard, owner: string) => {
    for (const f of g.facts) if (!facts.has(f.fact)) errors.push(`${owner}: unknown observation ${f.fact}.`);
    for (const e of g.events) if (!eventIds.has(e.event)) errors.push(`${owner}: unknown event ${e.event}.`);
    if (!guardsOverlap(g, g)) errors.push(`${owner}: contradictory conditions.`);
  };
  for (const c of commands) { guard(c.when, c.id); validateWindow(c, errors); }
  const horizon = state?.mcd?.premise.target_rounds;
  if (horizon && horizon !== plan.rounds.length) errors.push(`Plan must cover exactly ${horizon} target rounds.`);
  if (state?.mcd?.premise?.encounter_structure && horizon) {
    const budget = complexityBudgetFor(state.mcd.premise);
    const modeLabel =
      state.mcd.premise.is_boss_fight && state.mcd.premise.encounter_structure !== 'Boss'
        ? `${state.mcd.premise.encounter_structure} (Boss)`
        : state.mcd.premise.encounter_structure;
    if (plan.events.length > budget.maxConsequentialEvents) {
      errors.push(`Plan has ${plan.events.length} consequential events, exceeding the ${budget.maxConsequentialEvents}-event complexity budget for ${modeLabel} (${horizon} rounds).`);
    }
  }
  const roundOf = new Map(plan.rounds.flatMap(r => [r.primary, ...r.overrides.map(o => o.node)].map(n => [n.id, r.round] as const)));
  for (const [i, round] of plan.rounds.entries()) {
    if (round.round !== i + 1) errors.push('Round numbers must be consecutive from 1.');
    unique(round.overrides.map(o => String(o.priority)), `override priorities in round ${round.round}`);
    const signatures = [round.primary, ...round.overrides.map(o => o.node)].map(n => JSON.stringify([n.when, n.directive, n.commands, n.fallback_commands, n.initiates, n.transitions]));
    unique(signatures, `equivalent branches in round ${round.round}; consolidate`);
  }
  const initiationCounts = new Map<string, number>();
  for (const n of nodes) {
    guard(n.when, n.id);
    if (!n.commands.length && !n.initiates.length) errors.push(`${n.id}: missing default behavior.`);
    for (const e of n.initiates) {
      if (!eventIds.has(e)) errors.push(`${n.id}: unknown initiation event ${e}.`);
      initiationCounts.set(e, (initiationCounts.get(e) ?? 0) + 1);
    }
    for (const o of n.objectives) if (!plan.objectives.some(v => v.id === o)) errors.push(`${n.id}: unknown objective ${o}.`);
    for (const t of n.transitions) {
      if (!nodeIds.includes(t.target)) errors.push(`${n.id}: unknown transition ${t.target}.`);
      const currentRound = roundOf.get(n.id);
      if (currentRound !== undefined && (roundOf.get(t.target) ?? Infinity) <= currentRound) errors.push(`${n.id}: transition must advance rounds; use continuing_combat instead of cycles.`);
    }
  }
  const reached = new Set(plan.rounds[0] ? [plan.rounds[0].primary.id, ...plan.rounds[0].overrides.map(o => o.node.id)] : []);
  for (const n of nodes) if (reached.has(n.id)) n.transitions.forEach(t => reached.add(t.target));
  for (const n of nodes) if (!reached.has(n.id)) errors.push(`${n.id}: unreachable branch.`);
  for (const t of plan.terminals) guard(t.when, t.id);
  for (const e of plan.events) {
    guard(e.when, e.id); e.cancellations.forEach(c => guard(c.when, e.id));
    guard(combineGuards(nodes.find(n => n.initiates.includes(e.id))?.when ?? { facts: [], events: [] }, e.when, { facts: [], events: [{ event: e.id, status: 'not_started' }] }), `${e.id} initiation`);
    if (initiationCounts.get(e.id) !== 1) errors.push(`${e.id}: author exactly one initiation location; selecting later cards never restarts it.`);
    if (e.initiation.command ? e.initiation.no_cost_reason !== null : !e.initiation.no_cost_reason) errors.push(`${e.id}: distinguish paid initiation from explicitly cost-free initiation.`);
    if (e.initiation.command && JSON.stringify(e.initiation.window) !== JSON.stringify(e.initiation.command.window)) errors.push(`${e.id}: initiation cost window must match initiation timing.`);
    if (JSON.stringify(e.due.window) !== JSON.stringify(e.execution.window)) errors.push(`${e.id}: execution cost window must match due timing.`);
    if (e.due.after === 'same_window' && e.initiation.command && commandsCompete(e.initiation.command, e.execution)) errors.push(`${e.id}: same-window initiation and execution cannot require competing uses of one resource; combine the cost or use different legal resources/windows.`);
    if (!e.execution.source) errors.push(`${e.id}: consequential execution needs a prepared mechanical rule; Interact alone is incomplete.`);
    const ownTurn = e.initiation.window.actor !== 'Environment' && e.initiation.window.at === 'on_turn' && e.due.window.at === 'on_turn' && e.initiation.window.actor === e.due.window.actor;
    const nextRound = e.initiation.window.actor === 'Environment' && e.due.window.actor === 'Environment' && e.initiation.window.at === 'start_round' && e.due.window.at === 'start_round';
    if ((e.due.after === 'next_actor_turn' && !ownTurn) || (e.due.after === 'next_round' && !nextRound) || (e.due.after === 'same_window' && JSON.stringify(e.initiation.window) !== JSON.stringify(e.due.window))) errors.push(`${e.id}: invalid relative due window.`);
    if (e.major_consequence && !((e.due.after === 'next_actor_turn' && ownTurn) || (e.due.after === 'next_round' && nextRound))) errors.push(`${e.id}: major consequence needs a full response cycle from initiation/tell to next own turn or next round.`);
    if (e.when.events.some(v => v.event === e.id && v.status !== 'not_started')) errors.push(`${e.id}: initiation cannot restart a previous attempt.`);
  }
  // Two named slots bound pending bookkeeping. Reusing a slot requires a
  // structured final-status dependency, not a forecast round or prose promise.
  for (const [i, a] of plan.events.entries()) for (const b of plan.events.slice(i + 1)) {
    const afterFinal = (x: typeof a, y: typeof a) => x.when.events.some(v => v.event === y.id && ['cancelled', 'resolved', 'unavailable'].includes(v.status));
    if (a.slot === b.slot && !afterFinal(a, b) && !afterFinal(b, a)) errors.push(`${a.id}/${b.id}: shared pending slot needs an explicit final-status dependency; at most two pending events.`);
  }
  // Only declarations are compared: no battlefield or roll simulation here.
  const contextual = (c: FlowCommand, g: Guard) => {
    const when = combineGuards(g, c.when);
    if (!guardsOverlap(when, when)) errors.push(`${c.id}: contradictory conditions after composing applicability and lifecycle requirements.`);
    return { ...c, when };
  };
  const eventCommands = plan.events.flatMap(e => [
    ...(e.initiation.command ? [contextual(e.initiation.command, combineGuards(nodes.find(n => n.initiates.includes(e.id))?.when ?? { facts: [], events: [] }, e.when, { facts: [], events: [{ event: e.id, status: 'not_started' }] }))] : []),
    contextual(e.execution, { facts: [], events: [{ event: e.id, status: 'pending' }] }),
  ]);
  const checkTies = (list: FlowCommand[]) => {
    for (const [i, a] of list.entries()) for (const b of list.slice(i + 1)) if (commandsCompete(a, b) && a.priority === b.priority && guardsOverlap(a.when, b.when)) errors.push(`${a.id}/${b.id}: ambiguous equal-priority command conflict.`);
  };
  for (const r of plan.rounds) checkTies([...r.primary.commands.map(c => contextual(c, r.primary.when)), ...r.primary.fallback_commands.map(c => contextual(c, r.primary.when)), ...r.overrides.flatMap(o => [...o.node.commands, ...o.node.fallback_commands].map(c => contextual(c, o.node.when))), ...eventCommands]);
  checkTies([...plan.continuing_commands, ...eventCommands]);
  if (bound && state) validateBound(plan, state, errors);
  if (errors.length) throw new Error(`[COMBAT_FLOW_INVALID] ${errors.join(' ')}`);
  return plan;
}

// A plan is preparation data, not a live phase tracker. Only timer triggers can
// be established from a card's round; prose facts/current_phase_id do not prove
// HP, death or environmental prerequisites. Prior phases and their stalls must
// also have completed before a later phase can supply an ability.
function phaseActiveByRound(phases: ActorPhase[], index: number, round: number): boolean {
  let readyRound = 1;
  for (const phase of phases.slice(0, index + 1)) {
    const delay = phase.transition_overhead ?? 0;
    if (phase.trigger.type !== 'ROUND_TIMER' || !Number.isInteger(phase.trigger.value) || phase.trigger.value < 1 || !Number.isInteger(delay) || delay < 0) return false;
    readyRound = Math.max(readyRound, phase.trigger.value) + delay;
  }
  return readyRound <= round;
}

function commandRounds(plan: CombatPlanV2): Map<FlowCommand, number> {
  const rounds = new Map<FlowCommand, number>();
  const initiations = new Map<string, number>();
  for (const round of plan.rounds) for (const node of [round.primary, ...round.overrides.map(o => o.node)]) {
    for (const c of [...node.commands, ...node.fallback_commands]) rounds.set(c, round.round);
    for (const id of node.initiates) initiations.set(id, Math.min(initiations.get(id) ?? Infinity, round.round));
  }
  for (const event of plan.events) {
    const start = initiations.get(event.id) ?? 0;
    if (event.initiation.command) rounds.set(event.initiation.command, start);
    // next_actor_turn is relative to actual turns, not a guaranteed round
    // increment. Never infer a later card's phase availability for a pending event.
    rounds.set(event.execution, start + (event.due.after === 'next_round' ? 1 : 0));
  }
  for (const c of plan.continuing_commands) rounds.set(c, plan.rounds.length + 1);
  return rounds;
}

function validateBound(plan: CombatPlanV2, state: FullPipelineState, errors: string[]) {
  const actors = state.section_5_actors_structured?.actors ?? []; const axes = state.section_4_zones_structured?.axes ?? [];
  for (const owner of [...actors, ...axes]) {
    const ids = owner.prepared_rules?.map(r => r.id) ?? [];
    if (new Set(ids).size !== ids.length) errors.push(`${owner.name}: duplicate prepared rule IDs.`);
  }
  const objects = axes.flatMap(a => a.objects ?? []);
  if (new Set(objects.map(o => o.name)).size !== objects.length) errors.push('Terrain object names must be unique.');
  const basics: Record<string, string> = { Move: 'movement', Dodge: 'action', Dash: 'action', Disengage: 'action', Help: 'action', Interact: 'action' };
  const earliestRounds = commandRounds(plan);
  for (const n of plan.rounds.flatMap(r => [r.primary, ...r.overrides.map(o => o.node)])) for (const terrain of n.terrain) if (!axes.some(a => a.name === terrain)) errors.push(`${n.id}: unknown terrain ${terrain}.`);
  for (const c of flowCommands(plan)) {
    const actor = actors.find(a => a.name === c.actor);
    if (c.actor !== 'Environment' && !actor) errors.push(`${c.id}: unknown actor ${c.actor}.`);
    const match = (s: string) => s === c.ability || [':', '.', ' ('].some(separator => s.startsWith(`${c.ability}${separator}`));
    const phases = actor?.phases ?? [];
    const available = (base: string[], additions: (phase: ActorPhase) => string[]) => {
      const definitions = [...new Set(phases.flatMap(additions).filter(match))];
      for (const definition of definitions) {
        // Identical repeated base definitions grant nothing new. Differently
        // authored same-name abilities remain gated: the command cannot identify
        // which version its prepared rule intends to use.
        if (base.includes(definition)) continue;
        if (!phases.some((phase, index) => additions(phase).includes(definition) && phaseActiveByRound(phases, index, earliestRounds.get(c) ?? 0))) {
          errors.push(`${c.id}: phase ability ${c.ability} is not guaranteed active in its earliest execution round; use a base ability when phase prerequisites cannot be established.`);
        }
      }
      return [...base, ...definitions];
    };
    const actions = available(actor?.actions ?? [], phase => phase.state_overrides.new_actions ?? []);
    const traits = available(actor?.traits ?? [], phase => phase.state_overrides.added_traits ?? []);
    const action = actions.find(match); const trait = traits.find(match);
    const explicitAmount = (action || trait || '').match(/\b(?:costs?|using)\s+(\d+)\s+(?:legendary action|bonus action|reaction|action|movement)/i)?.[1];
    if (c.actor !== 'Environment') {
      if (basics[c.ability]) { if (c.resource !== basics[c.ability]) errors.push(`${c.id}: basic ability resource mismatch.`); }
      else if (!(action || trait)) errors.push(`${c.id}: unknown ability ${c.ability}.`);
      else if (c.resource !== abilityResource(action || trait || '', !!action)) errors.push(`${c.id}: existing ability resource mismatch; passive traits grant no actions.`);
      if (explicitAmount && c.amount !== Number(explicitAmount)) errors.push(`${c.id}: amount must match the existing ability resource cost.`);
    }
    if (!c.source) {
      if (!basics[c.ability] || c.actor === 'Environment') errors.push(`${c.id}: nonbasic command requires a prepared rule.`);
      continue;
    }
    if (c.source.kind === 'actor' && c.source.owner !== c.actor) errors.push(`${c.id}: actor rule belongs to another actor.`);
    const rule = preparedRule(state, c.source);
    const sourceKey = referenceKey(c.source);
    const binding = plan.bindings.find(b => referenceKey(b.source) === sourceKey);
    if (!rule || !binding) { errors.push(`${c.id}: missing prepared rule/binding ${c.source.owner}/${c.source.rule}.`); continue; }
    if (JSON.stringify(rule) !== JSON.stringify(binding.mechanics)) errors.push(`${c.id}: bound mechanics differ from authoritative upstream source.`);
    errors.push(...ruleErrors(rule));
    const object = objects.find(o => o.name === rule.target);
    if (rule.resolution.hp !== null || (rule.resolution.kind === 'attack' && object)) {
      if (!object || object.ac !== rule.resolution.ac || object.hp !== rule.resolution.hp) errors.push(`${c.id}: object AC/HP must match the actual named terrain object.`);
    }
    if (rule.ability !== c.ability || rule.resource !== c.resource || rule.amount !== c.amount) errors.push(`${c.id}: command must use prepared ability and exact resource cost.`);
    const limits = state.mechanics?.mechanics;
    if (limits && c.actor !== 'Environment' && ((rule.resolution.attack_bonus ?? 0) > limits.max_attack_bonus || (rule.resolution.kind === 'save' && (rule.resolution.dc ?? 0) > limits.max_save_dc))) errors.push(`${c.id}: prepared rule exceeds authoritative attack/save targets.`);
    if (limits && rule.resolution.damage) {
      const damage = rule.resolution.damage.replace(/\s/g, '');
      const dice = damage.match(/^(\d+)d(\d+)(?:([+-])(\d+))?$/i);
      const average = dice ? Number(dice[1]) * (Number(dice[2]) + 1) / 2 + (dice[3] === '-' ? -1 : 1) * Number(dice[4] ?? 0) : Number(damage);
      if (average > limits.max_single_action_damage) errors.push(`${c.id}: prepared damage exceeds authoritative single-action damage cap.`);
    }
  }
  const expected = new Set(flowCommands(plan).flatMap(c => c.source ? [referenceKey(c.source)] : []));
  for (const b of plan.bindings) if (!expected.has(referenceKey(b.source))) errors.push('Unused prepared binding; remove stale mechanics.');
}
