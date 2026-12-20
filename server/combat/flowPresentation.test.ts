import { describe, expect, it } from 'vitest';
import { flowState } from './flowFixture.js';
import { eventInstructionFields, nodeFields, terminalFields, renderCombatCardsHtml, renderCombatCardsMarkdown, renderCombatFlowText, renderCombatDownload, renderCombatMermaid } from './presentation.js';
import { COMBAT_PRECEDENCE_V2, EVENT_RULES } from './schema.js';
import { buildVttMarkdown, buildObsidianMarkdown } from '../utils/exportBuilders.js';
import { generateStandaloneHtml } from '../services/htmlEngine.js';
import { mapEncounterResult } from '../../src/utils/encounterResult.js';
import { JSDOM } from 'jsdom';

const plain = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\*\*([^*]*?)\*\*/g, '$1').replace(/\\([\\`*_[\]{}|])/g, '$1').replace(/\s+/g, ' ').trim();
describe('v2 semantic consistency across every presentation', () => {
  it('visibly groups conditional event instructions without losing their complete text', () => {
    const plan = flowState().combat_plan;
    const later = structuredClone(plan.events[0]);
    later.id = 'second_cut'; later.name = 'Second chain cut';
    later.when.events.push({ event: 'cut_chain', status: 'resolved' });
    plan.events.push(later);
    plan.rounds[1].primary.initiates.push(later.id);
    const document = new JSDOM(renderCombatCardsHtml(plan)).window.document;
    const slots = [...document.querySelectorAll('article dt')].filter(node => /Slot \d+ conditional event mechanics/.test(node.textContent || ''));
    expect(slots.length).toBeGreaterThan(0);
    for (const slot of slots) {
      const body = slot.nextElementSibling;
      expect(body?.querySelectorAll('p').length).toBeGreaterThan(0);
      expect(body?.closest('details')).toBeNull();
    }
    for (const [, value] of nodeFields(plan.rounds[0].primary, plan)) {
      expect(plain(document.querySelector('article')?.innerHTML || '')).toContain(plain(value));
    }
    const reused = slots.find(slot => slot.nextElementSibling?.textContent?.includes('Second chain cut'));
    const paragraphs = [...(reused?.nextElementSibling?.querySelectorAll('p') || [])];
    expect(paragraphs).toHaveLength(2);
    expect(paragraphs[0].textContent).toContain('Cut the gate chain');
    expect(paragraphs[1].textContent).toContain('Second chain cut');
  });
  it('keeps records and cards visible, closes the full reference, and puts continuing tactics after the rounds', () => {
    const plan = flowState().combat_plan;
    const html = renderCombatCardsHtml(plan); const document = new JSDOM(html).window.document;
    const reference = [...document.querySelectorAll('details')].find(d => d.querySelector('summary')?.textContent === 'Complete event rules and prepared mechanics')!;
    expect(reference.hasAttribute('open')).toBe(false);
    expect(reference.textContent).toContain('Initiation cost: Captain: Prepare Cut; 1 action');
    expect(document.querySelector('article')!.closest('details')).toBeNull();
    expect(document.querySelector('article br')).not.toBeNull();
    for (const label of ['Preparation:', 'Warning:', 'Due action:', 'Interruption:']) expect([...document.querySelectorAll('article strong')].map(n => n.textContent)).toContain(label);
    const record = [...document.querySelectorAll('dd')].find(d => d.textContent?.includes('☐ not started'))!;
    expect(record.closest('details')).toBeNull();
    expect(html.indexOf('Continuing combat')).toBeGreaterThan(html.lastIndexOf('</article>'));
    expect(html.indexOf('End the fight when')).toBeLessThan(html.indexOf('<article>'));
    const markdown = renderCombatCardsMarkdown(plan);
    expect(markdown).toContain('<summary>Complete event rules and prepared mechanics</summary>');
    expect(markdown.indexOf('### Continuing combat')).toBeGreaterThan(markdown.indexOf('### Round 2'));
    expect(renderCombatDownload(plan)).toContain('Event details: Cut the gate chain');
    const mermaid = renderCombatMermaid(plan);
    expect(mermaid).toContain('Captain: Dodge');
    expect(mermaid).toContain('Players secure the chain');
    expect(mermaid).toContain('Check at any time');
  });
  it('preserves initiation, separate costs, cancellation scopes, conflict priorities, exits and pending overflow', async () => {
    const state = flowState(); const plan = state.combat_plan;
    const live = mapEncounterResult(state).htmlContent;
    const archive = mapEncounterResult(structuredClone(state)).htmlContent;
    const outputs = {
      results: live, archive,
      printAndHtml: await generateStandaloneHtml('<h1>Gate</h1>', 'fixture', '', state),
      cards: renderCombatCardsHtml(plan), markdownCards: renderCombatCardsMarkdown(plan),
      vtt: buildVttMarkdown(state), obsidian: buildObsidianMarkdown(state),
      textualDiagram: renderCombatFlowText(plan), download: renderCombatDownload(plan),
    };
    const semanticFields = [
      ...eventInstructionFields(plan), ...terminalFields(plan),
      ...plan.rounds.flatMap(r => [r.primary, ...r.overrides.map(o => o.node)]).flatMap(n => nodeFields(n, plan)),
    ];
    for (const [name, output] of Object.entries(outputs)) {
      const readable = plain(output);
      for (const [, value] of semanticFields) expect(readable, name).toContain(plain(value));
      for (const rule of [...EVENT_RULES, ...COMBAT_PRECEDENCE_V2]) expect(readable, name).toContain(rule);
      expect(readable, name).toContain('Initiation cost: Captain: Prepare Cut; 1 action; on turn; priority 10.');
      expect(readable, name).toContain('Captain: Axe; 1 action; on turn; priority 0.');
      expect(readable, name).toContain('next actor turn');
      expect(readable, name).toContain('at zero object HP');
      expect(readable, name).toContain('Cancel pending when Captain cannot act');
      expect(readable, name).toContain('Permanently disable unstarted when Players bypass the gate');
      expect(readable, name).toContain('Never erase resolved effects');
      expect(readable, name).toContain('Keep original event records, cancellations and due windows');
      expect(output.indexOf('Override 1')).toBeLessThan(output.indexOf('Override 2'));
      if (name !== 'download') expect(output).not.toContain('flowchart TD');
    }
    expect(live).toBe(archive); expect(outputs.download).toContain('```mermaid');
    expect(plain(outputs.download)).toContain(plan.events[0].details);
    expect(plain(outputs.textualDiagram)).toContain(plan.events[0].details);
    expect(outputs.printAndHtml).toContain('@media print');
  });
  it('escapes observations, source mechanics and event labels as data', () => {
    const plan = flowState().combat_plan;
    plan.events[0].tell = '<img src=x onerror=alert(1)>';
    plan.bindings[0].mechanics.resolution.success = '<script>bad()</script>';
    expect(renderCombatCardsHtml(plan)).not.toContain('<script>');
    expect(renderCombatDownload(plan)).not.toContain('<img');
  });
});
