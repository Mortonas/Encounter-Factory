import { z } from 'zod';
import type { Type, Schema } from '@google/genai';
import { CombatPlanV2Schema, GeneratedCombatPlanSchema } from './contracts.js';
export * from './contracts.js';

const text = z.string().trim().min(1);
const id = text.regex(/^[a-z][a-z0-9_-]*$/);
const timing = z.enum(['on_turn', 'next_turn', 'start_round', 'start_next_round', 'end_round']);
const command = z.object({
  actor: text,
  ability: text.describe('Exact existing action/trait name, or Move, Dodge, Dash, Disengage, Help, Interact.'),
  resource: z.enum(['action', 'bonus_action', 'reaction', 'legendary_action', 'movement', 'environment']),
}).strict();

export const CombatNodeSchema = z.object({
  id,
  applies_when: text.describe('Observable battlefield conditions; never hidden graph flags.'),
  goal: text,
  directive: text,
  commands: z.array(command).min(1),
  tell: text,
  tell_at: timing,
  execute_at: z.enum([...timing.options, 'reaction_trigger', 'legendary_window']),
  execution_trigger: text.optional().describe('Required for a reaction or legendary window: the explicit existing ability trigger/window.'),
  timing_actor: text.describe('Actor whose turn anchors timing; Environment for round timing.'),
  major_consequence: z.boolean(),
  response_window: z.enum(['full_turn_cycle', 'ordinary_action']),
  intercept: text,
  cancellation: text,
  event_id: id.describe('Stable event identity; cancelled events never restart through fallback.'),
  cancels: z.array(id),
  terrain: z.array(text).describe('Exact map-axis names after reconciliation.'),
  objectives: z.array(id),
  special_directives: z.array(text).max(2),
  transitions: z.array(z.object({ condition: text, target: id }).strict()).min(1),
  fallback: text,
  details: text.describe('Expanded mechanical rules and exceptional timing, excluded from compact cards.'),
}).strict();

export const LegacyCombatPlanSchema = z.object({
  version: z.literal(1),
  opening: text,
  enemy_objective: text,
  starting_positions: text,
  objectives: z.array(z.object({ id, name: text, mechanics: text }).strict()),
  objective_counter: z.object({ name: text, maximum: z.number().int().positive(), rule: text }).strict().nullable(),
  rounds: z.array(z.object({
    round: z.number().int().min(1).max(10),
    primary: CombatNodeSchema,
    overrides: z.array(z.object({
      priority: z.number().int().min(1).max(2),
      node: CombatNodeSchema,
    }).strict()).max(2),
  }).strict()).min(1).max(10),
  terminals: z.array(z.object({ id, condition: text, outcome: text }).strict()).min(1),
  continuing_combat: text,
}).strict();

export const CombatPlanSchema = z.discriminatedUnion('version', [LegacyCombatPlanSchema, CombatPlanV2Schema]);
export type LegacyCombatPlan = z.infer<typeof LegacyCombatPlanSchema>;
export type LegacyCombatNode = z.infer<typeof CombatNodeSchema>;
export type CombatPlan = z.infer<typeof CombatPlanSchema>;
export type CombatNode = LegacyCombatNode | import('./contracts.js').FlowNode;

export const PipelineCheckpointSchema = z.object({
  version: z.literal(2), next_step: text,
  audit_attempts: z.number().int().min(0).max(2), auditor_feedback: z.string(),
  inputs: z.record(z.string(), z.string()),
  generation_attempts: z.record(z.string(), z.number().int().min(0).max(3)),
}).strict();

export const CombatStateEnvelopeSchema = z.object({
  combat_flow_draft: CombatPlanSchema.optional(), combat_plan: CombatPlanSchema.optional(),
  combat_flow_warnings: z.array(z.string()).optional(), pipeline_checkpoint: PipelineCheckpointSchema.optional(),
}).passthrough();

// Produce the provider schema from the same definition, rather than maintaining
// another independently edited copy. No network or model invocation occurs here.
export function toProvider(value: Record<string, any>): Schema {
  if (value.anyOf) {
    const concrete = value.anyOf.filter((v: any) => v.type !== 'null');
    if (concrete.length === 1) return { ...toProvider(concrete[0]), nullable: value.anyOf.length !== concrete.length };
    return { anyOf: concrete.map(toProvider), ...(value.anyOf.length !== concrete.length ? { nullable: true } : {}) };
  }
  if (Array.isArray(value.type)) return toProvider({ ...value, type: undefined, anyOf: value.type.map((type: string) => ({ ...value, type })) });
  const result: any = { type: String(value.type || 'string').toUpperCase() as Type };
  if (value.description) result.description = value.description;
  if (typeof value.const === 'string') result.enum = [value.const];
  if (typeof value.const === 'number') { result.minimum = value.const; result.maximum = value.const; }
  if (value.enum) result.enum = value.enum;
  if (value.properties) result.properties = Object.fromEntries(Object.entries(value.properties).map(([k, v]) => [k, toProvider(v)]));
  if (value.required) result.required = value.required;
  if (value.items) result.items = toProvider(value.items);
  return result;
}

export const CombatPlanResponseSchema = toProvider(z.toJSONSchema(GeneratedCombatPlanSchema));
export const CombatFlowOutputSchema = z.object({
  chain_of_thought_scratchpad: z.string().max(200).describe('Brief status only; do not include private reasoning.'),
  plan: GeneratedCombatPlanSchema,
}).strict();
export const CombatFlowResponseSchema = toProvider(z.toJSONSchema(CombatFlowOutputSchema));

export const COMBAT_PRECEDENCE = [
  'Terminal outcomes end remaining instructions immediately.',
  'Cancellation removes the affected event; fallback never revives it.',
  'Execute valid directives at their stated timing; lower override priority numbers win.',
  'If invalidated mid-round, use fallback only with available actors and remaining action resources until the round ends.',
  'Reassess next-round entry conditions; beyond the planned rounds use continuing-combat tactics and check terminal outcomes.',
] as const;

export const COMBAT_PRECEDENCE_V2 = [
  'Declared terminal outcomes end remaining instructions immediately; achieving an objective is terminal only when explicitly declared.',
  'Apply all applicable initiation blockers, pending cancellations and explicit pre-initiation disables independently of behavior priority. Never undo resolved effects.',
  'Collect commands from the primary and every matching override; override numbers order display only. Choose compatible commands by actor, resource and window. Lower command priority numbers win conflicts; ambiguous ties block publication. Independent commands coexist.',
  'Recheck prerequisites, availability and resources when due. Fallback obeys the same checks and cannot displace committed commands or reuse spent resources; otherwise give no additional instruction.',
  'Reassess next-round behavior without resetting event history. Beyond planned rounds, keep pending due windows and use continuing-combat commands without restoring resources.',
] as const;
export const executionRules = (plan: CombatPlan) => plan.version === 2 ? COMBAT_PRECEDENCE_V2 : COMBAT_PRECEDENCE;

export function combatNodes(plan: CombatPlan): CombatNode[] {
  const nodes: CombatNode[] = [];
  for (const r of plan.rounds) nodes.push(r.primary, ...[...r.overrides].sort((a, b) => a.priority - b.priority).map(o => o.node));
  return nodes;
}
