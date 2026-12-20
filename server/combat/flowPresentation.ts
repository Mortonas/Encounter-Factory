import type { CombatPlanV2, FlowNode, FlowCommand, Guard, CombatEvent } from './contracts.js';
import { combineGuards, commandsCompete, guardsOverlap, referenceKey } from './flowValidation.js';
import { actorEconomyText } from '../utils/actorEconomy.js';

export interface StatBlockActor {
  name: string;
  actions?: string[];
  action_economy?: Parameters<typeof actorEconomyText>[0]['action_economy'];
}

export const SHARED_CARD_RULES = [
  'Interruption scopes: Prevent initiation (temporary) blocks starting only while its condition holds; Cancel pending permanently stops a pending attempt; Permanently disable unstarted marks an unstarted attempt unavailable without cancelling pending or resolved states. Never erase resolved effects; a reversal requires its own prepared rule.',
  'Slot reuse and history: Reused slots track each authored event identity separately in the manual record; never infer live status, repeat an already-started preparation, or revive cancelled, resolved, or unavailable attempts. Fallback uses remaining resources only while committed commands stand.',
] as const;

const INTERRUPTION_SCOPE_LABELS = {
  prevent_initiation: 'Prevent initiation (temporary)',
  cancel_pending: 'Cancel pending',
  disable_before_initiation: 'Permanently disable unstarted',
} as const;

const EMPTY_GUARD: Guard = { facts: [], events: [] };

const hasGuard = (guard: Guard) => guard.facts.length > 0 || guard.events.length > 0;
const roundNodes = (round: CombatPlanV2['rounds'][number]) => [round.primary, ...round.overrides.map(o => o.node)];

export function guardText(g: Guard, plan: CombatPlanV2): string {
  return [...new Set([...g.facts.map(f => {
    const description = plan.observations.find(o => o.id === f.fact)?.description ?? f.fact;
    if (f.equals) return description;
    // Only invert this exact availability phrase. Arbitrary authored observations
    // remain explicit negations; do not guess their natural-language opposite.
    const unavailable = /^([\w '-]+) cannot act$/.exec(description);
    return unavailable ? `${unavailable[1]} can act` : `Not (${description})`;
  }),
    ...g.events.map(e => `${plan.events.find(v => v.id === e.event)?.name ?? e.event}: ${e.status.replace(/_/g, ' ')}`)])].join('; ') || 'No additional condition';
}

function windowText(w: FlowCommand['window']): string {
  const base = w.at === 'on_turn' ? `${w.actor}'s turn` : `${w.at.replace(/_/g, ' ')} (${w.actor})`;
  return `${base}${w.trigger ? `: ${w.trigger}` : ''}`;
}

function commandRule(command: FlowCommand, plan: CombatPlanV2) {
  const key = command.source && referenceKey(command.source);
  return key ? plan.bindings.find(binding => referenceKey(binding.source) === key)?.mechanics : undefined;
}

function commandMechanics(command: FlowCommand, plan: CombatPlanV2, lines = false): string {
  const rule = commandRule(command, plan);
  if (!rule) return '';
  const separator = lines ? '\n' : ' ';
  return `Target: ${rule.target}. Requires: ${rule.prerequisites.join('; ')}.${separator}${resolutionText(rule.resolution, lines)}`;
}

function cardCommand(c: FlowCommand, plan: CombatPlanV2, condition = true): string {
  const when = condition && hasGuard(c.when) ? ` If ${guardText(c.when, plan)}.` : '';
  return `${c.actor}: ${c.ability} (${c.amount} ${c.resource.replace(/_/g, ' ')}, ${windowText(c.window)}, priority ${c.priority}).${when}`;
}

function dueText(e: CombatEvent): string {
  if (e.due.after === 'next_actor_turn' && e.due.window.at === 'on_turn' && !e.due.window.trigger) {
    return `next ${e.due.window.actor} turn`;
  }
  const timing = e.due.after === 'next_actor_turn' ? `next ${e.due.window.actor} turn`
    : e.due.after === 'next_round' ? 'next round' : 'same window';
  return `${timing}; ${e.due.window.at.replace(/_/g, ' ')} (${e.due.window.actor})${e.due.window.trigger ? `: ${e.due.window.trigger}` : ''}`;
}

function tracksUnavailableDownstream(eventId: string, plan: CombatPlanV2, round: number): boolean {
  const needsUnavailable = (g: Guard) => g.events.some(e => e.event === eventId && e.status === 'unavailable');
  if (plan.terminals.some(t => needsUnavailable(t.when))) return true;
  if (plan.continuing_commands.some(c => needsUnavailable(c.when))) return true;
  for (const r of plan.rounds) {
    if (r.round < round) continue;
    for (const node of roundNodes(r)) {
      if (needsUnavailable(node.when) || [...node.commands, ...node.fallback_commands].some(c => needsUnavailable(c.when))) return true;
    }
  }
  return plan.events.some(e =>
    e.id !== eventId && (
      needsUnavailable(e.when) ||
      (e.initiation.command && needsUnavailable(e.initiation.command.when)) ||
      needsUnavailable(e.execution.when) ||
      e.cancellations.some(c => needsUnavailable(c.when))
    )
  );
}

function interruptionLines(e: CombatEvent, plan: CombatPlanV2, startsHere: boolean, currentRound: number): string[] {
  const includeDisable = startsHere || tracksUnavailableDownstream(e.id, plan, currentRound);
  const active = startsHere
    ? e.cancellations
    : e.cancellations.filter(c => c.scope === 'cancel_pending' || (includeDisable && c.scope === 'disable_before_initiation'));
  const lines = active.map(c => interruptionText(c, plan));
  lines.push(lines.length ? 'See Shared rules.' : 'See Shared rules for invalid due actions.');
  return lines;
}

function interruptionText(rule: CombatEvent['cancellations'][number], plan: CombatPlanV2): string {
  return `${INTERRUPTION_SCOPE_LABELS[rule.scope]}: ${guardText(rule.when, plan)} — ${rule.reason}`;
}

function compactEvent(e: CombatEvent, plan: CombatPlanV2, invitation: Invitation, round: number, reused: boolean): string {
  const startsHere = invitation.round === round;
  const header = reused ? ` — Reused slot ${e.slot} (check manual record)` : '';
  const prepare = e.initiation.command ? commandMechanics(e.initiation.command, plan, true) : '';
  const dependencies = [...e.when.events, ...(e.initiation.command?.when.events ?? [])];
  const needs = dependencies.length ? ` Requires ${guardText({ facts: [], events: dependencies }, plan)}.` : '';
  const prepareWhere = invitation.override
    ? ` in Round ${round} when ${appliesWhen(invitation.node, plan)} See matching override for cost and conditions.`
    : '.';
  const preparation = startsHere
    ? `Start once if not started${prepareWhere} ${e.initiation.instruction}${needs}${prepare ? `\n${prepare}` : ''}`
    : `Carried from Round ${invitation.round} if pending — do not prepare again.`;
  const warning = startsHere
    ? `Tell at initiation — ${e.tell} (${e.major_consequence ? 'Full response cycle.' : 'Stated response opportunity.'})`
    : `Original tell (do not repeat) — ${e.tell}`;
  const mechanics = commandMechanics(e.execution, plan, true);
  return [
    `${e.name} [${e.id}]${header}.`,
    `Preparation: ${preparation}`,
    `Warning: ${warning} Intercept: ${e.intercept}`,
    `Due action: If pending, due ${dueText(e)}${startsHere ? '' : ' from recorded initiation'}. ${cardCommand(e.execution, plan)}`,
    mechanics,
    `Interruption:\n${interruptionLines(e, plan, startsHere, round).join('\n')}`,
  ].filter(Boolean).join('\n');
}

function commandText(c: FlowCommand, plan: CombatPlanV2): string {
  const mechanics = commandMechanics(c, plan);
  return `${c.actor}: ${c.ability}; ${c.amount} ${c.resource.replace(/_/g, ' ')}; ${c.window.at.replace(/_/g, ' ')}${c.window.trigger ? `: ${c.window.trigger}` : ''}; priority ${c.priority}.${hasGuard(c.when) ? ` When: ${guardText(c.when, plan)}.` : ''}${mechanics ? ` ${mechanics}` : ''}`;
}

function resolutionText(r: CombatPlanV2['bindings'][number]['mechanics']['resolution'], lines = false): string {
  const separator = lines ? '\n' : ' ';
  const kindPart = r.kind === 'automatic' && !r.roll ? 'automatic' : `${r.kind}${r.roll ? `: ${r.roll}` : ''}`;
  const completionPart = r.completion === 'at_zero_hp'
    ? ' Completion: only at zero object HP; damage alone does not destroy.'
    : r.kind === 'automatic' ? '' : ' Completion: on success.';
  return `${kindPart}${r.attack_bonus !== null ? `; attack bonus ${r.attack_bonus}` : ''}${r.dc !== null ? `; DC ${r.dc}` : ''}${r.ac !== null ? `; AC ${r.ac}` : r.kind === 'attack' ? "; against target's current AC" : ''}${r.hp !== null ? `; object HP ${r.hp}` : ''}${r.damage ? `; damage ${r.damage}` : ''}.${completionPart}${separator}Success: ${r.success}${separator}Failure: ${r.failure}`;
}

function eventSections(e: CombatEvent, plan: CombatPlanV2) {
  return {
    'Event / manual record': `${e.name} [${e.id}], slot ${e.slot}: ☐ not started ☐ pending ☐ cancelled ☐ resolved ☐ unavailable. Note initiation and due turn; keep this record across cards.`,
    'Preparation': `${e.initiation.instruction} Only when: ${guardText(e.when, plan)}. Window: ${e.initiation.window.at.replace(/_/g, ' ')} (${e.initiation.window.actor})${e.initiation.window.trigger ? `: ${e.initiation.window.trigger}` : ''}. ${e.initiation.command ? `Initiation cost: ${commandText(e.initiation.command, plan)}` : `No initiation cost: ${e.initiation.no_cost_reason}`} Start once; card selection never starts an event.`,
    'Warning': `Tell at initiation: ${e.tell} ${e.major_consequence ? 'Give a full response cycle.' : 'Use the stated response opportunity.'} Intercept: ${e.intercept}`,
    'Due action': `Due: ${e.due.after.replace(/_/g, ' ')}; ${e.due.window.at.replace(/_/g, ' ')} (${e.due.window.actor})${e.due.window.trigger ? `: ${e.due.window.trigger}` : ''}. ${commandText(e.execution, plan)} A failed roll resolves this attempt with its failure result; never repeat it automatically.`,
    'Interruption': `${e.cancellations.map(c => `${INTERRUPTION_SCOPE_LABELS[c.scope]} when ${guardText(c.when, plan)}: ${c.reason}`).join(' ') || 'No custom cancellation.'} Invalid at due window cancels pending attempt (see Shared rules). Never erase resolved effects; a reversal requires its own prepared rule.`,
  };
}

export function eventFields(e: CombatEvent, plan: CombatPlanV2): [string, string][] {
  return Object.entries(eventSections(e, plan));
}

type Invitation = { round: number; node: FlowNode; override: boolean };

function invitationFor(eventId: string, plan: CombatPlanV2): Invitation | undefined {
  for (const r of plan.rounds) {
    const node = roundNodes(r).find(n => n.initiates.includes(eventId));
    if (node) return { round: r.round, node, override: node !== r.primary };
  }
  return undefined;
}

function mayBePending(event: CombatEvent, context: Guard): boolean {
  const pending = combineGuards(context, { facts: [], events: [{ event: event.id, status: 'pending' }] });
  return guardsOverlap(pending, pending) && !event.cancellations.some(c =>
    c.scope === 'cancel_pending' &&
    c.when.facts.every(f => pending.facts.some(p => p.fact === f.fact && p.equals === f.equals)) &&
    c.when.events.every(e => pending.events.some(p => p.event === e.event && p.status === e.status))
  );
}

/** Show potential event histories from every matching card. The GM checks the manual record. */
export function inlineSlotFields(plan: CombatPlanV2, round: number, contexts: Guard[] = [EMPTY_GUARD]): [string, string][] {
  const bySlot = new Map<number, string[]>();
  for (const event of plan.events) {
    const invitation = invitationFor(event.id, plan);
    if (!invitation || invitation.round > round) continue;
    const entries = bySlot.get(event.slot) ?? [];
    if (invitation.round === round ||
      (event.due.after !== 'same_window' && contexts.some(context => mayBePending(event, context)))) {
      entries.push(compactEvent(event, plan, invitation, round, entries.length > 0));
    } else if (tracksUnavailableDownstream(event.id, plan, round) && contexts.some(context =>
      context.events.some(entry => entry.event === event.id && entry.status === 'unavailable') ||
      guardsOverlap(context, { facts: [], events: [{ event: event.id, status: 'not_started' }] })
    )) {
      // A pre-selection disable can satisfy a card's explicit unavailable requirement.
      const disableRules = event.cancellations.filter(c => c.scope === 'disable_before_initiation');
      if (disableRules.length) {
        entries.push([`${event.name} [${event.id}].`, 'Interruption:', ...disableRules.map(c => interruptionText(c, plan))].join('\n'));
      }
    }
    if (!entries.length) continue;
    bySlot.set(event.slot, entries);
  }
  return [...bySlot].sort(([a], [b]) => a - b).map(([slot, entries]) =>
    [`Slot ${slot} conditional event mechanics`, entries.join('\n\n')]);
}

type ActionOption = { actor: string; text: string; command?: FlowCommand };

function commandOption(command: FlowCommand, plan: CombatPlanV2): ActionOption {
  const rule = commandRule(command, plan);
  return { actor: command.actor, command, text: cardCommand(command, plan) + (rule ? ` Rule: ${rule.name}.` : '') };
}

function nodeOptions(node: FlowNode, plan: CombatPlanV2): ActionOption[] {
  const preparations = plan.events.filter(e => node.initiates.includes(e.id)).map(e => {
    const { command, window, no_cost_reason } = e.initiation;
    const when = command ? combineGuards(e.when, command.when) : e.when;
    const condition = hasGuard(when) ? `; ${guardText(when, plan)}` : '';
    const cost = command ? cardCommand(command, plan, false) : `No initiation cost (${no_cost_reason}; ${windowText(window)}).`;
    return {
      actor: window.actor,
      ...(command ? { command } : {}),
      text: `Prepare ${e.name} (if not started${condition}): ${cost}`,
    };
  });
  return [...preparations, ...node.commands.map(command => commandOption(command, plan))];
}

function dueOption(event: CombatEvent, plan: CombatPlanV2, window = dueText(event)): ActionOption {
  return {
    actor: event.execution.actor,
    command: event.execution,
    text: `Due if ${event.name} pending (${window}): ${cardCommand(event.execution, plan)}`,
  };
}

function dueEvents(plan: CombatPlanV2, round: number, context: Guard): CombatEvent[] {
  return plan.events.filter(event => {
    const invitation = invitationFor(event.id, plan);
    if (!invitation || invitation.round > round) return false;
    if (invitation.round < round) {
      return event.due.after !== 'same_window' && mayBePending(event, context) && guardsOverlap(context, event.execution.when);
    }
    if (event.due.after !== 'same_window') return false;
    // An invitation can move from not started to pending in the same window.
    const before = combineGuards(context, invitation.node.when, event.when, event.initiation.command?.when ?? EMPTY_GUARD);
    if (!guardsOverlap(before, { facts: [], events: [{ event: event.id, status: 'not_started' }] }) || !guardsOverlap(before, before)) return false;
    const after = { facts: before.facts, events: before.events.filter(e => e.event !== event.id) };
    return mayBePending(event, after) && guardsOverlap(after, event.execution.when);
  });
}

function actionLines(options: ActionOption[]): string[] {
  const lines = [...new Set([...options].sort((a, b) => (a.command?.priority ?? 0) - (b.command?.priority ?? 0)).map(option => option.text))];
  const commands = options.flatMap(option => option.command ? [option.command] : []);
  if (commands.some((a, i) => commands.slice(i + 1).some(b => commandsCompete(a, b)))) {
    lines.push('Lowest priority number wins legal conflicts.');
  }
  return lines;
}

export function continuingImmediateLead(plan: CombatPlanV2): string {
  const options = [
    ...dueEvents(plan, plan.rounds.length + 1, EMPTY_GUARD).map(e => dueOption(e, plan, `${dueText(e)} from recorded initiation`)),
    ...plan.continuing_commands.map(c => commandOption(c, plan)),
  ];
  return [...actionLines(options), `Intent: ${plan.continuing_combat}`].join('\n');
}

function appliesWhen(node: FlowNode, plan: CombatPlanV2): string {
  const base = node.applies_when.replace(/\.$/, '').trim();
  const condition = guardText(node.when, plan);
  return !hasGuard(node.when) || condition.toLowerCase() === base.toLowerCase() ? `${base}.` : `${base} (${condition}).`;
}

function immediateLead(node: FlowNode, options: ActionOption[]): string {
  const intent = node.goal.trim().toLowerCase() === node.directive.trim().toLowerCase()
    ? node.directive : `${node.directive} (Goal: ${node.goal})`;
  const lines = actionLines(options);
  if (!node.commands.length && !node.initiates.length) lines.push('No new actor action authored on this card.');
  return [...lines, `Intent: ${intent}`].join('\n');
}

function cardOptions(node: FlowNode, plan: CombatPlanV2, round: number, due: CombatEvent[]) {
  return [
    ...due.map(e => dueOption(e, plan, `${dueText(e)}${invitationFor(e.id, plan)?.round !== round ? ' from recorded initiation' : ''}`)),
    ...nodeOptions(node, plan),
  ];
}

export function flowNodeFields(n: FlowNode, plan: CombatPlanV2): [string, string][] {
  const round = plan.rounds.find(r => roundNodes(r).some(node => node.id === n.id));
  const due = round ? dueEvents(plan, round.round, n.when) : [];
  const inline = round?.primary.id === n.id
    ? inlineSlotFields(plan, round.round, roundNodes(round).map(node => node.when)) : [];
  const refs: [string, string][] = round && round.primary.id !== n.id
    ? plan.events.filter(e => n.initiates.includes(e.id) || due.includes(e)).map(e => [
        `Slot ${e.slot} event reference`,
        `${e.name} [${e.id}]: see Round ${round.round} Slot ${e.slot} conditional event mechanics.`,
      ])
    : [];
  return [
    ['Immediate intent & cost', immediateLead(n, cardOptions(n, plan, round?.round ?? 0, due))],
    ['Applies when', appliesWhen(n, plan)],
    ...inline,
    ...refs,
    ['Transition / exit', n.transitions.map(t => `${t.condition} → ${flowDestination(t.target, plan)}`).join('; ')],
    ['Fallback', `${n.fallback_commands.map(c => commandOption(c, plan).text).join('\n') || 'No additional instruction.'} See Shared rules.`],
  ];
}

function flowDestination(id: string, plan: CombatPlanV2): string {
  const terminal = plan.terminals.find(t => t.id === id);
  if (terminal) return `End: ${terminal.condition} (see exits)`;
  for (const r of plan.rounds) {
    const node = [r.primary, ...r.overrides.map(o => o.node)].find(n => n.id === id);
    if (node) return `Round ${r.round}${node === r.primary ? '' : ` when ${node.applies_when}`}`;
  }
  return 'Beyond planned rounds';
}

export function preparedFields(plan: CombatPlanV2): [string, string][] {
  return plan.bindings.map(b => [`Prepared rule: ${b.mechanics.name}`, `${b.source.owner}/${b.source.rule}. Target: ${b.mechanics.target}. Requires: ${b.mechanics.prerequisites.join('; ')}. Cost: ${b.mechanics.amount} ${b.mechanics.resource.replace(/_/g, ' ')}. ${resolutionText(b.mechanics.resolution)}`]);
}

export function flowOverrideSummary(node: FlowNode, plan: CombatPlanV2): string {
  const round = plan.rounds.find(r => r.overrides.some(o => o.node.id === node.id));
  const due = round ? dueEvents(plan, round.round, node.when) : [];
  return immediateLead(node, cardOptions(node, plan, round?.round ?? 0, due)).replace(/\n/g, ' ');
}

export function actorStatBlockIntent(actor: StatBlockActor, plan: CombatPlanV2, includeAllowances = true): string {
  const due = plan.events.filter(e => e.execution.actor === actor.name).map(e => dueOption(e, plan));
  let opening: ActionOption[] = [];
  for (const round of plan.rounds) {
    opening = roundNodes(round).flatMap(node => {
      const options = nodeOptions(node, plan).filter(option => option.actor === actor.name);
      const overlay = node !== round.primary;
      const condition = overlay ? appliesWhen(node, plan).replace(/\.$/, '') : hasGuard(node.when) ? guardText(node.when, plan) : '';
      const context = `Round ${round.round} — ${condition ? `If ${condition}: ` : ''}`;
      const choices = options.length ? options : node.fallback_commands.filter(c => c.actor === actor.name).map(c => ({
        actor: c.actor,
        text: `Fallback (remaining resources only): ${commandOption(c, plan).text}`,
      }));
      return choices.map(option => ({ ...option, text: context + option.text }));
    });
    if (opening.length) break;
  }
  if (!opening.length) {
    opening = plan.continuing_commands.filter(c => c.actor === actor.name).map(c => {
      const option = commandOption(c, plan);
      return { ...option, text: `Continuing combat: ${option.text}` };
    });
  }

  const allowances = includeAllowances && actor.action_economy?.length
    ? ` Allowances: ${actorEconomyText({ actions: actor.actions ?? [], action_economy: actor.action_economy })}`
    : '';
  const options = actionLines([...due, ...opening]).join('\n') || 'No authored round command in Combat Round Cards.';
  return `${options}${allowances}\nSee Combat Round Cards & Shared rules.`;
}
