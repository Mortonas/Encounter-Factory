import { MathRule } from "../types.js";
import * as MathUtils from "../utils.js";

/**
 * RULE 6: calculateLethality
 * Sets the damage output limit to prevent unintentional TPKs.
 */
export const calculateLethality: MathRule = (ctx) => {
  const { mcd, rosterHp, sustainedDpr, anyFragileAnchor, attritionFactor, powerMultiplier, environmentalFactor } = ctx;
  const { party, premise } = mcd;
  const isBossArchetype = premise.is_boss_fight || premise.encounter_structure === "Boss";

  const partyEHP = party?.avg_hp_pool || (ctx.basePartySize * 45);
  const survivalThreshold = isBossArchetype ? 1.5 : 2.0;
  
  const maxSafeDpr = Math.floor(partyEHP / survivalThreshold);
  const maxAllowedDpr = Math.round(maxSafeDpr * attritionFactor * powerMultiplier * environmentalFactor);
  // Keep enemy DPR targets and independent party-survival ceilings decoupled from roster HP.
  const finalSustainedDpr = Math.min(
    Math.round(sustainedDpr * attritionFactor * powerMultiplier * environmentalFactor),
    maxAllowedDpr
  );

  // Preserve pacing-aware roster HP from calculateHpTargets and applyNovaProofing without re-imposing a universal /0.4 floor.
  const finalRosterHp = rosterHp;

  const standardHp = MathUtils.estimateStandardPcHp(party?.avg_level || 5);
  const finalLethalityLimit = Math.round(standardHp * 0.5 * attritionFactor * powerMultiplier);

  const lethalityCurve = (isBossArchetype && !anyFragileAnchor) ? [0.3, 0.6, 1.2] : [0.4];

  return {
    finalSustainedDpr,
    maxAllowedDpr,
    finalRosterHp,
    finalLethalityLimit,
    lethalityCurve,
    auditTrace: { 
      ...ctx.auditTrace, 
      calculateLethality: `Safe DPR: ${finalSustainedDpr} (Ceiling: ${maxAllowedDpr}), Limit: ${finalLethalityLimit}`
    }
  };
}
