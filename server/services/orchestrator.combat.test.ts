import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BotRegistry } from './botRegistry.js';
import { runOrchestrator, PIPELINE_SEQUENCE } from './orchestrator.js';
import { PersistenceService } from './persistenceService.js';
import { PipelineStep, type FullPipelineState } from '../types.js';
import { flowState as branchingState, flowFixture as branchingCombatFixture } from '../combat/flowFixture.js';
import { checkpoint } from '../combat/checkpoints.js';
import { SummaristHandler } from './handlers/summaristHandler.js';
import { mapEncounterResult } from '../../src/utils/encounterResult.js';
import { generateStandaloneHtml } from './htmlEngine.js';

vi.mock('./persistenceService.js', () => ({ PersistenceService: { exportEncounter: vi.fn().mockResolvedValue(undefined), updateJobStatus: vi.fn().mockResolvedValue(undefined) } }));
beforeEach(() => { BotRegistry.clear(); vi.clearAllMocks(); });

function registerPipeline(rejectAudit = false) {
  const fixture = branchingState();
  const seen: string[] = [];
  for (const step of PIPELINE_SEQUENCE) BotRegistry.register(step.id, { stepId: step.id, execute: vi.fn(async (state: FullPipelineState) => {
    seen.push(step.id);
    switch (step.id) {
      case PipelineStep.BOT_0_BRIEFING: return { ...state, mcd: fixture.mcd };
      case PipelineStep.COMBAT_FLOW_DRAFT: return { ...state, combat_flow_draft: branchingCombatFixture() };
      case PipelineStep.BOT_3_MECHANIST:
        expect(state.combat_flow_draft).toBeDefined(); return { ...state, section_5_actors_structured: fixture.section_5_actors_structured };
      case PipelineStep.BOT_2_CARTOGRAPHER: return { ...state, section_4_zones_structured: fixture.section_4_zones_structured };
      case PipelineStep.COMBAT_FLOW_RECONCILE: return { ...state, combat_plan: fixture.combat_plan };
      case PipelineStep.BOT_5_AUDITOR: return { ...state, auditor_report: { validation_passed: !rejectAudit, validation_report: { conflict_notes: 'Timing contradiction' } } as any };
      case PipelineStep.BOT_9_SUMMARIST: return new SummaristHandler(null).execute(state, {} as any);
      case PipelineStep.BOT_8_PUBLISHER: return { ...state, publisher_output: '<!-- TACTICAL BRIEFING START -->Kill Clock: 2–4 rounds<!-- TACTICAL BRIEFING END --><h1>Gate</h1><!-- MECHANICAL APPENDIX START -->Anchor EHP: 100<!-- MECHANICAL APPENDIX END -->', section_7_8_publisher: { chain_of_thought_scratchpad: '', semantic_markdown: '<h1>Gate</h1>', vtt_section: '' } };
      case PipelineStep.BOT_10_STYLIST: return { ...state, section_9_10_stylist: { chain_of_thought_scratchpad: '', styled_output: '<h1>Styled gate</h1>' } };
      default: return state;
    }
  }) } as any);
  return seen;
}

describe('combat-flow orchestration', () => {
  it('publishes the same authoritative cards after both publisher and stylist', async () => {
    const seen = registerPipeline();
    const result = await runOrchestrator({} as any, 0, {}, vi.fn(), 'fixture');
    expect(seen).toEqual(PIPELINE_SEQUENCE.map(s => s.id));
    expect(result.publisher_output).toContain('Cancel pending when Captain cannot act');
    expect(result.styled_output).toContain('Cancel pending when Captain cannot act');
    expect(result.styled_output).toContain('End combat immediately');
    expect(result.styled_output).not.toContain('flowchart TD');
    expect(result.pipeline_checkpoint?.next_step).toBe('done');
    expect(PersistenceService.exportEncounter).toHaveBeenCalledTimes(2);
  });
  it('retains deterministic GM sections after styling in results, archives and both HTML export paths', async () => {
    registerPipeline();
    const result = await runOrchestrator({} as any, 0, {}, vi.fn(), 'fixture');
    const live = mapEncounterResult(result).htmlContent;
    const archive = mapEncounterResult(structuredClone(result)).htmlContent;
    const standalone = await generateStandaloneHtml(result.styled_output!, 'fixture', '', result);
    const savedExports = vi.mocked(PersistenceService.exportEncounter).mock.calls.map(call => call[1]);
    for (const content of [result.publisher_output!, result.styled_output!, live, archive, standalone, ...savedExports]) {
      expect(content).toContain('Kill Clock: 2–4 rounds');
      expect(content).toContain('Anchor EHP: 100');
      expect(content.match(/Kill Clock: 2–4 rounds/g)).toHaveLength(1);
    }
    expect(live).toContain('Styled gate');
  });
  it('never publishes after the final failed audit and cannot reset the repair budget by restarting', async () => {
    const seen = registerPipeline(true); let saved: FullPipelineState = {};
    await expect(runOrchestrator({} as any, 0, {}, vi.fn(), 'fixture', async (_index, state) => { saved = structuredClone(state); })).rejects.toThrow('Final audit rejected');
    expect(seen.filter(s => s === PipelineStep.BOT_5_AUDITOR)).toHaveLength(2);
    expect(seen).not.toContain(PipelineStep.BOT_8_PUBLISHER);
    expect(PersistenceService.exportEncounter).not.toHaveBeenCalled();
    expect(saved.pipeline_checkpoint?.audit_attempts).toBe(2);
    await expect(runOrchestrator({} as any, 0, saved, vi.fn(), 'fixture')).rejects.toThrow('Repair budget exhausted');
  });
  it('checkpoints flow generation consumption before the provider attempt', async () => {
    registerPipeline();
    const calls: number[] = [];
    BotRegistry.register(PipelineStep.COMBAT_FLOW_DRAFT, { stepId: PipelineStep.COMBAT_FLOW_DRAFT, execute: async (state, _setup, _feedback, execution) => {
      await execution?.beforeAttempt?.();
      expect(calls).toEqual([1]);
      return { ...state, combat_flow_draft: branchingCombatFixture() };
    } } as any);
    await runOrchestrator({} as any, 0, {}, vi.fn(), 'fixture', async (_index, state) => {
      const meta = checkpoint(state);
      if (meta.next_step === PipelineStep.COMBAT_FLOW_DRAFT && Object.keys(meta.generation_attempts).length) calls.push(Object.values(meta.generation_attempts)[0]);
    });
    expect(calls).toContain(1);
  });
});
