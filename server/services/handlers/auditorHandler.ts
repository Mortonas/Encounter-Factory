import { BaseBotHandler } from "../baseBotHandler.js";
import { 
  FullPipelineState, 
  PipelineStep, 
  AuditorSchema, 
  ZodAuditorSchema 
} from "../../types.js";
import { GMSetup } from "../../types.js";
import { buildPrompt } from "../../constants/prompts.js";
import * as MathUtils from "../math/utils.js";
import { validateCombatPlan } from '../../combat/validation.js';
import { executionRules } from '../../combat/schema.js';
import { buildSetupAudit, setupApplicability } from '../../combat/setupAudit.js';
import { buildDefenseAudit } from '../../combat/defensePolicy.js';
import { buildMotiveSocialAudit } from '../../combat/motiveSocialPolicy.js';

/**
 * BOT 5: EDITOR / AUDITOR
 * The 'Supervisor' of the pipeline. Reviews mechanical and narrative consistency.
 * If validation_passed is false, it returns a validation_report that triggers
 * a pipeline jump back to the mechanical steps.
 */
export class AuditorHandler extends BaseBotHandler {
  readonly stepId = PipelineStep.BOT_5_AUDITOR;

  constructor(private ai: any) {
    super();
  }

  async execute(
    state: FullPipelineState, 
    setup: GMSetup, 
    auditorFeedback?: string
  ): Promise<FullPipelineState> {
    console.log(`[AUDITOR_HANDLER] Executing Bot 5 (Auditor) logic...`);
    if (state.combat_plan) validateCombatPlan(state.combat_plan, state, true);

    const terrain_policy = state.mcd?.terrain_policy;
    const setupAudit = buildSetupAudit(state);
    const defenseAudit = buildDefenseAudit(state);
    const motiveSocialAudit = buildMotiveSocialAudit(state);
    const terrainApplicability = setupApplicability(setupAudit);
    // Prune state to focus the Auditor on Mechanical Targets vs Actor Reality
    const context = { 
      id: this.stepId, 
      state: this.pruneStateForAuditor(state),
      terrain_policy,
      terrain_applicability: terrainApplicability,
      setup_audit: setupAudit,
      defense_audit: defenseAudit,
      motive_social_audit: motiveSocialAudit,
      phase_duration_audit: this.performPhaseDurationAudit(state),
      simulation_warnings: state.simulation_warnings || [],
      combat_plan: state.combat_plan,
      combat_flow_audit: state.combat_plan ? `Audit tactical/physical feasibility of named observations and prerequisites, independent interacting disruptions, initiation vs execution costs, resolution outcomes, persistent event history, existing allies/terrain, genuine intercept opportunities, and narrative coherence. Structural tests cannot establish physical achievability or enjoyment. Fail validation_passed on contradictions. Precedence: ${executionRules(state.combat_plan).join(' ')}` : undefined,
    };

    const prompt = buildPrompt(
      this.stepId, 
      context, 
      setup.gmOverrides, 
      setup.gmNotes, 
      setup.gmConcerns, 
      auditorFeedback
    );
    
    // 2. Use standardized generation with retry
    const validated = await this.generateWithRetry(
      this.ai,
      prompt,
      AuditorSchema,
      ZodAuditorSchema,
      {
        state,
        temperature: 0.1, // Very low temperature for auditing
        auditorFeedback
      }
    );

    // Deterministically enforce code-owned defense/mastery and motive/social/fallback audit violations
    const hasDefenseViolations = defenseAudit.violations.length > 0;
    const hasMotiveViolations = motiveSocialAudit.violations.length > 0;
    const codeViolations = [...defenseAudit.violations, ...motiveSocialAudit.violations];
    const hasCodeViolations = codeViolations.length > 0;
    const mergedCriticalErrors = hasCodeViolations
      ? [...new Set([...(validated.validation_report.critical_math_errors ?? []), ...codeViolations])]
      : (validated.validation_report.critical_math_errors ?? []);
    const conflictSuffixes = [
      hasDefenseViolations ? `[DEFENSE_POLICY_VIOLATION] ${defenseAudit.violations.join(' | ')}` : '',
      hasMotiveViolations ? `[MOTIVE_SOCIAL_VIOLATION] ${motiveSocialAudit.violations.join(' | ')}` : '',
    ].filter(Boolean);
    const existingConflictNotes = validated.validation_report.conflict_notes ?? '';
    const mergedConflictNotes = conflictSuffixes.length > 0
      ? [existingConflictNotes, ...conflictSuffixes].filter(Boolean).join(' ')
      : existingConflictNotes;

    // Terrain is normalized by Cartographer before reconciliation. Auditing
    // must not change inputs belonging to already completed checkpoints.
    return {
      ...state,
      auditor_report: {
        ...validated,
        validation_passed: hasCodeViolations ? false : validated.validation_passed,
        validation_report: {
          ...validated.validation_report,
          terrain_applicability: terrainApplicability,
          setup_audit: setupAudit,
          defense_audit: defenseAudit,
          motive_social_audit: motiveSocialAudit,
          critical_math_errors: mergedCriticalErrors,
          conflict_notes: mergedConflictNotes,
        },
      }
    };
  }

  /**
   * PRUNE STATE
   * Removes large display-only fields to ensure the Auditor remains focused 
   * on cross-referencing targets vs roster math.
   */
  private pruneStateForAuditor(state: FullPipelineState): any {
    const s = { ...state };
    return {
      mcd: s.mcd,
      ppp: s.ppp,
      mechanics: s.mechanics,
      math_engine_targets: s.math_engine_targets,
      combat_plan: s.combat_plan,
      section_5_actors_structured: s.section_5_actors_structured,
      section_4_zones_structured: s.section_4_zones_structured,
      // Explicitly remove large UI-centric markdown to save tokens
      section_5_actors: undefined,
      section_4_zones: undefined,
      section_6_timeline: undefined,
      section_1_3_8_narrative: s.combat_plan ? s.section_1_3_8_narrative : undefined,
    };
  }

  /**
   * PHASE DURATION AUDIT
   * Verifies that each phase provides enough mechanical lifespan for cinematic tension.
   */
  private performPhaseDurationAudit(state: FullPipelineState): any[] {
    const sustainedDpr = state.math_engine_targets?.sustained_dpr || 20;
    const actors = state.section_5_actors_structured?.actors || [];
    const results: any[] = [];

    actors.forEach(actor => {
      if (!actor.phases || actor.phases.length === 0) return;

      // CALL CENTRALIZED MATH ENGINE
      const { phaseBreakdown } = MathUtils.calculateAggregateEHP(
        actor.hp,
        actor.ac,
        actor.dpr,
        actor.phases,
        sustainedDpr
      );

      actor.phases.forEach((phase, index) => {
        // Find corresponding EHP from breakdown
        const breakdown = phaseBreakdown.find(b => b.id === phase.narrative_beat);
        const phaseEhp = breakdown?.ehp || 0;
        const duration = phaseEhp / sustainedDpr;

        // Validation Logic
        const isCompressionRisk = duration < 1.0;
        let severity: "critical" | "warning" | "info" = isCompressionRisk ? "warning" : "info";
        let status = isCompressionRisk ? "WARN" : "Pass";
        let note = isCompressionRisk 
          ? `Narrative Compression Risk: Phase lasts ${duration.toFixed(2)} rounds. (Floor: 1.0)` 
          : `Duration acceptable (${duration.toFixed(2)} rounds).`;

        // ROUND_TIMER Specific: Mechanic Bypass Check
        if (phase.trigger.type === "ROUND_TIMER") {
          const timerValue = phase.trigger.value;
          if (duration < timerValue) {
            severity = "critical";
            status = "FAIL";
            note += ` | Mechanic Bypass Risk: Boss will likely be 'burnt down' before the Round ${timerValue} timer fires.`;
          }
        }

        results.push({
          actor: actor.name,
          phase: index + 1,
          duration: duration.toFixed(2),
          status,
          severity,
          audit_note: note
        });
      });
    });

    return results;
  }

}
