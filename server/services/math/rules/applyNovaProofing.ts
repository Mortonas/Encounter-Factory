import { MathRule } from "../types.js";

/**
 * RULE 5: applyNovaProofing
 * Ensures Bosses/Legendaries can survive the estimated Round 1 burst.
 */
export const applyNovaProofing: MathRule = (ctx) => {
  const { mcd, ppp, targetSurvivalHP, novaDpr, rosterHp: currentRosterHp, attritionFactor, powerMultiplier } = ctx;
  const { premise, parameters: params } = mcd;

  const isBossArchetype = premise.is_boss_fight || premise.encounter_structure === "Boss";
  const isAltObjective = premise.combat_style === "Alternative Objective";
  const anyFragileAnchor = mcd.party?.requested_enemies?.some(e => e.is_fragile && (e.type === "Boss" || e.type === "Legendary")) || false;

  let anchorHpMin = Math.round(targetSurvivalHP * 0.5);
  if (ppp.one_fight_day_flags?.active) anchorHpMin = Math.round(targetSurvivalHP * 0.7);

  const pacingOverrides = [...(ctx.pacingOverrides || [])];

  const novaProtected = (isBossArchetype || isAltObjective) && !anyFragileAnchor;

  // Apply Nova-proofing floor
  if (isBossArchetype || isAltObjective) {
    if (anyFragileAnchor) {
      anchorHpMin = Math.round(targetSurvivalHP * 0.20);
    } else {
      // Non-fragile boss/objective anchors must survive Round 1 burst even under depleted attrition.
      anchorHpMin = Math.max(anchorHpMin, novaDpr, Math.round(novaDpr * attritionFactor * powerMultiplier));
    }
  }

  let rosterHpBeforeScale = currentRosterHp;
  if ((isBossArchetype || isAltObjective) && !anyFragileAnchor && rosterHpBeforeScale < anchorHpMin) {
    const label = isBossArchetype ? "Boss nova-protection floor" : "Objective anchor nova-protection floor";
    pacingOverrides.push(
      `${label} raised roster HP from ${rosterHpBeforeScale} to ${anchorHpMin} to survive Round 1 burst (${novaDpr} Nova DPR)`
    );
    rosterHpBeforeScale = anchorHpMin;
  }

  let anchorHpMax = Math.round(anchorHpMin * 1.5);
  anchorHpMax = Math.max(anchorHpMax, anchorHpMin + 20);

  // Deterministic outcomes scale HP
  let finalAnchorHpMin = anchorHpMin;
  let finalAnchorHpMax = anchorHpMax;
  let finalRosterHp = rosterHpBeforeScale;

  if (params?.let_dice_fall === false) {
    const outcome = params?.target_outcome || 'heavy_tax';
    const scale = outcome === 'brink_of_defeat' ? 1.4 : outcome === 'heavy_tax' ? 1.2 : 0.9;
    const beforeScale = finalRosterHp;
    finalAnchorHpMin = Math.round(anchorHpMin * scale);
    finalAnchorHpMax = Math.round(anchorHpMax * scale);
    finalRosterHp = Math.round(rosterHpBeforeScale * scale);
    if (finalRosterHp !== beforeScale) {
      pacingOverrides.push(
        `Deterministic ${outcome} scaling (${scale}x) adjusted roster HP from ${beforeScale} to ${finalRosterHp}`
      );
    }
    if (novaProtected && finalAnchorHpMin < novaDpr) {
      finalAnchorHpMin = novaDpr;
      finalAnchorHpMax = Math.max(finalAnchorHpMax, Math.round(finalAnchorHpMin * 1.5), finalAnchorHpMin + 20);
      if (finalRosterHp < finalAnchorHpMin) {
        const beforeFloor = finalRosterHp;
        finalRosterHp = finalAnchorHpMin;
        const label = isBossArchetype ? "Boss nova-protection floor" : "Objective anchor nova-protection floor";
        pacingOverrides.push(
          `${label} preserved roster HP at ${finalRosterHp} (from ${beforeFloor}) after ${outcome} scaling to survive Round 1 burst (${novaDpr} Nova DPR)`
        );
      }
    }
  }

  // TPK Risk Buffer (Phase 1 legacy: +15%)
  if (premise.failure_consequence === "tpk_risk") {
    const beforeTpk = finalRosterHp;
    finalAnchorHpMin = Math.round(finalAnchorHpMin * 1.15);
    finalAnchorHpMax = Math.round(finalAnchorHpMax * 1.15);
    finalRosterHp = Math.round(finalRosterHp * 1.15);
    if (finalRosterHp !== beforeTpk) {
      pacingOverrides.push(
        `TPK risk buffer (+15%) increased roster HP from ${beforeTpk} to ${finalRosterHp}`
      );
    }
  }

  return {
    anchorHpMin: finalAnchorHpMin,
    anchorHpMax: finalAnchorHpMax,
    rosterHp: finalRosterHp,
    anyFragileAnchor,
    pacingOverrides,
    auditTrace: { ...ctx.auditTrace, applyNovaProofing: `Anchor Min: ${finalAnchorHpMin}, Roster: ${finalRosterHp}` }
  };
};
