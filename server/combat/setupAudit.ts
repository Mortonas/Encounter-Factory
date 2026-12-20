import { z } from 'zod';
import type { FullPipelineState } from '../types.js';
import { TOYBOX_REGISTRY } from '../constants/toybox.js';
import { guardText } from './flowPresentation.js';

const text = z.string().trim().min(1);
const ChecklistSchema = z.object({
  cue: text, responder: text, movement_requirement: text,
  action_resource_cost: text, deadline: text, outcome: text,
}).strict();

export const SetupAuditEntrySchema = z.object({
  name: text,
  kind: z.enum(['suggestion', 'legacy_axis', 'supplied_terrain', 'phase', 'event']),
  mechanical_completeness: z.enum(['fields_present', 'requires_review']),
  counterplay: z.enum(['described', 'not_described', 'requires_review']),
  // There is deliberately no verified/pass value: neither prose nor a grid size proves a route.
  physical_feasibility: z.literal('requires_gm_setup'),
  registry_heuristic: z.object({
    blueprint_id: text, metric: z.enum(['damage_multiplier', 'valuation_weight']), value: z.number(),
  }).strict().nullable(),
  checklist: ChecklistSchema,
  contextual_review: z.object({
    cost: text, repeatability: text, exposure: text, payoff: text, failure: text, assessment: text,
  }).strict(),
}).strict();

export const SetupAuditSchema = z.object({
  version: z.literal(1),
  generated_terrain: z.enum(['requires_review', 'not_applicable']),
  supplied_terrain: z.enum(['requires_review', 'not_applicable']),
  entries: z.array(SetupAuditEntrySchema),
}).strict();

type Entry = z.infer<typeof SetupAuditEntrySchema>;
const supplied = (value: string | undefined, missing: string) => value?.trim() || missing;

function registry(text: string): Entry['registry_heuristic'] {
  const ids = new Set(text.match(/\bT-\d+\b/g));
  if (ids.size !== 1) return null;
  const matches = TOYBOX_REGISTRY.filter(item => ids.has(item.id));
  if (matches.length !== 1) return null;
  const blueprint = matches[0];
  return blueprint.archetype === 'Flux'
    ? { blueprint_id: blueprint.id, metric: 'valuation_weight', value: blueprint.valuation_weight ?? 0.5 }
    : { blueprint_id: blueprint.id, metric: 'damage_multiplier', value: blueprint.base_math.dmg_multiplier };
}

function context(cost: string, repeatability: string, exposure: string, payoff: string, failure: string): Entry['contextual_review'] {
  return { cost, repeatability, exposure, payoff, failure,
    assessment: `Conditional payoff: ${payoff} Cost: ${cost} Use limit: ${repeatability} Exposure/placement: ${exposure} Failure: ${failure} Compare this use with ordinary character actions; target availability, travel and friendly fire require GM review. This is not a balance or feasibility pass.`,
  };
}

function entry(name: string, kind: Entry['kind'], checklist: Entry['checklist'], review: Entry['contextual_review']): Entry {
  return { name, kind, checklist, contextual_review: review, registry_heuristic: null,
    mechanical_completeness: 'requires_review', counterplay: 'requires_review', physical_feasibility: 'requires_gm_setup' };
}

/** Code-owned evidence inventory, not a simulator or interpretation of free-text rules. */
export function buildSetupAudit(state: FullPipelineState): z.infer<typeof SetupAuditSchema> {
  const policy = state.mcd?.terrain_policy;
  const map = state.section_4_zones_structured;
  const suggestions = policy?.generateSuggestions ? map?.suggestions ?? [] : [];
  const axes = policy ? [] : map?.axes ?? [];
  const notes = policy?.existingBattlefieldNotes.trim() ?? '';
  const entries: Entry[] = [];
  if (notes) entries.push(entry('GM-supplied battlefield', 'supplied_terrain', {
    cue: 'GM: identify visible cues on the supplied battlefield.',
    responder: 'GM: identify eligible characters and any specialist dependency.',
    movement_requirement: notes,
    action_resource_cost: 'Use supplied or existing rules; missing costs are not specified by battlefield notes.',
    deadline: 'Use the authored event deadline; verify travel plus action fits before it.',
    outcome: 'Respect supplied constraints; do not invent effects from map prose.',
  }, context('Review supplied mechanics', 'Review supplied limits', notes, 'Review supplied benefits', 'Review supplied failure rules')));

  for (const feature of suggestions) {
    const rules = feature.mechanics;
    const item = entry(feature.name, 'suggestion', {
      cue: rules.tell,
      responder: `GM: identify a character eligible for this trigger: ${rules.trigger}`,
      movement_requirement: `${feature.placement} GM check: ${feature.setup_check}`,
      action_resource_cost: rules.cost, deadline: rules.timing,
      outcome: `${rules.resolution} Damage: ${rules.damage} Success: ${rules.success} Failure: ${rules.failure}`,
    }, context(rules.cost, rules.limit, `${feature.placement} ${feature.setup_check}`, `${feature.purpose} ${rules.success} Damage: ${rules.damage}`, rules.failure));
    item.mechanical_completeness = Object.values(rules).every(value => value.trim()) ? 'fields_present' : 'requires_review';
    item.registry_heuristic = registry(feature.name);
    entries.push(item);
  }
  for (const axis of axes) {
    const cost = axis.manual_lever
      ? `${axis.manual_lever.action_type}, DC ${axis.manual_lever.dc}; verify action/resource cost in the authored rule`
      : 'Action/resource cost not specified';
    const exposure = supplied(axis.choice_mandate, 'Placement and exposure not specified');
    const payoff = supplied(axis.manual_lever?.effect, 'Payoff not specified');
    const failure = supplied(axis.failing_forward_rider, 'Failure outcome not specified');
    const item = entry(axis.name, 'legacy_axis', {
      cue: supplied(axis.telegraph, 'Cue not specified'),
      responder: `GM: identify an eligible character for ${supplied(axis.interaction_trigger, 'the authored interaction')}`,
      movement_requirement: `GM: establish a legal route and sightline to interaction range (${axis.activation_distance ?? 'unspecified'} feet). ${exposure}`,
      action_resource_cost: cost, deadline: supplied(axis.automatic_trigger?.details, 'Deadline not specified'),
      outcome: `${payoff} Failure: ${failure}`,
    }, context(cost, axis.once_per_encounter ? 'Once per encounter' : 'Repeatable; verify trigger and resource limits', exposure, payoff, failure));
    item.registry_heuristic = registry(`${axis.name} ${axis.appearance ?? ''}`);
    item.counterplay = axis.interaction_trigger?.trim() ? 'described' : 'not_described';
    entries.push(item);
  }
  for (const actor of state.section_5_actors_structured?.actors ?? []) {
    for (const [index, phase] of (actor.phases ?? []).entries()) {
      const trigger = supplied(phase.counter_play?.trigger, 'Counterplay not described');
      const effect = supplied(phase.counter_play?.effect, 'Outcome not specified');
      const item = entry(`${actor.name} phase ${index + 1}`, 'phase', {
        cue: `Narrative cue (confirm players can perceive it): ${phase.narrative_beat}`,
        responder: `GM: identify a character able to perform ${trigger}; flag any specialist dependency.`,
        movement_requirement: 'GM: check starting positions, range, route and sightline before the deadline.',
        action_resource_cost: `Response cost not specified by the phase counterplay field. Check the existing ability used for: ${trigger}`,
        deadline: 'Response deadline not specified by the phase counterplay field; check the authored ability or event.',
        outcome: effect,
      }, context('Use the existing responding ability; cost requires review', 'Not specified by phase counterplay',
        'Placement and party capability require GM review', effect, 'Not specified by phase counterplay'));
      const hasTrigger = Boolean(phase.counter_play?.trigger.trim());
      const hasEffect = Boolean(phase.counter_play?.effect.trim());
      item.counterplay = hasTrigger && hasEffect ? 'described' : hasTrigger || hasEffect ? 'requires_review' : 'not_described';
      entries.push(item);
    }
  }
  const plan = state.combat_plan;
  if (plan?.version === 2) for (const event of plan.events) {
    const item = entry(event.name, 'event', {
      cue: event.tell,
      responder: `GM: identify an eligible responder for: ${event.intercept}`,
      movement_requirement: `Starting-position guidance: ${plan.starting_positions} GM: check actual distance, route and sightline; these descriptions are not a verified map.`,
      action_resource_cost: 'Use the existing responding ability cost. The enemy initiation/execution costs are not the player response cost; unresolved response rules require review before play.',
      deadline: `${event.due.after}: ${event.due.window.actor}, ${event.due.window.at}${event.due.window.trigger ? ` (${event.due.window.trigger})` : ''}; measured from authored initiation, not card selection`,
      outcome: `${event.intercept} ${event.cancellations.map(rule => `${rule.scope}: ${guardText(rule.when, plan)}. ${rule.reason}`).join(' ')} No response undoes a resolved effect without an authored reversal rule.`,
    }, context('Check the chosen response ability and remaining resources', 'One authored event attempt; no automatic restart',
      'GM must check approach, visibility and exposure', event.intercept, 'Failed response leaves the event governed by its existing due rules'));
    item.counterplay = event.intercept.trim() ? 'described' : 'not_described';
    entries.push(item);
  }
  return SetupAuditSchema.parse({ version: 1, generated_terrain: suggestions.length || axes.length ? 'requires_review' : 'not_applicable',
    supplied_terrain: notes ? 'requires_review' : 'not_applicable', entries });
}

export function setupApplicability(audit: z.infer<typeof SetupAuditSchema>): string {
  return [audit.supplied_terrain === 'requires_review' ? 'GM-supplied notes apply.' : 'No GM-supplied terrain notes.',
    audit.generated_terrain === 'not_applicable' ? 'Generated terrain checks are not applicable.' : 'Terrain interactions require contextual review.',
    ...(audit.entries.length ? ['Physical feasibility requires GM setup. Fields present means described rules, not verified mechanical completeness.'] : []),
  ].join(' ');
}
