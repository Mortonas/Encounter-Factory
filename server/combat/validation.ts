import type { FullPipelineState } from '../types.js';
import { CombatPlanSchema, type CombatPlan, type CombatNode, type LegacyCombatNode } from './schema.js';
import type { FlowNode } from './contracts.js';
import * as legacy from './legacyValidation.js';
import { validateFlowPlan } from './flowValidation.js';
import { flowNodeFields, flowOverrideSummary } from './flowPresentation.js';

export function validateCombatPlan(input: unknown, state?: FullPipelineState, bound = false): CombatPlan {
  const parsed = CombatPlanSchema.parse(input);
  return parsed.version === 1 ? legacy.validateCombatPlan(parsed, state, bound) : validateFlowPlan(parsed, state, bound);
}
export function compactFields(node: CombatNode, plan?: CombatPlan): [string, string][] {
  return plan?.version === 2 ? flowNodeFields(node as FlowNode, plan) : legacy.compactFields(node as LegacyCombatNode, plan?.version === 1 ? plan : undefined);
}
export function overrideSummary(node: CombatNode, plan?: CombatPlan): string {
  return plan?.version === 2 ? flowOverrideSummary(node as FlowNode, plan) : legacy.overrideSummary(node as LegacyCombatNode, plan?.version === 1 ? plan : undefined);
}
export function compactnessWarnings(plan: CombatPlan): string[] {
  if (plan.version === 1) return legacy.compactnessWarnings(plan);
  const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
  return plan.rounds.flatMap(r => [
    ...(words(flowNodeFields(r.primary, plan).map(([, v]) => v).join(' ')) > 100 ? [`Round ${r.round}: primary card exceeds 100 words; retain essential rules.`] : []),
    ...r.overrides.filter(o => words(flowOverrideSummary(o.node, plan)) > 30).map(o => `Round ${r.round}: override ${o.priority} exceeds 30 words; retain essential rules.`),
  ]);
}

