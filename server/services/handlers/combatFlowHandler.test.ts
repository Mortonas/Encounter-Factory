import { describe, expect, it, vi } from 'vitest';
import { CombatFlowHandler } from './combatFlowHandler.js';
import { SummaristHandler } from './summaristHandler.js';
import { AuditorHandler } from './auditorHandler.js';
import { PipelineStep } from '../../types.js';
import { flowFixture as branchingCombatFixture, flowState as branchingState } from '../../combat/flowFixture.js';
import { checkpoint, inputFingerprint } from '../../combat/checkpoints.js';
import { PIPELINE_DEFINITION } from '../../pipelineDefinition.js';

describe('combat flow generation and deterministic cards', () => {
  const response = (plan = branchingCombatFixture()) => {
    const { bindings: _bindings, ...generated } = plan;
    return { text: JSON.stringify({ chain_of_thought_scratchpad: 'Flow prepared.', plan: generated }) };
  };
  const setup: any = { gmOverrides: 'Keep the prisoner alive.' };
  it('drafts schema-strict JSON with briefing/math and explicit schema guidance', async () => {
    const state = branchingState(); delete state.combat_plan;
    const ai = { models: { generateContent: vi.fn().mockResolvedValue(response()) } };
    const handler = new CombatFlowHandler(ai, PipelineStep.COMBAT_FLOW_DRAFT);
    const next = await handler.execute(state, setup);
    expect(next.combat_flow_draft).toEqual(branchingCombatFixture());
    expect(next).not.toHaveProperty('chain_of_thought_scratchpad');
    const call = ai.models.generateContent.mock.calls[0][0];
    expect(call.contents[0].parts[0].text).toContain('Keep the prisoner alive.');
    expect(call.config.responseSchema.properties.plan).toBeDefined();
    expect(call.config.zodSchema).toBeDefined();
  });
  it('returns actionable binding feedback and stops after exactly three attempts', async () => {
    vi.useFakeTimers();
    try {
      const state = branchingState(); const invalid = branchingCombatFixture(); invalid.rounds[0].primary.commands[0].actor = 'Missing';
      const ai = { models: { generateContent: vi.fn().mockResolvedValue(response(invalid)) } };
      const beforeAttempt = vi.fn().mockResolvedValue(undefined);
      const handler = new CombatFlowHandler(ai, PipelineStep.COMBAT_FLOW_RECONCILE);
      const result = expect(handler.execute(state, setup, undefined, { beforeAttempt })).rejects.toThrow('unknown actor Missing');
      await vi.runAllTimersAsync(); await result;
      expect(ai.models.generateContent).toHaveBeenCalledTimes(3);
      expect(beforeAttempt).toHaveBeenCalledTimes(3);
      expect(ai.models.generateContent.mock.calls[1][0].contents[0].parts[0].text).toContain('unknown actor Missing');
    } finally { vi.useRealTimers(); }
  });
  it('asks for compactness repairs but accepts a valid verbose final plan with warnings', async () => {
    vi.useFakeTimers();
    try {
      const state = branchingState(); const verbose = branchingCombatFixture();
      verbose.rounds[0].primary.directive = 'Maintain a defensive position. '.repeat(30);
      const ai = { models: { generateContent: vi.fn().mockResolvedValue(response(verbose)) } };
      const handler = new CombatFlowHandler(ai, PipelineStep.COMBAT_FLOW_RECONCILE);
      const promise = handler.execute(state, setup);
      await vi.runAllTimersAsync(); const result = await promise;
      expect(ai.models.generateContent).toHaveBeenCalledTimes(3);
      expect(ai.models.generateContent.mock.calls[1][0].contents[0].parts[0].text).toContain('Compress the valid plan');
      expect(result.combat_flow_warnings?.length).toBeGreaterThan(0);
      expect(result.combat_plan).toMatchObject({ version: 2, events: state.combat_plan.events });
    } finally { vi.useRealTimers(); }
  });
  it('never resets a persisted exhausted generation budget on restart', async () => {
    const state = branchingState(); const meta = checkpoint(state);
    const id = PipelineStep.COMBAT_FLOW_RECONCILE;
    meta.generation_attempts[`${id}:${inputFingerprint(state, PIPELINE_DEFINITION.findIndex(s => s.id === id))}:0`] = 3;
    const ai = { models: { generateContent: vi.fn() } };
    await expect(new CombatFlowHandler(ai, id).execute(state, setup)).rejects.toThrow('Maximum attempts');
    expect(ai.models.generateContent).not.toHaveBeenCalled();
  });
  it('preserves exhausted attempts carried from an unfinished version-one contract', async () => {
    const state = branchingState(); checkpoint(state).generation_attempts['contract-upgrade:COMBAT_FLOW_RECONCILE:0'] = 3;
    const ai = { models: { generateContent: vi.fn() } };
    await expect(new CombatFlowHandler(ai, PipelineStep.COMBAT_FLOW_RECONCILE).execute(state, setup)).rejects.toThrow('Maximum attempts');
    expect(ai.models.generateContent).not.toHaveBeenCalled();
  });
  it('renders the run sheet without another AI call', async () => {
    const ai = { models: { generateContent: vi.fn() } };
    const result = await new SummaristHandler(ai).execute(branchingState(), setup);
    expect(ai.models.generateContent).not.toHaveBeenCalled();
    expect(result.section_10_tactical_summary?.tactical_summary_markdown).toContain('Event rules and manual records');
  });
  it('gives the auditor the actual narrative as well as the flow to detect conflicting instructions', async () => {
    const state = branchingState();
    (state.section_4_zones_structured!.axes[0] as any).appearance = 'Gate';
    state.section_1_3_8_narrative = { section_1_cover: 'Prisoner crosses the gate before the captain acts.' } as any;
    const ai = { models: { generateContent: vi.fn().mockResolvedValue({ text: JSON.stringify({
      chain_of_thought_scratchpad: 'Audit complete.', section_2_gm_summary: '', section_10_design_notes: '', final_compiled_markdown: '', validation_passed: true,
      validation_report: { nova_proof_status: 'Pass', checklist: '', ally_weight_audit: '', lethality_ratio_check: '', narrative_consistency: '' },
    }) }) } };
    await new AuditorHandler(ai).execute(state, setup);
    const prompt = ai.models.generateContent.mock.calls[0][0].contents[0].parts[0].text;
    expect(prompt).toContain('Prisoner crosses the gate before the captain acts.');
    expect(prompt).toContain('combat_plan');
    expect(prompt).toContain('cancellation');
  });
  it('does not mutate reconciled terrain or its completed dependency fingerprint during audit', async () => {
    const state = branchingState();
    (state.section_4_zones_structured!.axes[0] as any).appearance = 'T-01 gate: 2.0x PC DPR';
    const fingerprint = inputFingerprint(state, 6);
    const terrain = structuredClone(state.section_4_zones_structured);
    const ai = { models: { generateContent: vi.fn().mockResolvedValue({ text: JSON.stringify({
      chain_of_thought_scratchpad: 'Audit complete.', section_2_gm_summary: '', section_10_design_notes: '', final_compiled_markdown: '', validation_passed: true,
      validation_report: { nova_proof_status: 'Pass', checklist: '', ally_weight_audit: '', lethality_ratio_check: '', narrative_consistency: '' },
    }) }) } };
    const result = await new AuditorHandler(ai).execute(state, setup);
    expect(inputFingerprint(result, 6)).toBe(fingerprint);
    expect(result.section_4_zones_structured).toEqual(terrain);
    expect(state.section_4_zones_structured).toEqual(terrain);
  });
});
