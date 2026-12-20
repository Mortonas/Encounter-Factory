// Test oracle only. Never imported by production: the GM supplies observations,
// availability, roll results and resource facts; this does not simulate combat.
import type { CombatPlanV2, FlowCommand, Guard } from '../contracts.js';
import { combineGuards } from '../flowValidation.js';

type Status = 'not_started' | 'pending' | 'cancelled' | 'resolved' | 'unavailable';
export interface RecordState { status: Status; due?: number }
export interface Memory { events: Record<string, RecordState>; effects: string[] }
export interface Frame {
  round: number; window: FlowCommand['window']; occurrence: number;
  facts: Record<string, boolean>; unavailable: string[];
  remaining: Record<string, number>; committed: FlowCommand[];
  // Explicit fictional observations of authored initiation, not card selection.
  // If preparation failed, omit the event and supply the spent resource fact.
  initiate: string[]; results: Record<string, 'success' | 'failure'>;
}
export const emptyMemory = (): Memory => ({ events: {}, effects: [] });
export const resourceKey = (c: Pick<FlowCommand, 'actor' | 'resource'>) => `${c.actor}:${c.resource}`;

export function advance(plan: CombatPlanV2, previous: Memory, frame: Frame) {
  const memory = structuredClone(previous); const remaining = { ...frame.remaining };
  const committed = [...frame.committed]; const selected: string[] = [];
  const status = (id: string): Status => memory.events[id]?.status ?? 'not_started';
  const matches = (g: Guard) => g.facts.every(f => {
    if (!(f.fact in frame.facts)) throw new Error(`Missing fictional observation ${f.fact}`);
    return frame.facts[f.fact] === f.equals;
  }) && g.events.every(e => status(e.event) === e.status);
  const terminalNow = () => plan.terminals.find(t => matches(t.when))?.outcome;
  const finish = (terminal: string | undefined = terminalNow()) => ({ memory, selected, committed, remaining, terminal });
  if (terminalNow()) return finish();
  const blocked = new Set<string>();
  const applyCancellations = () => {
    let changed: boolean;
    do {
      changed = false; blocked.clear();
      for (const e of plan.events) {
        const applicable = e.cancellations.filter(c => matches(c.when));
        if (applicable.some(c => c.scope === 'prevent_initiation')) blocked.add(e.id);
        if (status(e.id) === 'not_started' && applicable.some(c => c.scope === 'disable_before_initiation')) { memory.events[e.id] = { status: 'unavailable' }; changed = true; }
        if (status(e.id) === 'pending' && applicable.some(c => c.scope === 'cancel_pending')) { memory.events[e.id] = { status: 'cancelled' }; changed = true; }
      }
    } while (changed); // Monotonic final states; bounded by event count.
  };
  applyCancellations();
  if (terminalNow()) return finish();
  const sameWindow = (w: FlowCommand['window']) => w.actor === frame.window.actor && w.at === frame.window.at && w.trigger === frame.window.trigger;
  const available = (c: FlowCommand) => sameWindow(c.window) && !frame.unavailable.includes(c.actor) && matches(c.when);
  const conflict = (c: FlowCommand) => committed.some(v => resourceKey(v) === resourceKey(c) && sameWindow(v.window));
  const canCommit = (c: FlowCommand) => available(c) && !conflict(c) && (remaining[resourceKey(c)] ?? 0) >= c.amount;
  const commit = (c: FlowCommand) => {
    remaining[resourceKey(c)] -= c.amount; committed.push(c); selected.push(c.id);
  };
  const round = plan.rounds.find(r => r.round === frame.round);
  const nodes = round ? [round.primary, ...round.overrides.map(o => o.node)].filter(n => matches(n.when)) : [];
  const candidates: { command: FlowCommand; apply?: () => void }[] = nodes.flatMap(n => n.commands.map(c => ({ command: { ...c, when: combineGuards(n.when, c.when) } })));
  if (!round) candidates.push(...plan.continuing_commands.map(c => ({ command: c })));
  const start = (e: CombatPlanV2['events'][number]) => {
    if (Object.values(memory.events).filter(v => v.status === 'pending').length >= 2) throw new Error('Pending budget exceeded');
    memory.events[e.id] = { status: 'pending', due: e.due.after === 'next_round' ? frame.round + 1 : frame.occurrence + (e.due.after === 'same_window' ? 0 : 1) };
  };
  const isDue = (e: CombatPlanV2['events'][number]) => {
    const record = memory.events[e.id];
    return record?.status === 'pending' && sameWindow(e.due.window) && (e.due.after === 'next_round' ? frame.round : frame.occurrence) >= record.due!;
  };
  const dueQueued = new Set<string>();
  const addDue = (e: CombatPlanV2['events'][number]) => {
    if (!isDue(e) || dueQueued.has(e.id)) return;
    dueQueued.add(e.id);
    candidates.push({ command: { ...e.execution, when: combineGuards(e.execution.when, { facts: [], events: [{ event: e.id, status: 'pending' }] }) }, apply: () => {
      const result = frame.results[e.id];
      if (!result) throw new Error('A fictional resolution result must be explicit');
      const source = plan.bindings.find(b => JSON.stringify(b.source) === JSON.stringify(e.execution.source));
      if (!source) throw new Error('Missing test fixture binding');
      memory.effects.push(source.mechanics.resolution[result]);
      memory.events[e.id] = { status: 'resolved' };
    } });
  };
  for (const e of plan.events) {
    const invitation = nodes.find(n => n.initiates.includes(e.id));
    if (status(e.id) === 'not_started' && frame.initiate.includes(e.id) && invitation && matches(invitation.when) && matches(e.when) && !blocked.has(e.id) && sameWindow(e.initiation.window) && !frame.unavailable.includes(e.initiation.window.actor)) {
      if (e.initiation.command) candidates.push({ command: { ...e.initiation.command, when: combineGuards(invitation.when, e.when, e.initiation.command.when, { facts: [], events: [{ event: e.id, status: 'not_started' }] }) }, apply: () => start(e) });
      else { start(e); if (terminalNow()) return finish(); applyCancellations(); if (terminalNow()) return finish(); }
    }
    addDue(e);
  }
  while (candidates.length) {
    const candidate = candidates.sort((a, b) => a.command.priority - b.command.priority).shift()!;
    if (!canCommit(candidate.command)) continue;
    commit(candidate.command); candidate.apply?.();
    if (terminalNow()) return finish();
    applyCancellations();
    if (terminalNow()) return finish();
    plan.events.forEach(addDue);
  }
  // A due attempt that could not legally resolve is cancelled, never delayed.
  for (const e of plan.events) {
    if (isDue(e)) memory.events[e.id] = { status: 'cancelled' };
  }
  applyCancellations();
  if (terminalNow()) return finish();
  const fallbacks = nodes.flatMap(n => n.fallback_commands.map(c => ({ ...c, when: combineGuards(n.when, c.when) }))).sort((a, b) => a.priority - b.priority);
  for (const c of fallbacks) if (canCommit(c)) commit(c);
  return finish();
}
