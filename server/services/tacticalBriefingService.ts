
import { 
  FullPipelineState, 
  TacticalBriefing, 
  CartographerOutput,
  MechanistOutput
} from "../types.js";
import { VTT_MASTERY_MAPPINGS } from "./vttMapper.js";
import { MathEngine } from "./mathEngine.js";
import * as MathUtils from "./math/utils.js";
import { auditMasteryConsistency, normalizeTacticName, type MasteryDefenseCheck } from "../combat/defensePolicy.js";

/**
 * TacticalBriefingService
 * 
 * Deterministic service that transforms simulation results into a structured 
 * data object for the GM's Tactical Briefing. This prevents the LLM from 
 * hallucinating math or synergies.
 */
export class TacticalBriefingService {
  /**
   * Generates the structured TacticalBriefing object from the current pipeline state.
   */
  public static generate(state: FullPipelineState): TacticalBriefing {
    const math = state.math_engine_targets;
    const mechanist = state.section_5_actors_structured;
    const cartographer = state.section_4_zones_structured;
    const partyMasteries = this.getPartyMasteries(state);

    if (!math || !mechanist || !cartographer) {
      throw new Error("[TacticalBriefingService] Missing required pipeline state for briefing generation.");
    }

    // 1. Calculate Survival Range for the Anchor (Boss)
    const anchor = mechanist.actors.find(a => a.type === "Anchor") || mechanist.actors[0];
    const { totalEhp: ehp } = MathUtils.calculateAggregateEHP(
      anchor.hp,
      anchor.ac,
      anchor.dpr,
      anchor.phases,
      math.sustained_dpr
    );
    const range = MathUtils.calculateSurvivalRange(ehp, math.sustained_dpr, math.nova_dpr);

    // 2. Identify Mastery Levers and Validate Relevance against Actor Defenses
    const masteryChecks = auditMasteryConsistency(state);
    const levers = this.mapMasteryLevers(cartographer, partyMasteries, masteryChecks);

    // 3. Collect Simulation Warnings + Mastery/Defense contradictions
    const masteryWarnings = masteryChecks
      .filter(check => check.status === "negated")
      .map(check => `[Mastery/Defense Conflict]: ${check.summary}`);
    const warnings = [...new Set([...(state.simulation_warnings || []), ...masteryWarnings])];

    return {
      kill_clock_outlook: `Based on the party's Nova potential (${math.nova_dpr} DPR) and Sustained output (${math.sustained_dpr} DPR), the primary threat is expected to survive between ${range.min_rounds} and ${range.max_rounds} rounds.`,
      survival_range: {
        min_rounds: range.min_rounds,
        max_rounds: range.max_rounds,
        justification: `Survival range accounts for Tier ${Math.ceil(ehp / (math.sustained_dpr || 1))} resource expenditure and baseline 5.5e accuracy.`
      },
      mastery_levers: levers,
      lethality_warnings: warnings,
      gm_advice: "" // To be populated by Bot 8 (Publisher) using the data above as context.
    };
  }

  /**
   * Maps environmental axes to mastery synergies and flags those missing from the party.
   */
  private static mapMasteryLevers(
    cartographer: CartographerOutput,
    partyMasteries: Set<string>,
    masteryChecks: MasteryDefenseCheck[]
  ) {
    const levers: Array<{ toy_name: string; trigger: string; synergy: string }> = [];
    const checkByMastery = new Map(masteryChecks.map(c => [c.mastery.toLowerCase(), c]));

    const formatDefenseNote = (mastery: string): string => {
      const canonical = normalizeTacticName(mastery).toLowerCase();
      const check = checkByMastery.get(canonical) ?? checkByMastery.get(mastery.toLowerCase());
      if (!check) return "";
      if (check.status === "negated") {
        return ` [WARNING: Negated across all roster targets (${check.immune_targets.join(", ")})]`;
      }
      if (check.status === "limited_only") {
        const limited = check.limited_defense_targets
          .map(t => `${t.actor} (${t.defense}; unavailable: ${t.unavailable_when})`)
          .join("; ");
        return ` [Limited defenses on ${limited}]`;
      }
      const notes: string[] = [];
      if (check.susceptible_targets.length) notes.push(`viable targets: ${check.susceptible_targets.join(", ")}`);
      if (check.limited_defense_targets.length) {
        notes.push(`limited defense: ${check.limited_defense_targets.map(t => `${t.actor} (${t.defense})`).join(", ")}`);
      }
      if (check.immune_targets.length) notes.push(`immune: ${check.immune_targets.join(", ")}`);
      return notes.length ? ` [${notes.join("; ")}]` : "";
    };

    cartographer.axes.forEach(axis => {
      if (axis.mastery_synergies && axis.mastery_synergies.length > 0) {
        axis.mastery_synergies.forEach(mastery => {
          const hasMastery = partyMasteries.has(mastery);
          const triggerStr = typeof axis.automatic_trigger?.details === "string"
            ? axis.automatic_trigger.details
            : axis.manual_lever?.effect || axis.interaction_trigger || "Interact";

          levers.push({
            toy_name: axis.name,
            trigger: triggerStr,
            synergy: `${mastery}: ${VTT_MASTERY_MAPPINGS[mastery]?.description || "Custom effect."}${!hasMastery ? " (NOTE: Party lacks this mastery; suggest Shove/Spells instead)" : ""}${formatDefenseNote(mastery)}`
          });
        });
      }
    });

    for (const suggestion of cartographer.suggestions ?? []) {
      const matchingChecks = masteryChecks.filter(c => c.sources.includes(`suggestion:${suggestion.name}`));
      for (const check of matchingChecks) {
        const isWeaponMastery = check.mastery in VTT_MASTERY_MAPPINGS;
        const hasMastery = partyMasteries.has(check.mastery);
        const missingNote = isWeaponMastery && !hasMastery
          ? " (NOTE: Party lacks this mastery; suggest Shove/Spells instead)"
          : "";
        levers.push({
          toy_name: suggestion.name,
          trigger: suggestion.mechanics.trigger,
          synergy: `${check.mastery}: ${VTT_MASTERY_MAPPINGS[check.mastery]?.description || suggestion.purpose}${missingNote}${formatDefenseNote(check.mastery)}`
        });
      }
    }

    return levers;
  }

  /**
   * Extracts unique weapon masteries from the party profile.
   */
  private static getPartyMasteries(state: FullPipelineState): Set<string> {
    const masteries = new Set<string>();
    if (state.mcd?.party?.weapon_masteries) {
      state.mcd.party.weapon_masteries.forEach(m => masteries.add(m));
    }
    return masteries;
  }
}
