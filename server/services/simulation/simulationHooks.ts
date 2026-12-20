import { Actor, ActorPhase, FullPipelineState, MathEngineTargets } from "../../types.js";
import { auditMasteryConsistency, buildDefenseAudit } from "../../combat/defensePolicy.js";

export interface SimulationWarning {
  type: string;
  actor: string;
  phase_id: string;
  message: string;
  severity: "critical" | "warning" | "info";
}

/**
 * PH7: TACTICAL SIMULATION HOOKS
 * Modular validation rules that run during the headless simulation audit.
 */
export class SimulationHooks {
  /**
   * PACING-AWARE PHASE THREAT CHECK
   * Flags phases whose threat drops well below the encounter's pacing-derived DPR/HP
   * expectation without forcing multi-round/climax phases to chase a universal 0.40 floor.
   */
  static validateLethalityRatio(
    actor: Actor, 
    phase: ActorPhase,
    expectedRatio?: number
  ): SimulationWarning | null {
    const hp = phase.hp_pool_behavior === "RESET" 
      ? (phase.state_overrides.hp_override || actor.hp)
      : actor.hp; // Note: In sequential audit, this 'actor.hp' is the slice HP
    
    const dpr = phase.state_overrides.dpr_override ?? actor.dpr;
    
    if (hp <= 0) return null;

    if (dpr <= 0) {
      return {
        type: "LETHALITY_RATIO",
        actor: actor.name,
        phase_id: phase.phase_id || phase.narrative_beat,
        message: `Zero-Threat Phase Warning: phase DPR (${dpr}) offers no active damage pressure against ${hp} HP.`,
        severity: "warning"
      };
    }

    const ratio = dpr / hp;
    const threshold =
      typeof expectedRatio === "number" && Number.isFinite(expectedRatio) && expectedRatio > 0
        ? Math.min(0.35, expectedRatio * 0.75)
        : 0.15;

    if (ratio < threshold) {
      return {
        type: "LETHALITY_RATIO",
        actor: actor.name,
        phase_id: phase.phase_id || phase.narrative_beat,
        message: `Low-Threat Phase Warning: DPR/HP ratio (${ratio.toFixed(2)}) is below the pacing-adjusted phase floor (${threshold.toFixed(2)}). This phase may feel passive relative to its bulk.`,
        severity: "warning"
      };
    }

    return null;
  }

  /**
   * ACTION ECONOMY HOOK (The 2:1 Rule)
   * Ensures that phase transitions don't result in a massive action economy drop.
   */
  static validateActionEconomy(
    actor: Actor,
    phase: ActorPhase,
    targetActionBudget: number
  ): SimulationWarning | null {
    const currentActions = (actor.actions || []).length;
    const newActions = phase.state_overrides.new_actions?.length || 0;
    const removedActions = phase.state_overrides.removed_traits?.filter(t => t.toLowerCase().includes("action")).length || 0;
    
    const totalActions = currentActions + newActions - removedActions;
    
    if (totalActions < 1) {
      return {
        type: "ACTION_DRAIN",
        actor: actor.name,
        phase_id: phase.phase_id || phase.narrative_beat,
        message: `Action Drain: Actor has 0 effective actions in this phase.`,
        severity: "critical"
      };
    }

    return null;
  }

  /**
   * MASTERY SYNERGY HOOK
   * Verifies that the toy's triggers match its defined mastery synergies.
   */
  static validateMasterySynergy(
    axis: any
  ): SimulationWarning | null {
    const synergies = axis.mastery_synergies || [];
    const trigger = (axis.interaction_trigger || "").toLowerCase();
    const passive = (axis.passive_trigger || "").toLowerCase();

    if (synergies.includes("Push")) {
      const mentionsPush = trigger.includes("push") || passive.includes("push") || passive.includes("movement") || passive.includes("forced");
      if (!mentionsPush) {
        return {
          type: "MASTERY_CONFLICT",
          actor: "Environment",
          phase_id: axis.name,
          message: `Mastery Conflict: '${axis.name}' claims Push synergy but trigger text lacks 'push' or 'forced movement' cues.`,
          severity: "warning"
        };
      }
    }

    if (synergies.includes("Topple") && !trigger.includes("prone") && !passive.includes("prone")) {
      return {
        type: "MASTERY_CONFLICT",
        actor: "Environment",
        phase_id: axis.name,
        message: `Mastery Conflict: '${axis.name}' claims Topple synergy but lacks 'prone' mechanics.`,
        severity: "warning"
      };
    }

    return null;
  }

  /**
   * SPATIAL CONSISTENCY HOOK
   * Verifies that activation distances and size constraints are within 5.5e bounds.
   */
  static validateTacticalConstraints(
    axis: any
  ): SimulationWarning | null {
    const { activation_distance, size_constraint, mastery_synergies } = axis;

    if (mastery_synergies?.includes("Push") && activation_distance > 10) {
      return {
        type: "SPATIAL_CONFLICT",
        actor: "Environment",
        phase_id: axis.name,
        message: `Spatial Conflict: '${axis.name}' Push synergy exceeds 10ft limit (currently ${activation_distance}ft).`,
        severity: "warning"
      };
    }

    return null;
  }

  /**
   * LIMITED DEFENSE STACKING HOOK
   * Flags overlapping mandatory counters or incomplete defense contracts on an actor.
   */
  static validateDefenseStacking(
    actor: Actor,
    targets?: Partial<MathEngineTargets>
  ): SimulationWarning[] {
    const audit = buildDefenseAudit({
      math_engine_targets: targets as MathEngineTargets | undefined,
      section_5_actors_structured: {
        chain_of_thought_scratchpad: "",
        actors: [actor],
        section_5_actors: "",
        mission_stat_block: "",
        initiative_tracker: ""
      }
    } as FullPipelineState);
    const entry = audit.actor_defenses[0];
    if (!entry || entry.issues.length === 0) return [];
    return entry.issues.map(issue => ({
      type: "DEFENSE_POLICY",
      actor: actor.name,
      phase_id: actor.current_phase_id || "base",
      message: issue,
      severity: entry.stacking_status === "stacked_violation" ? "critical" : "warning"
    }));
  }

  /**
   * MASTERY VS DEFENSE CONSISTENCY HOOK
   * Flags advertised mastery interactions negated by blanket immunity across every actor.
   */
  static validateMasteryAgainstDefenses(
    state: Partial<FullPipelineState>
  ): SimulationWarning[] {
    const checks = auditMasteryConsistency(state);
    return checks
      .filter(check => check.status === "negated")
      .map(check => ({
        type: "MASTERY_DEFENSE_CONFLICT",
        actor: "Roster",
        phase_id: check.mastery,
        message: check.summary,
        severity: "critical"
      }));
  }
}
