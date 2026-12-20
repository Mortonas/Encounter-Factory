import { BaseBotHandler } from "../baseBotHandler.js";
import { 
  FullPipelineState, 
  PipelineStep, 
  ZodMcdSchema, 
  BotContext 
} from "../../types.js";
import { terrainPolicyFor } from "../../combat/terrainPolicy.js";
import { buildPrompt } from "../../constants/prompts.js";
import { GMSetup } from "../../types.js";

export class BriefingHandler extends BaseBotHandler {
  readonly stepId = PipelineStep.BOT_0_BRIEFING;

  constructor(private ai: any) {
    super();
  }

  async execute(
    state: FullPipelineState, 
    setup: GMSetup,
    auditorFeedback?: string
  ): Promise<FullPipelineState> {
    const terrain_policy = terrainPolicyFor(setup);
    const context: BotContext & { terrain_policy: typeof terrain_policy } = {
      id: this.stepId,
      setup: { ...setup, toyList: [] },
      terrain_policy,
    };

    const prompt = buildPrompt(this.stepId, context, setup.gmOverrides, setup.gmNotes, setup.gmConcerns);
    const mcd = await this.generateWithRetry(
      this.ai,
      prompt,
      null, // No response schema for Bot 0 since it uses a complex Zod schema and potentially Flash
      ZodMcdSchema,
      { state, auditorFeedback }
    );

    return { mcd: { ...mcd, terrain_policy, premise: { ...mcd.premise, toy_list: [] } } };
  }
}
