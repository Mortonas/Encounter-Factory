import { z } from 'zod';

export const text = z.string().trim().min(1);
export const identifier = text.regex(/^[a-z][a-z0-9_-]*$/);
export const ResourceSchema = z.enum(['action', 'bonus_action', 'reaction', 'legendary_action', 'movement', 'environment']);
export const EventStatusSchema = z.enum(['not_started', 'pending', 'cancelled', 'resolved', 'unavailable']);
export const GuardSchema = z.object({
  facts: z.array(z.object({ fact: identifier, equals: z.boolean() }).strict()),
  events: z.array(z.object({ event: identifier, status: EventStatusSchema }).strict()),
}).strict().describe('Conjunction of explicitly named observations and event statuses; no natural-language evaluator.');
export const WindowSchema = z.object({
  actor: text,
  at: z.enum(['on_turn', 'start_round', 'end_round', 'reaction_trigger', 'legendary_window']),
  trigger: text.nullable().describe('Existing ability trigger for reaction/legendary windows; otherwise null.'),
}).strict();
export const RuleReferenceSchema = z.object({ kind: z.enum(['actor', 'terrain']), owner: text, rule: identifier }).strict();

// These contracts are authored upstream by Mechanist/Cartographer, then bound in
// code. Flow generation references them; it must not independently echo mechanics.
export const PreparedRuleSchema = z.object({
  id: identifier, name: text, ability: text, target: text,
  prerequisites: z.array(text).min(1),
  resource: ResourceSchema, amount: z.number().int().positive(),
  resolution: z.object({
    kind: z.enum(['attack', 'check', 'save', 'automatic']),
    roll: text.nullable(), attack_bonus: z.number().int().nullable(),
    dc: z.number().int().positive().nullable(),
    ac: z.number().int().positive().nullable().describe('Fixed target AC, required for fixed-HP objects; null for an attack against the creature target\'s current AC.'),
    hp: z.number().int().positive().nullable().describe('Fixed terrain-object HP; null for creature targets.'), damage: text.nullable(),
    completion: z.enum(['on_success', 'at_zero_hp']),
    success: text, failure: text,
  }).strict(),
}).strict();

export const FlowCommandSchema = z.object({
  id: identifier, actor: text, ability: text, resource: ResourceSchema,
  amount: z.number().int().positive(), priority: z.number().int().nonnegative(),
  window: WindowSchema, when: GuardSchema,
  source: RuleReferenceSchema.nullable().describe('Required for custom mechanics and every consequential execution. Null only for ordinary basic tactics.'),
}).strict();
export const ConsequentialEventSchema = z.object({
  id: identifier, name: text, slot: z.number().int().min(1).max(2), when: GuardSchema,
  initiation: z.object({
    instruction: text, window: WindowSchema,
    command: FlowCommandSchema.nullable(),
    no_cost_reason: text.nullable().describe('Required only for an expressly cost-free initiation; never implicit.'),
  }).strict(),
  tell: text, major_consequence: z.boolean(),
  due: z.object({ after: z.enum(['next_actor_turn', 'next_round', 'same_window']), window: WindowSchema }).strict(),
  execution: FlowCommandSchema,
  cancellations: z.array(z.object({
    scope: z.enum(['prevent_initiation', 'cancel_pending', 'disable_before_initiation']),
    when: GuardSchema, reason: text,
  }).strict()),
  intercept: text,
  invalidation: z.literal('cancel_pending').describe('At the due window, failed prerequisites/availability/resources cancel this attempt; no silent deferral.'),
  details: text,
}).strict();

export const FlowNodeSchema = z.object({
  id: identifier, applies_when: text, when: GuardSchema, goal: text, directive: text,
  commands: z.array(FlowCommandSchema), fallback_commands: z.array(FlowCommandSchema),
  initiates: z.array(identifier).max(2), terrain: z.array(text), objectives: z.array(identifier),
  transitions: z.array(z.object({ condition: text, target: identifier }).strict()).min(1),
  details: text,
}).strict();
export const CombatPlanV2Schema = z.object({
  version: z.literal(2), opening: text, enemy_objective: text, starting_positions: text,
  objectives: z.array(z.object({ id: identifier, name: text, mechanics: text }).strict()),
  objective_counter: z.object({ name: text, maximum: z.number().int().positive(), rule: text }).strict().nullable(),
  observations: z.array(z.object({ id: identifier, description: text }).strict()),
  events: z.array(ConsequentialEventSchema),
  rounds: z.array(z.object({
    round: z.number().int().min(1).max(10), primary: FlowNodeSchema,
    overrides: z.array(z.object({ priority: z.number().int().min(1).max(2), node: FlowNodeSchema }).strict()).max(2),
  }).strict()).min(1).max(10),
  terminals: z.array(z.object({ id: identifier, condition: text, when: GuardSchema, outcome: text }).strict()).min(1),
  continuing_combat: text, continuing_commands: z.array(FlowCommandSchema).min(1),
  bindings: z.array(z.object({ source: RuleReferenceSchema, mechanics: PreparedRuleSchema }).strict()),
}).strict();
export const GeneratedCombatPlanSchema = CombatPlanV2Schema.omit({ bindings: true });
export type CombatPlanV2 = z.infer<typeof CombatPlanV2Schema>;
export type FlowNode = z.infer<typeof FlowNodeSchema>;
export type FlowCommand = z.infer<typeof FlowCommandSchema>;
export type CombatEvent = z.infer<typeof ConsequentialEventSchema>;
export type Guard = z.infer<typeof GuardSchema>;
export type PreparedRule = z.infer<typeof PreparedRuleSchema>;
export type RuleReference = z.infer<typeof RuleReferenceSchema>;

export const EVENT_RULES = [
  'Start an event only when its authored initiation occurs and its preparation costs are spent; selecting a card does not start it. Start each identity once.',
  'Record event status: not started → pending → cancelled or resolved. An explicit pre-initiation disable makes it unavailable. A failed roll resolves the attempt.',
  'Prevent initiation only blocks starting while its condition holds. Cancel pending only stops a pending attempt. Neither phase shifts nor defenses undo resolved effects, completed objectives, or spent resources; reversal needs its own prepared rule.',
  'Keep pending records across cards and beyond planned rounds. Resolve at the authored due window, never because a round card changed. At most two events may be pending.',
  'Recheck availability, prerequisites and resources at execution. Invalid due attempts cancel; no silent delay, retry, or restored action. A new attempt needs a distinct authored identity and fresh tell.',
] as const;

export function flowCommands(plan: CombatPlanV2): FlowCommand[] {
  return [...plan.rounds.flatMap(r => [r.primary, ...r.overrides.map(o => o.node)]).flatMap(n => [...n.commands, ...n.fallback_commands]),
    ...plan.events.flatMap(e => [...(e.initiation.command ? [e.initiation.command] : []), e.execution]), ...plan.continuing_commands];
}
