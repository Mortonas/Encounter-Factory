import { MathRule } from "../types.js";
import * as MathUtils from "../utils.js";

/**
 * RULE 4: calculateHpTargets
 * Establishes survival floors and total roster bulk.
 */
export const calculateHpTargets: MathRule = (ctx) => {
  const { avgDpr, effectivePartySize, novaMultiplier, mcd, attritionFactor, powerMultiplier, sustainedDpr, environmentalFactor } = ctx;
  const { premise, party } = mcd;
  const partyLevel = party?.avg_level || 5;

  const isAltObjective = premise.combat_style === "Alternative Objective";
  const targetRounds = premise.target_rounds || 4;
  const effectiveTargetRounds = isAltObjective ? targetRounds + 1 : targetRounds;
  const complexityBudget = MathUtils.calculateComplexityBudget(premise);
  const pacingOverrides = [...(ctx.pacingOverrides || [])];

  if (isAltObjective) {
    pacingOverrides.push(
      `Alternative Objective extended durability horizon from ${targetRounds} to ${effectiveTargetRounds} rounds`
    );
  }

  // Apply multipliers to the final HP target
  const targetSurvivalHP = MathUtils.calculateSurvivalHP(avgDpr, effectivePartySize, novaMultiplier, effectiveTargetRounds) * attritionFactor * powerMultiplier * environmentalFactor;
  // Scale the ratio floor by requested pacing relative to the 4-round baseline so short fights honor target_rounds.
  const pacingRatioScale = Math.min(1, effectiveTargetRounds / 4);
  const ratioHpTarget = Math.round(((sustainedDpr * attritionFactor * powerMultiplier * environmentalFactor) / 0.4) * pacingRatioScale);

  const survivalHpRounded = Math.round(targetSurvivalHP);
  const rosterHp = Math.max(survivalHpRounded, ratioHpTarget);
  if (rosterHp > survivalHpRounded) {
    pacingOverrides.push(
      `Pacing durability floor raised roster HP from ${survivalHpRounded} to ${rosterHp} for ${effectiveTargetRounds}-round pacing`
    );
  }

  const hazardTargets = MathUtils.calculateHazardTargets(partyLevel, party?.tier || "Tier 1");
  const minPcHp = Math.min(...(party?.pcs || []).map(pc => pc.hp || 45), 45);

  return {
    targetSurvivalHP,
    ratioHpTarget,
    rosterHp,
    hazardDmg: hazardTargets.avg_hazard_damage,
    minPcHp,
    pacingOverrides,
    complexityBudget,
    auditTrace: { ...ctx.auditTrace, calculateHpTargets: `Survival HP: ${targetSurvivalHP.toFixed(1)}, Ratio Floor: ${ratioHpTarget}, Roster HP: ${rosterHp}` }
  };
};
