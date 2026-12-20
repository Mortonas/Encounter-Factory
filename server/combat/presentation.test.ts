import { describe, expect, it } from 'vitest';
import { branchingState } from './fixture.js';
import { buildVttMarkdown, buildObsidianMarkdown } from '../utils/exportBuilders.js';
import { generateStandaloneHtml } from '../services/htmlEngine.js';
import { mapEncounterResult } from '../../src/utils/encounterResult.js';
import { COMBAT_PRECEDENCE, combatNodes } from './schema.js';
import { nodeFields, renderCombatCardsHtml, renderCombatCardsMarkdown, renderCombatFlowText, renderCombatDownload, withCombatCardsHtml } from './presentation.js';

describe('one branching plan across every output', () => {
  it.each([false, true])('preserves timing, cancellation, priority, exits and overflow semantics (off-turn: %s)', async (offTurn) => {
    const state = branchingState(); const plan = state.combat_plan!;
    if (offTurn) {
      const node = plan.rounds[0].primary;
      node.major_consequence = false; node.response_window = 'ordinary_action';
      node.execute_at = 'reaction_trigger'; node.execution_trigger = 'When the Captain is missed by an attack.';
      node.commands = [{ actor: 'Captain', ability: 'Riposte', resource: 'reaction' }];
    }
    const live = mapEncounterResult(state);
    const archive = mapEncounterResult(structuredClone(state));
    const html = await generateStandaloneHtml('<h1>Gate</h1>', 'fixture', '', state);
    const outputs = [live.htmlContent, archive.htmlContent, html, renderCombatCardsHtml(plan), renderCombatCardsMarkdown(plan), buildVttMarkdown(state), buildObsidianMarkdown(state), renderCombatFlowText(plan), renderCombatDownload(plan)];
    const plain = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\\([\\`*_[\]{}|])/g, '$1');
    for (const output of outputs) {
      const readable = plain(output);
      for (const node of combatNodes(plan)) for (const [, value] of nodeFields(node, plan)) expect(readable).toContain(value);
      for (const rule of COMBAT_PRECEDENCE) expect(readable).toContain(rule);
      expect(readable).toContain(plan.terminals[0].outcome);
      expect(readable).toContain(plan.continuing_combat);
      expect(output.indexOf('Override 1')).toBeLessThan(output.indexOf('Override 2'));
    }
    expect(live.htmlContent).toBe(archive.htmlContent);
    expect(withCombatCardsHtml(live.htmlContent, plan)).toBe(live.htmlContent);
    expect(buildVttMarkdown(state)).not.toContain('flowchart TD');
    expect(renderCombatDownload(plan)).toContain('```mermaid');
  });
  it('escapes labels and mechanics without interpreting model markup', () => {
    const state = branchingState(); const plan = state.combat_plan!;
    plan.opening = '<script>alert(1)</script>';
    plan.rounds[0].primary.goal = '"] --> evil["<img onerror=x>';
    expect(renderCombatCardsHtml(plan)).not.toContain('<script>');
    expect(renderCombatDownload(plan)).not.toContain('<img');
  });
});
