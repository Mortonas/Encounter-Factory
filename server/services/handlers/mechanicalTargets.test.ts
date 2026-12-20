import { describe, expect, it } from 'vitest';
import { mechanicalBaseline } from './mechanicalBaseline.fixture.js';
import { hydrateMechanicalBaseline, validateMechanicalBudgets } from './mechanicalTargets.js';
import { MathEngine } from '../mathEngine.js';
import { BalanceHandler } from './balanceHandler.js';
import { LeadMechanistHandler } from './mechanistHandler.js';

describe('real MathEngine baseline hydration', () => {
  it.each([
    ['avg_dpr', undefined], ['avg_dpr', null], ['avg_dpr', 'bad'],
    ['avg_dpr', '25'], ['size', 4.4], ['size', '4'], ['size', null],
  ])('hydrates %s=%s before deterministic validation without mutating inputs', (key, value) => {
    const state = mechanicalBaseline();
    const raw = { ...state, mcd: { ...state.mcd, party: { ...state.mcd.party, [key]: value } } };
    const baseline = hydrateMechanicalBaseline(raw as typeof state);
    const targets = MathEngine.generateTargets(baseline.mcd, baseline.ppp?.power_profile);
    const mechanics = { total_roster_hp: targets.target_roster_hp,
      action_budget: { target_effective_actions: targets.target_action_budget, reaction_budget: targets.reaction_budget } };
    expect(validateMechanicalBudgets(mechanics as never, raw as typeof state)).toEqual(targets);
    expect(raw.mcd.party[key as keyof typeof raw.mcd.party]).toBe(value);
  });

  it.each([['avg_dpr', undefined], ['size', 4.4]])('rejects budgets computed from unhydrated %s in both handlers', async (key, value) => {
    const state = mechanicalBaseline();
    const raw = { ...state, mcd: { ...state.mcd, party: { ...state.mcd.party, [key]: value } } };
    const wrong = MathEngine.generateTargets(raw.mcd as typeof state.mcd, raw.ppp.power_profile);
    const mechanics = { mechanics: { total_roster_hp: wrong.target_roster_hp,
      action_budget: { target_effective_actions: wrong.target_action_budget, reaction_budget: wrong.reaction_budget } } };
    expect(() => new BalanceHandler({})['onValidate'](mechanics, raw as typeof state)).toThrow('MISMATCH');
    await expect(new LeadMechanistHandler({}).execute({ ...raw, mechanics } as never, {} as never)).rejects.toThrow('MISMATCH');
  });

  it('rejects structurally malformed briefing/profile before calling a provider', async () => {
    for (const state of [{ ...mechanicalBaseline(), ppp: {} }, { ...mechanicalBaseline(), mcd: { party: {} } }]) {
      await expect(new BalanceHandler({}).execute(state as never, {} as never)).rejects.toThrow();
      await expect(new LeadMechanistHandler({}).execute(state as never, {} as never)).rejects.toThrow();
    }
  });
});
