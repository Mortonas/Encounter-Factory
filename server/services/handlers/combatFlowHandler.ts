import { BaseBotHandler, type HandlerExecution } from '../baseBotHandler.js';
import { PipelineStep, type FullPipelineState, type GMSetup } from '../../types.js';
import { CombatFlowOutputSchema, CombatFlowResponseSchema } from '../../combat/schema.js';
import { validateCombatPlan, compactnessWarnings } from '../../combat/validation.js';
import { buildPrompt } from '../../constants/prompts.js';
import { inputFingerprint } from '../../combat/checkpoints.js';
import { PIPELINE_DEFINITION } from '../../pipelineDefinition.js';
import { bindPreparedRules } from '../../combat/flowValidation.js';
import { complexityBudgetFor } from '../../combat/terrainPolicy.js';
import { validatePlanMotivesAndFallbacks } from '../../combat/motiveSocialPolicy.js';

export class CombatFlowHandler extends BaseBotHandler {
  constructor(private ai: any, readonly stepId: PipelineStep.COMBAT_FLOW_DRAFT | PipelineStep.COMBAT_FLOW_RECONCILE) { super(); }

  async execute(state: FullPipelineState, setup: GMSetup, auditorFeedback?: string, execution?: HandlerExecution): Promise<FullPipelineState> {
    const bound = this.stepId === PipelineStep.COMBAT_FLOW_RECONCILE;
    const prompt = buildPrompt(this.stepId, {
      mode: bound ? 'reconcile' : 'draft', mcd: state.mcd, mechanics: state.mechanics,
      math_engine_targets: state.math_engine_targets,
      complexity_budget: state.mcd?.premise ? complexityBudgetFor(state.mcd.premise) : undefined,
      draft: bound ? state.combat_flow_draft : undefined,
      actors: bound ? state.section_5_actors_structured : undefined,
      terrain: bound && !state.mcd?.terrain_policy ? state.section_4_zones_structured : undefined,
    }, setup.gmOverrides, setup.gmNotes, setup.gmConcerns, auditorFeedback);
    const key = `${this.stepId}:${inputFingerprint(state, PIPELINE_DEFINITION.findIndex(s => s.id === this.stepId))}:${state.pipeline_checkpoint?.audit_attempts ?? 0}`;
    const offset = Math.max(state.pipeline_checkpoint?.generation_attempts[key] ?? 0, state.pipeline_checkpoint?.generation_attempts[`contract-upgrade:${this.stepId}:${state.pipeline_checkpoint?.audit_attempts ?? 0}`] ?? 0);
    const result = await this.generateWithRetry(this.ai, prompt, CombatFlowResponseSchema, CombatFlowOutputSchema, {
      state, auditorFeedback, attemptOffset: offset,
      beforeAttempt: execution?.beforeAttempt,
      customValidation: (output) => {
        const plan = { ...output.plan, bindings: [] };
        const validated = validateCombatPlan(bound ? bindPreparedRules(plan, state) : plan, state, bound);
        if (validated.version === 2) validatePlanMotivesAndFallbacks(validated, state);
        output.plan = validated as typeof plan;
      },
      // Ask for compression before the last available attempt; never discard
      // necessary mechanics simply because the final valid plan is verbose.
      retryWarnings: output => compactnessWarnings({ bindings: [], ...output.plan }),
    });
    const plan = validateCombatPlan({ bindings: [], ...result.plan }, state, bound);
    if (plan.version === 2) validatePlanMotivesAndFallbacks(plan, state);
    const warnings = compactnessWarnings(plan);
    return {
      ...state,
      ...(bound ? { combat_plan: plan } : { combat_flow_draft: plan }),
      combat_flow_warnings: warnings,
    };
  }
}
