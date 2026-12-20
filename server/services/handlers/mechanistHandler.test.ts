import { mechanicalBaseline } from './mechanicalBaseline.fixture.js';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LeadMechanistHandler } from './mechanistHandler.js';
import { PipelineStep, ZodMechanistSchema } from '../../types.js';
import { MathEngine } from '../mathEngine.js';
import { buildVttMarkdown, buildObsidianMarkdown } from '../../utils/exportBuilders.js';

vi.mock('../mathEngine.js', () => ({ MathEngine: { generateTargets: vi.fn() } }));

describe('LeadMechanistHandler', () => {
  let handler: LeadMechanistHandler;
  let mockAi: any;

  const mockMcd = mechanicalBaseline().mcd;
  const mockMechanics = {
    mechanics: {
      total_roster_hp: 400,
      action_budget: { target_effective_actions: 8, reaction_budget: 1 },
      damage_per_round_target: 40,
      anchor_hp_range: { min: 200, max: 300 }
    }
  };
  const mockMathTargets = {
    sustained_dpr: 100,
    target_roster_hp: 400,
    target_action_budget: 8,
    reaction_budget: 1,
    target_anchor_hp_min: 200
  };

  beforeEach(() => {
    vi.mocked(MathEngine.generateTargets).mockReturnValue(mockMathTargets as any);
    mockAi = {
      models: {
        generateContent: vi.fn()
      }
    };
    handler = new LeadMechanistHandler(mockAi);
  });

  it('should generate a valid tactical roster matching targets', async () => {
    const mockResponse = {
      chain_of_thought_scratchpad: "Concise logic",
      actors: [
        {
          name: "Boss",
          type: "Anchor",
          hp: 250,
          ac: 16,
          dpr: 20,
          size: "Large",
          speed: 30,
          initiative_bonus: 2,
          behavior_script: "Standard",
          design_justification: "Boss",
          traits: [],
          actions: ['Strike', 'Riposte'],
          action_economy: [{ kind: 'action', uses_per_round: 3, ability_indices: [0], trigger: 'On its turn' },
            { kind: 'reaction', uses_per_round: 1, ability_indices: [1], trigger: 'After an enemy attacks' }]
        },
        {
          name: "Minion",
          type: "Brute",
          hp: 150,
          ac: 14,
          dpr: 20,
          size: "Medium",
          speed: 30,
          initiative_bonus: 0,
          behavior_script: "Charge",
          design_justification: "Meat shield",
          traits: [],
          actions: ['Strike'], action_economy: [{ kind: 'action', uses_per_round: 4, ability_indices: [0], trigger: 'On its turn' }]
        }
      ],
      section_5_actors: "Markdown roster",
      mission_stat_block: "Markdown stats",
      initiative_tracker: "Markdown tracker"
    };

    mockAi.models.generateContent.mockResolvedValue({
      text: JSON.stringify(mockResponse)
    });

    const state = {
      mcd: mockMcd as any,
      ppp: undefined,
      mechanics: mockMechanics as any,
      math_engine_targets: { ...mockMathTargets, target_roster_hp: 4000, target_action_budget: 1 } as any,
      section_4_zones_structured: {} as any
    };

    const setup = {
      gmOverrides: "",
      gmNotes: "",
      gmConcerns: ""
    };

    const result = await handler.execute(state, setup as any);

    expect(result.section_5_actors_structured).toBeDefined();
    expect(result.section_5_actors_structured?.actors).toHaveLength(2);
    expect(result.section_5_actors).toBe("Markdown roster");
    expect(result.math_engine_targets).toEqual(mockMathTargets);
  });

  it('should fail validation if total HP is significantly off target', async () => {
    const mockResponse = {
      chain_of_thought_scratchpad: "Concise logic",
      actors: [
        {
          name: "Weak Boss",
          type: "Anchor",
          hp: 50, // Way too low (Target 400)
          ac: 16,
          dpr: 20,
          size: "Large",
          speed: 30,
          initiative_bonus: 2,
          behavior_script: "Standard",
          design_justification: "Boss",
          traits: [],
          actions: []
        }
      ],
      section_5_actors: "Markdown roster",
      mission_stat_block: "Markdown stats",
      initiative_tracker: "Markdown tracker"
    };

    mockAi.models.generateContent.mockResolvedValue({
      text: JSON.stringify(mockResponse)
    });

    const state = {
      mcd: mockMcd as any,
      ppp: undefined,
      mechanics: mockMechanics as any,
      math_engine_targets: mockMathTargets as any,
      section_4_zones_structured: {} as any
    };

    const setup = { gmOverrides: "", gmNotes: "", gmConcerns: "" };

    // This should throw or fail because 50 is far from 400
    // Currently, the handler has a bug (validator vs customValidation)
    // but we expect the NEW logic to catch this.
    await expect(handler.execute(state, setup as any)).rejects.toThrow(/ROSTER HP MISMATCH/i);
  });

  it.each([
    { total_roster_hp: 4000 },
    { action_budget: { target_effective_actions: 1, reaction_budget: 1 } },
    { action_budget: { target_effective_actions: 8, reaction_budget: 9 } },
  ])('rejects caller-supplied mechanical budgets before any provider call: %j', overrides => {
    const state: any = {
      mcd: mockMcd,
      mechanics: { mechanics: { ...mockMechanics.mechanics, ...overrides } },
      math_engine_targets: { ...mockMathTargets, target_roster_hp: 4000, target_action_budget: 1 },
    };
    return expect(handler.execute(state, {} as any)).rejects.toThrow('MISMATCH')
      .then(() => expect(mockAi.models.generateContent).not.toHaveBeenCalled());
  });

  it.each([399, 401, 4000, NaN, Infinity])('rejects actor HP total %s against fresh targets', hp => {
    const state: any = { mcd: mockMcd, mechanics: mockMechanics, math_engine_targets: mockMathTargets };
    expect(() => handler['onValidate']({ actors: [{ type: 'Brute', hp, dpr: 40 }] }, state)).toThrow('ROSTER HP MISMATCH');
  });

  it('does not skip validation when mechanics or the briefing is absent', async () => {
    await expect(handler.execute({ mcd: mockMcd } as any, {} as any)).rejects.toThrow('MISMATCH');
    await expect(handler.execute({ mechanics: mockMechanics } as any, {} as any)).rejects.toThrow('MISSING MECHANICAL BASELINE');
    expect(mockAi.models.generateContent).not.toHaveBeenCalled();
  });

  const roster = (actions = 7, reactions = 1) => ({
    chain_of_thought_scratchpad: 'Synthetic allowances',
    actors: [{ name: 'Guard', type: 'Brute', hp: 400, ac: 15, dpr: 40, speed: 30,
      initiative_bonus: 0, behavior_script: 'Guard', design_justification: 'Guard',
      actions: ['Strike', 'Riposte'], traits: [],
      action_economy: [
        { kind: 'action', uses_per_round: actions, ability_indices: [0], trigger: 'On its turn' },
        { kind: 'reaction', uses_per_round: reactions, ability_indices: [1], trigger: 'After an enemy attacks' },
      ],
    }], section_5_actors: 'Roster', mission_stat_block: 'Stats', initiative_tracker: 'Tracker',
  });
  const baseline = () => ({ mcd: mockMcd, mechanics: mockMechanics } as any);

  it.each([[1, 1, 'ACTION'], [8, 1, 'ACTION'], [6, 2, 'REACTION']])(
    'rejects independent roster budgets %s actions / %s reactions', (actions, reactions, label) => {
      expect(() => handler['onValidate'](roster(Number(actions), Number(reactions)), baseline())).toThrow(`ROSTER ${label} BUDGET MISMATCH`);
    });

  it('rejects a matching HP roster with one attack and no off-turn grants', () => {
    const response = roster();
    response.actors[0].actions = ['Strike'];
    response.actors[0].action_economy = [{ kind: 'action', uses_per_round: 1, ability_indices: [0], trigger: 'On its turn' }];
    expect(() => handler['onValidate'](response, baseline())).toThrow(/ACTION BUDGET MISMATCH[\s\S]*REACTION BUDGET MISMATCH/);
  });

  it.each(['missing', 'duplicate kind', 'duplicate ability', 'missing ability', 'unbound ability', 'fractional'])('rejects %s allowance evidence', issue => {
    const response: any = roster();
    const actor = response.actors[0];
    if (issue === 'missing') delete actor.action_economy;
    if (issue === 'duplicate kind') actor.action_economy[1].kind = 'action';
    if (issue === 'duplicate ability') actor.action_economy[1].ability_indices = [0];
    if (issue === 'missing ability') actor.action_economy[1].ability_indices = [2];
    if (issue === 'unbound ability') actor.actions.push('Unbudgeted attack');
    if (issue === 'fractional') actor.action_economy[0].uses_per_round = 7.5;
    expect(() => handler['onValidate'](response, baseline())).toThrow('ROSTER ACTION ECONOMY');
  });

  it('counts alternatives once and does not count attacks inside Multiattack', () => {
    const response = roster();
    response.actors[0].actions.push('Multiattack: two strikes');
    response.actors[0].action_economy[0].ability_indices.push(2);
    expect(() => handler['onValidate'](response, baseline())).not.toThrow();
  });

  it.each(['It gains one additional action each turn.', 'It takes two reactions per round.', 'Legendary actions: 3'])('rejects prose grants outside the structured budget: %s', grant => {
    const response = roster();
    response.actors[0].traits = [grant] as never[];
    expect(() => handler['onValidate'](response, baseline())).toThrow('prose action grant');
    response.actors[0].traits = [];
    response.actors[0].actions[0] = grant;
    expect(() => handler['onValidate'](response, baseline())).toThrow('prose action grant');
  });

  it('repairs roster economy with feedback and preserves explicit grants in exports', async () => {
    vi.useFakeTimers();
    try {
      mockAi.models.generateContent.mockResolvedValueOnce({ text: JSON.stringify(roster(6, 2)) })
        .mockResolvedValueOnce({ text: JSON.stringify(roster()) });
      const generation = handler.execute(baseline(), {} as any);
      await vi.runAllTimersAsync();
      const result = await generation;
      expect(mockAi.models.generateContent.mock.calls[1][0].contents[0].parts[0].text).toContain('ROSTER REACTION BUDGET MISMATCH');
      expect(result.section_5_actors_structured?.actors[0].action_economy).toEqual(roster().actors[0].action_economy);
      expect(buildVttMarkdown(result)).toContain('reaction: 1/round');
      expect(buildObsidianMarkdown(result)).toContain('reaction: 1/round');
    } finally { vi.useRealTimers(); }
  });
});
