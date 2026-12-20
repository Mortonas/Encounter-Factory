import { describe, expect, it, vi } from 'vitest';
import { marked } from 'marked';
import { buildPrompt } from '../../constants/prompts.js';
import { BriefingHandler } from './briefingHandler.js';
import { CartographerHandler } from './cartographerHandler.js';
import { CombatFlowHandler } from './combatFlowHandler.js';
import { AuditorHandler } from './auditorHandler.js';
import { PublisherHandler } from './publisherHandler.js';
import { MathEngine } from '../mathEngine.js';
import { checkpoint, inputFingerprint, resumeEncounter, validOutput } from '../../combat/checkpoints.js';
import { defaultNewTerrainBrief } from '../../combat/terrainPolicy.js';
import { always, command, flowFixture, flowState } from '../../combat/flowFixture.js';
import { composeStyledEncounter } from '../../combat/presentation.js';
import { buildObsidianMarkdown, buildVttMarkdown } from '../../utils/exportBuilders.js';
import { sanitizeHtml } from '../../../src/utils/sanitizeHtml.js';
import { buildSetupAudit, SetupAuditSchema } from '../../combat/setupAudit.js';
import { renderTerrainHtml, renderTerrainMarkdown } from '../../combat/terrainPresentation.js';
import { PipelineStep, ZodMcdSchema, ZodAxisSchema, ZodActorPhaseSchema, ZodAuditorSchema, type FullPipelineState, type GMSetup, type Job } from '../../types.js';

const newSetup = {
  sessionName: 'Courtyard rescue', setting: 'Courtyard', tone: 'Heroic', targetExperience: 'Heroic', partyArchetype: 'Balanced Group',
  difficulty: 'Hard', encounterStructure: 'Skirmish', objective: 'Rescue', oneFightDay: false, pcs: [], allies: [], enemies: [],
  socialOut: false, targetRounds: 1, encounterCount: 1, entryCondition: 'fresh', targetOutcome: 'heavy_tax', letDiceFall: false,
  allowExtraMinions: true, combatStyle: 'Standard Brawl', failureConsequence: 'narrative_setback', inspirationVelocity: 'low',
  toyList: [], primaryMaterial: 'Stone', licensingMode: 'None', exportPriority: 'Standard',
  generateTerrainSuggestions: false, existingBattlefieldNotes: '',
} satisfies GMSetup;

const notes = `Keep the existing footbridge.\nDo not block the eastern exit; it's for A & B.`;
const mcd = ZodMcdSchema.parse({
  chain_of_thought_scratchpad: '',
  premise: { setting: 'Courtyard', target_rounds: 1, tone: 'Heroic', one_fight_day: false,
    encounter_structure: 'Skirmish', is_boss_fight: false, pipeline_mode: 'Precision', toy_list: ['Cliffside'] },
  party: { size: 4, avg_level: 5, tier: 2, classes: [], avg_ac: 15, avg_hp_per_pc: 40, avg_hp_pool: 160,
    avg_dpr: 20, high_threat_pcs: [], weapon_masteries: [], strengths: [], vulnerabilities: [], resource_state: 'Fresh',
    rest_frequency: 'Mixed', is_dpr_estimated: true, is_ac_estimated: true, is_hp_estimated: true },
  parameters: { target_difficulty: 'Hard', pc_objective: 'Rescue', social_out_required: false,
    entry_condition: 'fresh', target_outcome: 'heavy_tax' },
  flags: {},
});

const suggestion = {
  name: 'Loose gravel',
  purpose: 'Slow an approach.',
  placement: 'Choose a side approach away from the eastern exit.',
  setup_check: 'Leave a clear route to the objective.',
  mechanics: {
    trigger: 'First creature runs over the patch.',
    cost: 'No action. Applies during movement.',
    tell: 'Visible loose gravel.',
    timing: 'When entering the patch.',
    resolution: 'DC 12 Dexterity saving throw.',
    damage: 'None.',
    success: 'Continue moving.',
    failure: 'Movement ends.',
    limit: 'Once per encounter.',
  },
};

const auditResponse = {
  chain_of_thought_scratchpad: '', section_2_gm_summary: '', section_10_design_notes: '',
  final_compiled_markdown: '', validation_passed: true,
  validation_report: { nova_proof_status: 'Pass', checklist: '', ally_weight_audit: '',
    lethality_ratio_check: '', narrative_consistency: '', terrain_review: 'Review each use in its own context.' },
};

describe('Batch 4 truthful audit evidence', () => {
  it.each(['<script>Unknown T-999</script>', 'T-01 / T-999'])('keeps ambiguous/unknown blueprints unscored: %s', name => {
    const state: FullPipelineState = { mcd: { ...mcd, terrain_policy: {
      generateSuggestions: true, existingBattlefieldNotes: '',
    } }, section_4_zones_structured: { chain_of_thought_scratchpad: '', axes: [],
      section_4_zones: '', section_6_timeline: '', suggestions: [{ ...suggestion, name }] } };
    const audit = buildSetupAudit(state);
    expect(audit.entries[0]).toMatchObject({ registry_heuristic: null,
      mechanical_completeness: 'fields_present', counterplay: 'requires_review', physical_feasibility: 'requires_gm_setup' });
    expect(SetupAuditSchema.safeParse({ ...audit, entries: [{ ...audit.entries[0], physical_feasibility: 'verified' }] }).success).toBe(false);
    state.auditor_report = ZodAuditorSchema.parse({ ...auditResponse, validation_report: { ...auditResponse.validation_report, setup_audit: audit } });
    expect(renderTerrainHtml(state)).not.toContain('<script>');
    expect(renderTerrainMarkdown(state)).toContain('Requires GM setup');
  });

  it('preserves conjunctions, negation and event-state guards in cancellation checklists', () => {
    const state = flowState();
    state.combat_plan.events[0].cancellations = [{ scope: 'cancel_pending', reason: 'The attempt is stopped.', when: {
      facts: [{ fact: 'chain_secured', equals: true }, { fact: 'escape_blocked', equals: false }],
      events: [{ event: 'cut_chain', status: 'pending' }],
    } }];
    const outcome = buildSetupAudit(state).entries.find(item => item.kind === 'event')?.checklist.outcome;
    expect(outcome).toContain('cancel_pending: Players secure the chain; Not (River escape route is blocked); Cut the gate chain: pending. The attempt is stopped.');
  });

  it.each([
    { trigger: 'Cold damage', effect: ' ', expected: 'requires_review' },
    { trigger: ' ', effect: 'Armor cracks', expected: 'requires_review' },
    { trigger: ' ', effect: ' ', expected: 'not_described' },
  ])('requires review for partial phase counterplay: %j', ({ trigger, effect, expected }) => {
    const state = flowState();
    const actor = state.section_5_actors_structured?.actors[0];
    if (!actor) throw new Error('Missing actor fixture');
    actor.phases = [ZodActorPhaseSchema.parse({ phase_id: 'bloodied', trigger: { type: 'HP_THRESHOLD', value: 0.5 },
      hp_pool_behavior: 'CONTINUOUS', state_overrides: {}, narrative_beat: 'Glowing armor',
      counter_play: { trigger, effect }, environment_shift: null })];
    expect(buildSetupAudit(state).entries.find(item => item.kind === 'phase')?.counterplay).toBe(expected);
  });

  it('asks for all 24 audit constraints in the structured checklist field', () => {
    const prompt = buildPrompt('BOT_5_AUDITOR', { terrain_policy: { generateSuggestions: false, existingBattlefieldNotes: '' } });
    expect(prompt).toContain('validation_report.checklist');
    expect(prompt).toContain('exactly 24 items');
    expect(prompt).not.toMatch(/22 items|22-item|22 metrics|22 ENGINEERING/);
    const template = JSON.parse(prompt.split('TEMPLATE: ')[1].split('\n')[0]);
    expect(template.validation_report.checklist).toBe('string');
  });

  it('separates identical registry scores from different authored costs, exposure and payoff', async () => {
    const axis = ZodAxisSchema.parse({ name: 'T-01 Pillar', type: 'Hazard', appearance: 'Pillar',
      current_state: 'Ready', telegraph: 'Leaning stone', tactical_clue: 'Cracked base',
      interaction_trigger: 'Push the pillar', state_change: 'Pillar falls',
      automatic_trigger: { type: 'Tick Rate (Init 20)', details: 'Falls at next initiative 20' },
      manual_lever: { action_type: 'Utilize', dc: 12, effect: '2d6 bludgeoning to creatures beneath it' },
      failing_forward_rider: 'On failure the user falls prone', force_multiplier_value: 'One target',
      social_out_trigger: false, choice_mandate: 'Cross the exposed approach',
    });
    const state: FullPipelineState = { mcd, section_4_zones_structured: {
      chain_of_thought_scratchpad: '', section_4_zones: '', section_6_timeline: '',
      axes: [axis, { ...axis, name: 'T-01 Reusable pillar', once_per_encounter: false,
        choice_mandate: 'Operate from cover', manual_lever: { ...axis.manual_lever, action_type: 'Magic', dc: 18 } }],
    } };
    const ai = provider(auditResponse);
    const result = await new AuditorHandler(ai).execute(state, newSetup);
    expect(result.auditor_report).toMatchObject({ validation_report: { setup_audit: {
      entries: [
        { registry_heuristic: { blueprint_id: 'T-01', value: 2 }, contextual_review: { repeatability: 'Once per encounter', exposure: 'Cross the exposed approach' } },
        { registry_heuristic: { blueprint_id: 'T-01', value: 2 }, contextual_review: { repeatability: 'Repeatable; verify trigger and resource limits', exposure: 'Operate from cover' } },
      ],
    } } });
    const prompt = ai.models.generateContent.mock.calls[0]?.[0].contents[0].parts[0].text ?? '';
    expect(prompt).not.toContain('pass_3x_rule');
    expect(prompt).toContain('No universal multiplier');
    expect(prompt).toContain('DC 18');
  });

  it.each([false, true])('reports GM terrain separately from disabled suggestions (notes=%s)', async hasNotes => {
    const state: FullPipelineState = { mcd: { ...mcd, terrain_policy: {
      generateSuggestions: false, existingBattlefieldNotes: hasNotes ? notes : '',
    } }, section_4_zones_structured: { chain_of_thought_scratchpad: '', axes: [],
      section_4_zones: '', section_6_timeline: '', suggestions: [suggestion] } };
    const result = await new AuditorHandler(provider(auditResponse)).execute(state, newSetup);
    expect(result.auditor_report).toMatchObject({ validation_report: { setup_audit: {
      generated_terrain: 'not_applicable', supplied_terrain: hasNotes ? 'requires_review' : 'not_applicable',
      entries: hasNotes ? [expect.objectContaining({ kind: 'supplied_terrain', physical_feasibility: 'requires_gm_setup' })] : [],
    } } });
  });

  it('does not turn a damage keyword into a mechanically complete or feasible counter', async () => {
    const state = flowState();
    const actor = state.section_5_actors_structured?.actors[0];
    if (!actor) throw new Error('Missing actor fixture');
    actor.phases = [ZodActorPhaseSchema.parse({ phase_id: 'bloodied', trigger: { type: 'HP_THRESHOLD', value: 0.5 },
      hp_pool_behavior: 'CONTINUOUS', state_overrides: {}, narrative_beat: 'Glowing armor',
      counter_play: { trigger: 'Cold damage', effect: 'Armor cracks', ehp_offset: 0.1 }, environment_shift: null })];
    const result = await new AuditorHandler(provider(auditResponse)).execute(state, newSetup);
    expect(result.auditor_report).toMatchObject({ validation_report: { setup_audit: { entries: expect.arrayContaining([
      expect.objectContaining({ kind: 'phase', counterplay: 'described', mechanical_completeness: 'requires_review',
        physical_feasibility: 'requires_gm_setup', checklist: expect.objectContaining({
          responder: expect.stringContaining('GM'), action_resource_cost: expect.stringContaining('not specified'),
        }) }),
      expect.objectContaining({ kind: 'event', physical_feasibility: 'requires_gm_setup', checklist: {
        cue: expect.stringContaining('axe'), responder: expect.any(String), movement_requirement: expect.any(String),
        action_resource_cost: expect.any(String), deadline: expect.stringContaining('next_actor_turn'), outcome: expect.stringContaining('cancel_pending'),
      } }),
    ]) } } });
    expect(ZodAuditorSchema.safeParse(result.auditor_report).success).toBe(true);
    for (const output of [renderTerrainHtml(result), renderTerrainMarkdown(result), buildVttMarkdown(result), buildObsidianMarkdown(result)]) {
      expect(output).toContain('Cold damage');
      expect(output).toContain('Requires GM setup');
      expect(marked.parse(output, { async: false })).toContain('next_actor_turn');
      expect(marked.parse(output, { async: false })).toContain('cancel_pending');
    }
  });
});

function provider(response: unknown) {
  return { models: { generateContent: vi.fn<(request: { contents: { parts: { text: string }[] }[] }) => Promise<{ text: string }>>().mockResolvedValue({ text: typeof response === 'string' ? response : JSON.stringify(response) }) } };
}

function basePlan() {
  const { bindings: _bindings, ...plan } = flowFixture();
  const node = plan.rounds[0].primary;
  return {
    ...plan, opening: 'The guard stands watch.', enemy_objective: 'Hold the prisoner.',
    starting_positions: 'GM places Captain and Guard near the prisoner.',
    observations: [{ id: 'rescued', description: 'The prisoner is rescued' }],
    rounds: [{ round: 1, overrides: [], primary: {
      ...node, goal: 'Hold the prisoner.', directive: 'Dodge to hold position.',
      commands: [command('captain_dodge')], fallback_commands: [command('defend', 'Dodge', 90)],
      initiates: [], terrain: [], objectives: [], transitions: [{ condition: 'Still contested', target: 'continuing_combat' }],
    } }],
    objectives: [], events: [], terminals: [{ id: 'victory', condition: 'The prisoner is rescued', when: {
      ...always(), facts: [{ fact: 'rescued', equals: true }],
    }, outcome: 'End the fight.' }],
    continuing_combat: 'Guard the prisoner.', continuing_commands: [command('continue_dodge')],
  };
}

describe('Batch 3 terrain mode', () => {
  it.each([
    { generateTerrainSuggestions: false, existingBattlefieldNotes: '' },
    { generateTerrainSuggestions: false, existingBattlefieldNotes: notes },
    { generateTerrainSuggestions: true, existingBattlefieldNotes: notes },
  ])('keeps base rules and exports consistent with preferences %j', async preferences => {
    const setup = { ...newSetup, ...preferences, toyList: ['Cliffside'] };
    const briefingAi = provider({ ...mcd, terrain_policy: { generateSuggestions: !setup.generateTerrainSuggestions,
      existingBattlefieldNotes: 'Model invention' } });
    const briefing = await new BriefingHandler(briefingAi).execute({}, setup);
    expect(briefing.mcd?.terrain_policy).toEqual({
      generateSuggestions: setup.generateTerrainSuggestions, existingBattlefieldNotes: setup.existingBattlefieldNotes,
    });
    expect(briefing.mcd?.premise.toy_list).toEqual([]);
    const briefingPrompt = briefingAi.models.generateContent.mock.calls[0]?.[0].contents[0].parts[0].text;
    expect(briefingPrompt).toContain('BATTLEFIELD POLICY');
    expect(briefingPrompt).toContain(JSON.stringify(setup.existingBattlefieldNotes));
    if (!briefing.mcd) throw new Error('Expected validated MCD.');
    const targets = MathEngine.generateTargets({ ...briefing.mcd, premise: { ...briefing.mcd.premise, toy_list: ['Cliffside'] } });
    expect(targets).toEqual(MathEngine.generateTargets(briefing.mcd));
    expect(targets.stability_requirement).toBe(false);

    let state: FullPipelineState = { ...briefing, math_engine_targets: targets, section_5_actors_structured: flowState().section_5_actors_structured };
    const mapAi = provider({ chain_of_thought_scratchpad: '', suggestions: [suggestion] });
    state = { ...state, ...await new CartographerHandler(mapAi).execute(state, setup) };
    expect(mapAi.models.generateContent).toHaveBeenCalledTimes(setup.generateTerrainSuggestions ? 1 : 0);
    expect(validOutput(state, 'BOT_2_CARTOGRAPHER')).toBe(true);
    expect(state.section_4_zones_structured?.axes).toEqual([]);
    expect(state.section_4_zones_structured?.grid_dimensions).toBeUndefined();

    const flowAi = provider({ chain_of_thought_scratchpad: '', plan: basePlan() });
    for (const id of [PipelineStep.COMBAT_FLOW_DRAFT, PipelineStep.COMBAT_FLOW_RECONCILE] as const) {
      state = await new CombatFlowHandler(flowAi, id).execute(state, setup);
    }
    expect(state.combat_plan).toMatchObject({ bindings: [], events: [] });
    expect(flowAi.models.generateContent.mock.calls.every(([request]) =>
      !request.contents[0].parts[0].text.includes(suggestion.name))).toBe(true);

    const auditAi = provider({
      chain_of_thought_scratchpad: '', section_2_gm_summary: '', section_10_design_notes: '',
      final_compiled_markdown: '', validation_passed: true,
      validation_report: { nova_proof_status: 'Pass', checklist: '', ally_weight_audit: '', lethality_ratio_check: '',
        narrative_consistency: '', terrain_review: 'The bridge needs a clear approach.' },
    });
    state = await new AuditorHandler(auditAi).execute(state, setup);
    expect(state.auditor_report?.validation_report.terrain_review).toBe('The bridge needs a clear approach.');
    const applicability = state.auditor_report?.validation_report.terrain_applicability;
    expect(applicability).toMatch(setup.generateTerrainSuggestions ? /requires GM setup/ : /not applicable/i);
    if (setup.existingBattlefieldNotes) expect(applicability).toContain('GM-supplied notes apply.');
    expect(auditAi.models.generateContent.mock.calls[0]?.[0].contents[0].parts[0].text)
      .not.toContain('"toy_efficiency_audit":');
    const publisherAi = provider('[SCRATCHPAD]Prepared[/SCRATCHPAD]\n[SEMANTIC_HTML]<h1>Courtyard</h1>[/SEMANTIC_HTML]\n[TACTICAL_BRIEFING_MARKDOWN]Briefing[/TACTICAL_BRIEFING_MARKDOWN]\n[VTT_MARKDOWN]Actor instructions[/VTT_MARKDOWN]');
    state = await new PublisherHandler(publisherAi).execute(state, setup);
    const html = state.publisher_output ?? '';
    const styled = composeStyledEncounter('<article>Courtyard</article>', html, state.combat_plan);
    const vtt = buildVttMarkdown(state);
    const obsidian = buildObsidianMarkdown(state);
    for (const output of [html, sanitizeHtml(styled), vtt, obsidian, state.vtt_section ?? '', state.section_7_8_publisher?.vtt_section ?? '']) {
      expect(output).toContain('Terrain and counterplay evidence');
      expect(output).toContain('Physical feasibility requires GM setup');
      expect(output.includes('Keep the existing footbridge.')).toBe(Boolean(preferences.existingBattlefieldNotes));
      expect(output.includes(suggestion.name)).toBe(setup.generateTerrainSuggestions);
      expect(output).not.toContain('Cliffside');
      if (setup.generateTerrainSuggestions) expect(output).toContain('DC 12 Dexterity saving throw.');
    }
    if (setup.existingBattlefieldNotes) {
      expect(vtt).toContain("it's for A & B.");
      expect(obsidian).toContain("it's for A & B.");
    }
  });

  it('rejects structured terrain dependencies during draft even when suggestions are enabled', async () => {
    const setup = { ...newSetup, generateTerrainSuggestions: true };
    const plan = basePlan();
    plan.rounds[0].primary.terrain.push('Loose gravel');
    const ai = provider({ chain_of_thought_scratchpad: '', plan });
    const state = { mcd: { ...mcd, terrain_policy: { generateSuggestions: true, existingBattlefieldNotes: '' } } };
    await expect(new CombatFlowHandler(ai, PipelineStep.COMBAT_FLOW_DRAFT).execute(state, setup))
      .rejects.toThrow(/without generated terrain/);
  });

  it('defaults new intake off but resolves absent legacy intent on', async () => {
    const legacy: GMSetup = { ...newSetup };
    delete legacy.generateTerrainSuggestions;
    delete legacy.existingBattlefieldNotes;
    expect(defaultNewTerrainBrief(legacy)).toMatchObject({
      generateTerrainSuggestions: false, existingBattlefieldNotes: '',
    });
    const briefing = await new BriefingHandler(provider(mcd)).execute({}, legacy);
    expect(briefing.mcd?.terrain_policy).toEqual({ generateSuggestions: true, existingBattlefieldNotes: '' });
  });

  it('keeps matching briefing checkpoints and invalidates changes to notes or mode without resetting budgets', async () => {
    const setup = { ...newSetup, existingBattlefieldNotes: notes };
    const state = await new BriefingHandler(provider(mcd)).execute({}, setup);
    const meta = checkpoint(state);
    meta.inputs.BOT_0_BRIEFING = inputFingerprint(state, 0);
    meta.next_step = 'BOT_6_PROFILER';
    meta.audit_attempts = 1;
    meta.generation_attempts['COMBAT_FLOW_DRAFT:old-fingerprint:1'] = 2;
    const job: Job = { id: 'fixture', type: 'encounter', status: 'interrupted', createdAt: 0, updatedAt: 0,
      setup, events: [], finalState: state, pipelineVersion: meta.version };
    expect(resumeEncounter(job)).toBe(1);
    for (const nextSetup of [{ ...setup, existingBattlefieldNotes: '' }, { ...setup, generateTerrainSuggestions: true }]) {
      const changed = structuredClone(job);
      changed.setup = nextSetup;
      expect(resumeEncounter(changed)).toBe(0);
      expect(changed.finalState?.mcd).toBeUndefined();
      expect(changed.finalState?.pipeline_checkpoint?.audit_attempts).toBe(1);
      expect(changed.finalState?.pipeline_checkpoint?.generation_attempts['contract-upgrade:COMBAT_FLOW_DRAFT:1']).toBe(2);
    }
  });
});
