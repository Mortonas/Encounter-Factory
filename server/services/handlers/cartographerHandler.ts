import { BaseBotHandler } from "../baseBotHandler.js";
import { 
  FullPipelineState, 
  PipelineStep, 
  CartographerSchema, 
  ZodCartographerSchema,
  TerrainSuggestionsSchema,
  TerrainSuggestionsResponseSchema,
  CartographerOutput
} from "../../types.js";
import { GMSetup } from "../../types.js";
import { buildPrompt } from "../../constants/prompts.js";
import { MathEngine } from "../mathEngine.js";
import { TOYBOX_REGISTRY } from "../../constants/toybox.js";
import { normalizeTerrainDamage } from '../../combat/terrain.js';
import { PREPARED_RULE_GUIDANCE } from '../../combat/prompts.js';
import { auditMasteryConsistency } from '../../combat/defensePolicy.js';
import { validateCartographerMotives } from '../../combat/motiveSocialPolicy.js';
import { ruleErrors } from '../../combat/flowValidation.js';
import { complexityBudgetFor } from '../../combat/terrainPolicy.js';

/**
 * BOT 2: TACTICAL CARTOGRAPHER
 * Translates the mechanical roster into a spatial Tactical Grid.
 */
export class CartographerHandler extends BaseBotHandler {
  readonly stepId = PipelineStep.BOT_2_CARTOGRAPHER;

  constructor(private ai: any) {
    super();
  }

  async execute(
    state: FullPipelineState, 
    setup: GMSetup, 
    auditorFeedback?: string
  ): Promise<FullPipelineState> {
    console.log(`[CARTOGRAPHER_HANDLER] Executing Bot 2 (Cartographer) logic...`);

    const mcd = state.mcd;
    const policy = mcd?.terrain_policy;
    if (mcd && policy) {
      const complexityBudget = complexityBudgetFor(mcd.premise);
      const limit = complexityBudget.maxTerrainSuggestions;
      const suggestions = policy.generateSuggestions
        ? (await this.generateWithRetry(
          this.ai,
          `Generate at least one and at most ${limit} optional GM terrain suggestions. Scale the number strictly to encounter mode and requested duration (never party level tier). Respect existing battlefield notes, including constraints against hazards. Do not add any requirement to the base encounter or create a new win condition, assume fixed positions, write a map, or assign grid dimensions. Each suggestion should work as a standalone addition. Give its tactical purpose, qualitative placement and a GM setup check. For every mechanic specify trigger, action/resource cost, tell, timing, exact DC and ability or attack resolution where applicable, concrete damage dice and type or none, success, failure and use limit. For passive features explicitly state what applies and what is not required. Treat requested toys as optional inspiration only.
Return JSON with chain_of_thought_scratchpad first and suggestions matching the response schema.
${JSON.stringify({ policy, complexityBudget, setting: state.mcd?.premise.setting, mode: state.mcd?.premise.encounter_structure,
    rounds: mcd.premise.target_rounds, requestedToys: setup.toyList,
    gmOverrides: setup.gmOverrides, gmNotes: setup.gmNotes, gmConcerns: setup.gmConcerns,
    hazardTargets: MathEngine.calculateHazardTargets(mcd.party.avg_level, mcd.party.tier),
    actors: state.section_5_actors_structured?.actors.map(actor => actor.name) })}`,
          TerrainSuggestionsResponseSchema,
          TerrainSuggestionsSchema,
          {
            state,
            auditorFeedback,
            customValidation: output => {
              if (output.suggestions.length > limit) {
                throw new Error(`${mcd.premise.encounter_structure} (${mcd.premise.target_rounds} rounds) allows at most ${limit} optional terrain suggestion${limit === 1 ? '' : 's'}.`);
              }
              this.validateTerrainMasteryConsistency(state, { axes: [], suggestions: output.suggestions });
            },
          },
        )).suggestions
        : undefined;
      return {
        section_4_zones_structured: {
          chain_of_thought_scratchpad: '',
          axes: [],
          section_4_zones: '',
          section_6_timeline: '',
          ...(suggestions && { suggestions }),
        },
        section_4_zones: '',
        section_6_timeline: '',
        hazard_targets: undefined,
      };
    }

    const mechanics = state.mechanics;
    if (!mcd || !mechanics) {
      throw new Error('Cartographer requires mcd and mechanics in pipeline state.');
    }
    const hazardTargets = MathEngine.calculateHazardTargets(mcd.party.avg_level, mcd.party.tier);
    const prompt = buildPrompt(
      this.stepId, 
      { 
        id: this.stepId,
        combat_flow_draft: state.combat_flow_draft,
        prepared_rule_guidance: PREPARED_RULE_GUIDANCE,
        mcd, 
        complexity_budget: complexityBudgetFor(mcd.premise),
        mechanics, 
        hazard_targets: hazardTargets,
        section_5_actors_structured: state.section_5_actors_structured,
        toybox_registry: TOYBOX_REGISTRY,
        primary_material: mcd.premise.primary_material
      }, 
      setup.gmOverrides, 
      setup.gmNotes, 
      setup.gmConcerns, 
      auditorFeedback
    );
    
    // Use the inherited helper for standardized generation, retries, and validation
    const validated = await this.generateWithRetry<CartographerOutput>(
      this.ai,
      prompt,
      CartographerSchema,
      ZodCartographerSchema,
      {
        state,
        auditorFeedback
      }
    );
    
    const normalized = normalizeTerrainDamage(validated, state.mcd?.party.avg_dpr || 20);
    // Preparation for final state return
    return {
      ...state,
      hazard_targets: hazardTargets,
      section_4_zones_structured: normalized,
      section_4_zones: normalized.section_4_zones,
      section_6_timeline: state.combat_flow_draft ? '' : normalized.section_6_timeline
    };
  }

  /**
   * BASIC STRUCTURAL VALIDATION
   */
  protected onValidate(parsed: CartographerOutput | ReturnType<typeof TerrainSuggestionsSchema.parse>, state: FullPipelineState, rawText?: string): void {
    if (!('axes' in parsed)) {
      super.onValidate(parsed, state, rawText);
      validateCartographerMotives({ axes: [], suggestions: parsed.suggestions }, state);
      return;
    }
    // 1. Base Validation (Commitment Bias / Scratchpad Order)
    super.onValidate(parsed, state, rawText);
    for (const axis of parsed.axes) for (const rule of axis.prepared_rules ?? []) {
      const errors = ruleErrors(rule);
      if (errors.length) throw new Error(errors.join(' '));
    }

    if (!parsed.grid_dimensions || parsed.grid_dimensions.width <= 0) {
      throw new Error("[CARTOGRAPHER FAILURE] Invalid grid_dimensions. Spatial context is required for GM guidance.");
    }

    if (!parsed.axes || parsed.axes.length === 0) {
      throw new Error("[CARTOGRAPHER FAILURE] No tactical axes (Toys) generated. Environmental interaction is a core pillar.");
    }

    this.validateSpatialDensity(parsed, state);
    this.validateTerrainMasteryConsistency(state, { axes: parsed.axes, suggestions: parsed.suggestions });
    validateCartographerMotives({ axes: parsed.axes, suggestions: parsed.suggestions }, state);
  }

  private validateTerrainMasteryConsistency(
    state: FullPipelineState,
    candidateZones: { axes: CartographerOutput['axes']; suggestions?: CartographerOutput['suggestions'] }
  ): void {
    if (!state.section_5_actors_structured?.actors?.length) return;
    const checks = auditMasteryConsistency({
      ...state,
      mechanics: undefined,
      section_4_zones_structured: {
        chain_of_thought_scratchpad: '',
        section_4_zones: '',
        section_6_timeline: '',
        axes: candidateZones.axes,
        suggestions: candidateZones.suggestions,
      },
    });
    const negated = checks.filter(c => c.status === 'negated');
    if (negated.length > 0) {
      throw new Error(`[DEFENSE_POLICY_VIOLATION] Terrain advertises mastery opportunities negated by all roster targets: ${negated.map(n => n.summary).join(' ')}`);
    }
  }

  private validateSpatialDensity(parsed: CartographerOutput, state: FullPipelineState) {
    const actors = state.section_5_actors_structured?.actors || [];
    
    const sizeMap: Record<string, number> = {
      "Tiny": 1, "Small": 1, "Medium": 1,
      "Large": 4, "Huge": 9, "Gargantuan": 16
    };

    const totalFootprint = actors.reduce((sum, a) => {
      const footprint = sizeMap[a.size || "Medium"] || 1;
      const rawQuantity = 'quantity' in a && typeof a.quantity === 'number' ? a.quantity : 1;
      const quantity = rawQuantity || 1;
      return sum + (quantity * (footprint + 6)); 
    }, 0);
    
    if (!parsed.grid_dimensions) return;
    const { width: gridWidth, height: gridHeight } = parsed.grid_dimensions;
    const totalSquares = gridWidth * gridHeight;

    if (totalSquares < totalFootprint && actors.length > 0) {
      const suggestedSide = Math.ceil(Math.sqrt(totalFootprint));
      throw new Error(`[SPATIAL FAILURE] Grid (${gridWidth}x${gridHeight}) is too small for this roster. Required footprint is ~${totalFootprint} squares. Increase dimensions to at least ${suggestedSide}x${suggestedSide}.`);
    }
  }
}
