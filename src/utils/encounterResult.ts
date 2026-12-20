import type { EncounterResult } from '../types';
import { CombatPlanSchema } from '../../server/combat/schema';
import { normalizeEncounterBodyHtml, withCombatCardsHtml } from '../../server/combat/presentation';

// Both freshly completed jobs and archived sessions use the same projection.
export function mapEncounterResult(finalState: any, id?: string): EncounterResult {
  const parsed = CombatPlanSchema.safeParse(finalState?.combat_plan);
  const combatPlan = parsed.success ? parsed.data : undefined;
  const body = combatPlan ? finalState?.styled_output || finalState?.publisher_output : finalState?.publisher_output || finalState?.styled_output;
  const rawBody = body || '<h1>Encounter Complete</h1><p>No manifest body was archived.</p>';
  const actors = finalState?.section_5_actors_structured?.actors;
  const normalized = combatPlan?.version === 2 ? normalizeEncounterBodyHtml(rawBody, { parseMarkdown: 'auto', actors }) : rawBody;
  return {
    id, combatPlan,
    htmlContent: withCombatCardsHtml(normalized, combatPlan, actors),
    mathExplanation: 'Encounter Factory validated pipeline.',
    mechanics: finalState?.mechanics?.mechanics && {
      ...finalState.mechanics.mechanics,
      target_difficulty: finalState.mcd?.parameters?.target_difficulty || 'Medium',
      is_dpr_estimated: finalState.mcd?.party?.is_dpr_estimated,
      is_ac_estimated: finalState.mcd?.party?.is_ac_estimated,
      is_hp_estimated: finalState.mcd?.party?.is_hp_estimated,
    },
    validation: finalState?.auditor_report && { passed: finalState.auditor_report.validation_passed, report: finalState.auditor_report.validation_report },
    phase_breakdown: finalState?.phase_breakdown,
  };
}
