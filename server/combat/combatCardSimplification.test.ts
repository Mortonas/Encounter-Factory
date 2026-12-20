import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { captainTurn, command, flowState, observed } from './flowFixture.js';
import { advance, emptyMemory, type Frame } from './testing/referenceModel.js';
import { actorStatBlockIntent } from './flowPresentation.js';
import { sanitizeHtml } from '../../src/utils/sanitizeHtml.js';
import { actorEconomyText } from '../utils/actorEconomy.js';
import { branchingCombatFixture } from './fixture.js';
import { bindPreparedRules } from './flowValidation.js';
import { validateCombatPlan, compactnessWarnings } from './validation.js';
import {
  composeStyledEncounter,
  eventInstructionFields,
  nodeFields,
  renderCombatCardsHtml,
  renderCombatCardsMarkdown,
  renderCombatDownload,
  renderCombatFlowText,
  terminalFields,
  withCombatCardsHtml,
} from './presentation.js';
import { buildObsidianMarkdown, buildVttMarkdown } from '../utils/exportBuilders.js';
import { generateStandaloneHtml } from '../services/htmlEngine.js';
import { mapEncounterResult } from '../../src/utils/encounterResult.js';
import { SummaristHandler } from '../services/handlers/summaristHandler.js';
import { COMBAT_PRECEDENCE_V2, EVENT_RULES } from './schema.js';
import { flowCommands } from './contracts.js';
import { JobManager } from '../services/jobManager.js';
import { once } from 'events';
import { createApp } from '../../server.js';
import type { GMSetup, Job, QueuedSession } from '../types.js';

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Incomplete combat card fixture');
  return value;
}

const setup: GMSetup = {
  sessionName: 'Gate Crossing', setting: 'River Gate', tone: 'Heroic', targetExperience: 'Heroic',
  partyArchetype: 'Balanced Group', difficulty: 'Medium', encounterStructure: 'Skirmish',
  objective: 'Hold the crossing', oneFightDay: false, pcs: [], allies: [], enemies: [],
  socialOut: false, targetRounds: 2, encounterCount: 1, entryCondition: 'fresh',
  targetOutcome: 'safe_victory', letDiceFall: false, allowExtraMinions: false,
  combatStyle: 'Standard Brawl', failureConsequence: 'narrative_setback', inspirationVelocity: 'low',
  toyList: [], primaryMaterial: 'Stone', licensingMode: 'None', exportPriority: 'Standard',
};

const plain = (s: string) =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\\([\\`*_[\]{}|])/g, '$1');

const fieldsText = (fields: [string, string][]) => fields.map(([k, v]) => `${k}: ${v}`).join('\n');
const slots = (fields: [string, string][]) => fields.filter(([label]) => label.startsWith('Slot '));

function captainFrame(plan: ReturnType<typeof flowState>['combat_plan'], round: number): Frame {
  return {
    round, window: captainTurn(), occurrence: round,
    facts: Object.fromEntries(plan.observations.map(({ id }) => [id, id === 'chain_reachable'])),
    unavailable: [], remaining: { 'Captain:action': 1 }, committed: [], initiate: [], results: {},
  };
}

describe('Batch 8 F3: combat & stat-block card simplification', () => {
  it('puts truthful actor immediate intent and exact cost upfront on every combat card without fabricating actions', () => {
    const state = flowState();
    const plan = state.combat_plan;

    for (const round of plan.rounds) {
      const primaryFields = nodeFields(round.primary, plan);
      expect(primaryFields[0][0]).toBe('Immediate intent & cost');
      expect(primaryFields[0][1]).toContain("Captain: Dodge (1 action, Captain's turn, priority 40)");
      expect(primaryFields[0][1]).toContain("Guard: Dodge (1 action, Guard's turn, priority 40)");
      if (round.round === 1) {
        expect(primaryFields[0][1]).toContain("Prepare Cut the gate chain");
        expect(primaryFields[0][1]).toContain("Captain: Prepare Cut (1 action, Captain's turn, priority 10)");
      }
      for (const override of round.overrides) {
        const overrideFields = nodeFields(override.node, plan);
        expect(overrideFields[0][0]).toBe('Immediate intent & cost');
        expect(overrideFields[0][1]).toMatch(/Captain: (Dodge|Disengage) \(1 action, Captain's turn, priority \d+\)/);
      }
    }

    const continuing = terminalFields(plan).filter(([label]) => !label.startsWith('Exit '));
    expect(continuing[0][0]).toBe('Immediate intent & cost');
    expect(continuing[0][1]).toContain("Captain: Dodge (1 action, Captain's turn, priority 40)");

    // Empty commands & initiations must never fabricate an action.
    const quiet = structuredClone(plan);
    quiet.rounds[1].primary.commands = [];
    quiet.rounds[1].primary.initiates = [];
    const quietFields = nodeFields(quiet.rounds[1].primary, quiet);
    expect(quietFields[0][0]).toBe('Immediate intent & cost');
    expect(quietFields[0][1]).toContain('No new actor action authored on this card.');
    expect(quietFields[0][1]).not.toContain('Captain: Dodge');
  });

  it('organizes events under Preparation, Warning, Due action, and Interruption and distinguishes all three interruption scopes', () => {
    const plan = flowState().combat_plan;
    const round1Slot = slots(nodeFields(plan.rounds[0].primary, plan))[0][1];
    for (const heading of ['Preparation:', 'Warning:', 'Due action:', 'Interruption:']) {
      expect(round1Slot).toContain(heading);
    }
    expect(round1Slot).toContain('Prevent initiation (temporary): Players secure the chain');
    expect(round1Slot).toContain('A secured chain cannot be prepared for cutting.');
    expect(round1Slot).toContain('Cancel pending: Players secure the chain');
    expect(round1Slot).toContain('Cancel pending: Captain cannot act');
    expect(round1Slot).toContain('Incapacitation permanently stops this pending attempt even if the captain recovers.');
    expect(round1Slot).toContain('Permanently disable unstarted: Players bypass the gate');
    expect(round1Slot).toContain('Abandon this unstarted attempt once the gate is bypassed.');

    const html = renderCombatCardsHtml(plan);
    const doc = new JSDOM(html).window.document;
    const strongLabels = [...doc.querySelectorAll('article strong')].map(n => n.textContent);
    for (const heading of ['Preparation:', 'Warning:', 'Due action:', 'Interruption:']) {
      expect(strongLabels).toContain(heading);
    }

    const refLabels = eventInstructionFields(plan).map(([label]) => label);
    for (const heading of ['Preparation', 'Warning', 'Due action', 'Interruption']) {
      expect(refLabels).toContain(heading);
    }
  });

  it('extracts universal repetition to accessible Shared rules with cross-surface references', () => {
    const plan = flowState().combat_plan;
    const html = renderCombatCardsHtml(plan);
    const md = renderCombatCardsMarkdown(plan);
    const doc = new JSDOM(html).window.document;

    const sharedHeading = doc.getElementById('combat-shared-rules');
    expect(sharedHeading).not.toBeNull();
    expect(required(sharedHeading).textContent).toBe('Shared rules');
    expect(required(sharedHeading).closest('details')).toBeNull();

    const links = [...doc.querySelectorAll('article a[href="#combat-shared-rules"]')];
    expect(links.length).toBeGreaterThan(0);

    expect(md).toContain('### Shared rules');
    expect(md).toContain('Shared rules');

    // Universal filler is not repeated on every card.
    const round1Text = fieldsText(nodeFields(plan.rounds[0].primary, plan));
    const round2Text = fieldsText(nodeFields(plan.rounds[1].primary, plan));
    expect(round1Text).not.toContain('Remaining resources only; committed commands stand.');
    expect(round2Text).not.toContain('If invalid when due: cancel; use legal fallback. Cancelled, resolved or unavailable: never execute again.');
    expect(fieldsText(nodeFields(plan.rounds[0].overrides[0].node, plan))).not.toContain('Players secure the chain. Players secure the chain.');
    expect(fieldsText(nodeFields(plan.rounds[0].overrides[0].node, plan))).not.toContain('Initiation / tell / intercept');
  });

  it('preserves event carrying, exclusive states, slot reuse, and exact resolution details without truncation', () => {
    const state = flowState();
    const plan = state.combat_plan;

    // 1. Event carrying into Round 2 & Continuing combat
    for (const carried of [slots(nodeFields(plan.rounds[1].primary, plan))[0][1], slots(terminalFields(plan))[0][1]]) {
      expect(carried).toContain('Preparation:');
      expect(carried).toContain('do not prepare again');
      expect(carried).toContain('Warning:');
      expect(carried).toContain('Original tell (do not repeat)');
      expect(carried).toContain('Due action:');
      expect(carried).toContain('from recorded initiation');
      expect(carried).toContain("Captain: Axe (1 action, Captain's turn, priority 0)");
      expect(carried).toContain('Target: Gate chain.');
      expect(carried).toContain('AC 12');
      expect(carried).toContain('object HP 15');
      expect(carried).toContain('damage 1d8+3');
      expect(carried).toContain('only at zero object HP');
      expect(carried).toContain('Success: Apply damage to remaining chain HP; close the gate only at zero HP.');
      expect(carried).toContain('Failure: Miss: no damage. Resolve this attempt; the gate remains open.');
      expect(carried).toContain('Interruption:');
      expect(carried).toContain('Cancel pending: Captain cannot act');
      expect(carried).not.toContain('Start once if not started');
    }

    // 2. Exclusive states: explicit non-pending guard omits carried due action; unavailable keeps only pre-initiation disable
    for (const status of ['resolved', 'cancelled', 'not_started'] as const) {
      const gated = structuredClone(plan);
      gated.rounds[1].primary.when.events.push({ event: 'cut_chain', status });
      expect(slots(nodeFields(gated.rounds[1].primary, gated))).toEqual([]);
    }
    const unavailableGated = structuredClone(plan);
    unavailableGated.rounds[1].primary.when.events.push({ event: 'cut_chain', status: 'unavailable' });
    const unavailableFields = nodeFields(unavailableGated.rounds[1].primary, unavailableGated);
    expect(slots(unavailableFields)).toEqual([
      [
        'Slot 1 conditional event mechanics',
        'Cut the gate chain [cut_chain].\nInterruption:\nPermanently disable unstarted: Players bypass the gate — Abandon this unstarted attempt once the gate is bypassed.',
      ],
    ]);
    expect(fieldsText(unavailableFields)).not.toContain('Due action:');
    expect(fieldsText(unavailableFields)).not.toContain('Due if Cut the gate chain pending');
    expect(fieldsText(unavailableFields)).not.toContain('Captain: Axe');

    // 3. Slot reuse: distinct identities kept mutually exclusive without inferring live state
    const reusedState = flowState();
    const reusedPlan = reusedState.combat_plan;
    const second = structuredClone(reusedPlan.events[0]);
    second.id = 'second_cut';
    second.name = 'Second chain cut';
    second.when.events.push({ event: 'cut_chain', status: 'resolved' });
    required(second.initiation.command).id = 'prepare_second';
    required(second.initiation.command).priority = 12;
    second.execution.id = 'execute_second';
    second.execution.priority = 1;
    reusedPlan.events.push(second);
    reusedPlan.rounds[1].primary.initiates.push(second.id);
    expect(() => validateCombatPlan(reusedPlan, reusedState, true)).not.toThrow();

    const r2Slot = slots(nodeFields(reusedPlan.rounds[1].primary, reusedPlan))[0][1];
    expect(r2Slot).toContain('Reused slot 1');
    expect(r2Slot).toContain('Cut the gate chain [cut_chain]');
    expect(r2Slot).toContain('Second chain cut [second_cut]');
    expect(r2Slot).toContain('Cut the gate chain: resolved');

    // 4. Exact resolution: creature target current AC + DC check + reaction trigger + no truncation
    const dcState = flowState();
    const dcActor = required(dcState.section_5_actors_structured).actors[0];
    const dcRule = required(dcActor.prepared_rules)[1];
    dcRule.id = 'release';
    dcRule.ability = 'Release Lever';
    dcRule.target = 'Gate lever';
    dcRule.resolution = {
      kind: 'check',
      roll: 'Captain rolls 1d20+4 Dexterity',
      attack_bonus: null,
      dc: 17,
      ac: null,
      hp: null,
      damage: null,
      completion: 'on_success',
      success: 'Release the lever.',
      failure: 'Lever jams; resolve this attempt. '.repeat(15).trim(),
    };
    dcActor.actions.push('Release Lever (Action): Dexterity check.');
    dcState.combat_plan.events[0].execution.ability = dcRule.ability;
    required(dcState.combat_plan.events[0].execution.source).rule = dcRule.id;
    dcState.combat_plan = bindPreparedRules(dcState.combat_plan, dcState);
    expect(() => validateCombatPlan(dcState.combat_plan, dcState, true)).not.toThrow();
    const dcCard = fieldsText(nodeFields(dcState.combat_plan.rounds[1].primary, dcState.combat_plan));
    expect(dcCard).toContain('DC 17');
    expect(dcCard).toContain('Release the lever.');
    expect(dcCard).toContain('Lever jams; resolve this attempt. '.repeat(15).trim());
    expect(compactnessWarnings(dcState.combat_plan)).toContainEqual(expect.stringContaining('100 words'));
  });

  it('puts truthful actor immediate intent & exact cost upfront on stat-block cards across HTML, VTT, Obsidian, and survives Stylist', async () => {
    const state = flowState();
    required(state.section_5_actors_structured).actors.push({
      ...required(state.section_5_actors_structured).actors[1],
      name: 'Lookout',
      behavior_script: 'Observe from the parapet.',
      actions: [],
      prepared_rules: [],
    });
    const statHtml = `
      <div class="stat-block"><h3>Captain</h3><p><strong>Armor Class</strong> 16</p></div>
      <div class="stat-block"><h3>Guard</h3><p><strong>Armor Class</strong> 16</p></div>
      <div class="stat-block"><h3>Lookout</h3><p><strong>Armor Class</strong> 16</p></div>
    `;
    state.publisher_output = `<!-- TACTICAL BRIEFING START -->Kill Clock: 2–4 rounds<!-- TACTICAL BRIEFING END -->${statHtml}<!-- MECHANICAL APPENDIX START -->Anchor EHP: 100<!-- MECHANICAL APPENDIX END -->`;
    const stylistMutated = `
      <div class="stat-block"><h3>Captain</h3><div class="stat-block-intent" data-actor-intent="1">FABRICATED STYLIST ACTION</div><p><strong>Armor Class</strong> 16</p></div>
      <div class="stat-block"><h3>Guard</h3><p><strong>Armor Class</strong> 16</p></div>
      <div class="stat-block"><h3>Lookout</h3><p><strong>Armor Class</strong> 16</p></div>
      <section data-combat-cards="1"><h2>CORRUPTED BY STYLIST</h2></section>
    `;
    state.styled_output = composeStyledEncounter(
      stylistMutated,
      state.publisher_output,
      state.combat_plan,
      required(state.section_5_actors_structured).actors
    );

    // Stylist corruption stripped and authoritative blocks restored
    expect(state.styled_output).not.toContain('FABRICATED STYLIST ACTION');
    expect(state.styled_output).not.toContain('CORRUPTED BY STYLIST');
    expect(state.styled_output.match(/data-combat-cards="1"/g)).toHaveLength(1);

    const doc = new JSDOM(state.styled_output).window.document;
    const intents = [...doc.querySelectorAll('.stat-block [data-actor-intent="1"]')];
    expect(intents).toHaveLength(3);
    expect(intents[0].textContent).toContain("Captain: Prepare Cut (1 action, Captain's turn, priority 10)");
    expect(intents[0].textContent).toContain("Captain: Dodge (1 action, Captain's turn, priority 40)");
    expect(intents[0].querySelector('a[href="#combat-shared-rules"]')).not.toBeNull();
    expect(intents[1].textContent).toContain("Guard: Dodge (1 action, Guard's turn, priority 40)");
    // Lookout has no authored round command: must NOT fabricate one!
    expect(intents[2].textContent).toContain('No authored round command');
    expect(intents[2].textContent).not.toContain('Dodge');

    // VTT stat-block cards put Immediate intent & cost first under ### Actor
    const vtt = buildVttMarkdown(state);
    expect(vtt).toMatch(/### Captain\n- Immediate intent & cost:[^\n]*Captain: Prepare Cut \(1 action/);
    expect(vtt).toMatch(/### Guard\n- Immediate intent & cost:[^\n]*Guard: Dodge \(1 action/);
    expect(vtt).toMatch(/### Lookout\n- Immediate intent & cost:[^\n]*No authored round command/);

    // Obsidian actor table surfaces truthful immediate intent & exact cost
    const obsidian = buildObsidianMarkdown(state);
    expect(obsidian).toContain("Captain: Prepare Cut (1 action, Captain's turn, priority 10)");
    expect(obsidian).toContain('Shared rules');

    // Native exports vs stored/live parity (including already-composed styled_output passed to generateStandaloneHtml)
    const live = mapEncounterResult(state).htmlContent;
    const archived = mapEncounterResult(JSON.parse(JSON.stringify(state))).htmlContent;
    const standalone = await generateStandaloneHtml(state.styled_output, 'job-parity', obsidian, state);
    const summarized = await new SummaristHandler(null).execute(state, setup);
    const summarist = required(summarized.section_10_tactical_summary).tactical_summary_markdown;

    expect(live).toBe(archived);
    expect(standalone.match(/data-combat-cards="1"/g)).toHaveLength(1);
    expect(standalone.match(/data-actor-intent="1"/g)).toHaveLength(3);
    expect(withCombatCardsHtml(live, state.combat_plan, required(state.section_5_actors_structured).actors)).toBe(live);

    const surfaces: Record<string, string> = {
      live,
      archived,
      standalone,
      htmlCards: renderCombatCardsHtml(state.combat_plan),
      markdownCards: renderCombatCardsMarkdown(state.combat_plan),
      summarist,
      vtt,
      obsidian,
      flowText: renderCombatFlowText(state.combat_plan),
      flowDownload: renderCombatDownload(state.combat_plan),
    };

    for (const [name, output] of Object.entries(surfaces)) {
      const readable = plain(output);
      expect(readable, name).toContain('Shared rules');
      expect(readable, name).toContain('Immediate intent & cost');
      expect(readable, name).toContain('Preparation:');
      expect(readable, name).toContain('Warning:');
      expect(readable, name).toContain('Due action:');
      expect(readable, name).toContain('Interruption:');
      expect(readable, name).toContain('Prevent initiation (temporary)');
      expect(readable, name).toContain('Cancel pending');
      expect(readable, name).toContain('Permanently disable unstarted');
      for (const rule of [...COMBAT_PRECEDENCE_V2, ...EVENT_RULES]) {
        expect(readable, name).toContain(rule);
      }
      if (name !== 'flowDownload') expect(output, name).not.toContain('flowchart TD');
    }

    // Legacy v1 compatibility remains intact
    const legacy = branchingCombatFixture();
    expect(renderCombatCardsMarkdown(legacy)).not.toContain('Shared rules');
    expect(renderCombatCardsMarkdown(legacy)).toContain('Cancellation:');
  });
});

describe('Batch 8 F3: real HTTP exports, Markdown stat-block wrapping, and advanced edge cases', () => {
  it('retains exact creature-AC, reaction trigger, cost-free initiation, override carry-over, and downstream unavailable guards', () => {
    const state = flowState();
    const plan = state.combat_plan;

    // Move initiation to Round 1 override and track cut_chain: unavailable in a Round 2 terminal
    plan.rounds[0].primary.initiates = [];
    const override = plan.rounds[0].overrides[0].node;
    override.initiates = ['cut_chain'];
    override.when = observed('escape_blocked');
    override.applies_when = 'River route blocked';
    required(plan.events[0].initiation.command).priority = 1;
    plan.terminals.push({
      id: 'abandoned',
      condition: 'Cut attempt disabled',
      when: { facts: [], events: [{ event: 'cut_chain', status: 'unavailable' }] },
      outcome: 'Enemies pivot away from the gate.',
    });
    expect(() => validateCombatPlan(plan, state, true)).not.toThrow();

    // Full structured procedure lives once on the Round 1 card; override renders a short usable reference
    const r1PrimarySlot = slots(nodeFields(plan.rounds[0].primary, plan))[0][1];
    for (const heading of ['Preparation:', 'Warning:', 'Due action:', 'Interruption:']) {
      expect(r1PrimarySlot).toContain(heading);
    }
    const overrideText = fieldsText(nodeFields(override, plan));
    expect(overrideText).toContain('Round 1 Slot 1 conditional event mechanics');
    expect(overrideText).toContain('[cut_chain]');

    // Round 2 carry-over retains Cancel pending AND downstream-referenced Permanently disable unstarted
    const r2Slot = slots(nodeFields(plan.rounds[1].primary, plan))[0][1];
    expect(r2Slot).toContain('Carried from Round 1 if pending');
    expect(r2Slot).toContain('Cancel pending: Captain cannot act');
    expect(r2Slot).toContain('Permanently disable unstarted: Players bypass the gate');

    // Creature target attack with ac: null + reaction trigger + cost-free initiation
    const rxState = flowState();
    const rxActor = required(rxState.section_5_actors_structured).actors[0];
    const rxRule = required(rxActor.prepared_rules)[1];
    rxRule.id = 'riposte';
    rxRule.ability = 'Riposte';
    rxRule.target = 'Triggering attacker';
    rxRule.resource = 'reaction';
    rxRule.prerequisites = ['Captain is available and adjacent to the attacker'];
    rxRule.resolution = {
      kind: 'attack',
      roll: 'Captain rolls 1d20 + 5',
      attack_bonus: 5,
      dc: null,
      ac: null,
      hp: null,
      damage: '1d8+3',
      completion: 'on_success',
      success: 'Deal 1d8+3 damage to the triggering attacker.',
      failure: 'Miss: no damage; resolve this reaction attempt.',
    };
    rxActor.actions.push('Riposte (Reaction): When missed by an attack, strike back.');
    const ev = rxState.combat_plan.events[0];
    ev.major_consequence = false;
    ev.execution.ability = 'Riposte';
    ev.execution.resource = 'reaction';
    ev.execution.window = { actor: 'Captain', at: 'reaction_trigger', trigger: 'Captain is missed by an attack' };
    required(ev.execution.source).rule = 'riposte';
    ev.due = { after: 'same_window', window: { ...ev.execution.window } };
    ev.initiation = {
      instruction: 'Watch for a missed melee attack.',
      window: { ...ev.execution.window },
      command: null,
      no_cost_reason: 'Triggered reaction requires no prior preparation action.',
    };
    rxState.combat_plan = bindPreparedRules(rxState.combat_plan, rxState);
    expect(() => validateCombatPlan(rxState.combat_plan, rxState, true)).not.toThrow();

    const rxCard = fieldsText(nodeFields(rxState.combat_plan.rounds[0].primary, rxState.combat_plan));
    expect(rxCard).toContain('No initiation cost (Triggered reaction requires no prior preparation action.');
    expect(rxCard).toContain("against target's current AC");
    expect(rxCard).toContain('reaction trigger (Captain): Captain is missed by an attack');
  });

  it('auto-wraps Markdown stat-blocks in generateStandaloneHtml and keeps native HTTP export routes in parity with stored/live views', async () => {
    const state = flowState();
    const markdownBody = [
      '<!-- TACTICAL BRIEFING START -->',
      'Kill Clock: 2–4 rounds',
      '<!-- TACTICAL BRIEFING END -->',
      '',
      '### Captain',
      '**Armor Class** 16',
      '**Hit Points** 65',
      '**Axe:** Melee attack +5, 1d8+3 damage.',
      '',
      '<!-- MECHANICAL APPENDIX START -->',
      'Anchor EHP: 65',
      '<!-- MECHANICAL APPENDIX END -->',
    ].join('\n');
    state.publisher_output = withCombatCardsHtml(markdownBody, state.combat_plan, required(state.section_5_actors_structured).actors);
    state.styled_output = state.publisher_output;

    const jobId = '12345678-1234-4234-8234-1234567890ab';
    const sessionId = '22345678-1234-4234-8234-1234567890ab';
    const ownerId = '32345678-1234-4234-8234-1234567890ab';
    const token = 'batch8-operator-token-0123456789abcdef';

    const job: Job = {
      id: jobId,
      type: 'encounter',
      status: 'done',
      createdAt: 1,
      updatedAt: 2,
      ownerId,
      sessionId,
      setup,
      events: [],
      finalState: state,
    };
    const session: QueuedSession = {
      id: sessionId,
      clientName: 'GM Test',
      createdAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:01:00.000Z',
      title: 'Gate Crossing',
      status: 'completed',
      sessionType: 'encounter',
      jobId,
      ownerId,
      finalState: structuredClone({ ...state }),
    };

    const manager = JobManager.getInstance();
    const getJob = vi.spyOn(manager, 'getJob').mockImplementation(id => id === jobId ? job : undefined);
    const getSession = vi.spyOn(manager, 'getSession').mockImplementation(id => id === sessionId ? session : undefined);
    const app = createApp(manager, { operatorToken: token, operatorId: ownerId });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback test address');
    const port = address.port;
    const base = `http://127.0.0.1:${port}`;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    try {
      const [htmlRes, vttJobRes, vttSessRes, obsJobRes, obsSessRes] = await Promise.all([
        fetch(`${base}/api/export-html`, { method: 'POST', headers, body: JSON.stringify({ jobId, sessionId }) }),
        fetch(`${base}/api/export-vtt/${jobId}`, { headers }),
        fetch(`${base}/api/sessions/${sessionId}/export/vtt`, { headers }),
        fetch(`${base}/api/export-obsidian/${jobId}`, { headers }),
        fetch(`${base}/api/sessions/${sessionId}/export/obsidian`, { headers }),
      ]);
      expect(htmlRes.status).toBe(200);
      expect(vttJobRes.status).toBe(200);
      expect(vttSessRes.status).toBe(200);
      expect(obsJobRes.status).toBe(200);
      expect(obsSessRes.status).toBe(200);

      const [exportedHtml, vttJob, vttSess, obsJob, obsSess] = await Promise.all([
        htmlRes.text(),
        vttJobRes.text(),
        vttSessRes.text(),
        obsJobRes.text(),
        obsSessRes.text(),
      ]);

      // Native VTT & Obsidian exports match identically across job & session entrypoints
      expect(vttJob).toBe(vttSess);
      expect(obsJob).toBe(obsSess);

      // Markdown stat-block was auto-wrapped into .stat-block AND received upfront data-actor-intent="1"
      expect(exportedHtml.match(/data-combat-cards="1"/g)).toHaveLength(1);
      expect(exportedHtml.match(/data-actor-intent="1"/g)).toHaveLength(1);
      expect(exportedHtml).toContain('id="combat-shared-rules"');
      expect(exportedHtml).toContain("Captain: Prepare Cut (1 action, Captain&#39;s turn, priority 10)");

      // Live vs Stored vs Native HTTP exports stay in semantic parity
      const live = mapEncounterResult(state).htmlContent;
      const stored = mapEncounterResult(JSON.parse(JSON.stringify(session.finalState))).htmlContent;
      expect(live).toBe(stored);

      for (const [name, payload] of Object.entries({ exportedHtml, vttJob, obsJob, live, stored })) {
        const readable = plain(payload);
        expect(readable, name).toContain('Shared rules');
        expect(readable, name).toContain('Immediate intent & cost');
        expect(readable, name).toContain('Preparation:');
        expect(readable, name).toContain('Warning:');
        expect(readable, name).toContain('Due action:');
        expect(readable, name).toContain('Interruption:');
        expect(readable, name).toContain('Prevent initiation (temporary)');
        expect(readable, name).toContain('Cancel pending');
        expect(readable, name).toContain('Permanently disable unstarted');
        expect(readable, name).toContain('End combat immediately');
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      getJob.mockRestore();
      getSession.mockRestore();
    }
  });
});

describe('Sol round 1 regressions (S1–S5)', () => {
  it('S1: preserves pending due-action precedence on Round 2/continuing cards and guards/competing alternatives/fallbacks in stat-block intent', () => {
    const state = flowState();
    const plan = state.combat_plan;

    // Round 2 primary & Continuing combat must surface pending due Axe (priority 0) before Dodge (priority 40)
    for (const lead of [
      nodeFields(plan.rounds[1].primary, plan)[0][1],
      terminalFields(plan).find(([label]) => label === 'Immediate intent & cost')?.[1] ?? '',
    ]) {
      expect(lead).toContain("Captain: Axe (1 action, Captain's turn, priority 0)");
      expect(lead).toContain("Captain: Dodge (1 action, Captain's turn, priority 40)");
      expect(lead).toContain('Cut the gate chain');
      expect(lead).toContain('Captain can act; Captain can reach the chain');
      expect(lead.indexOf("Captain: Axe (1 action, Captain's turn, priority 0)")).toBeLessThan(
        lead.indexOf("Captain: Dodge (1 action, Captain's turn, priority 40)")
      );
    }

    // Stat-block intent for Captain must keep event guard, competing Round 1 overrides, and due priority-0 Axe without preselecting
    const captain = required(state.section_5_actors_structured).actors[0];
    const captainIntent = actorStatBlockIntent(captain, plan);
    expect(captainIntent).toContain("Captain: Axe (1 action, Captain's turn, priority 0)");
    expect(captainIntent).toContain("Captain: Disengage (1 action, Captain's turn, priority 2)");
    expect(captainIntent).toContain('Players bypass the gate');
    expect(captainIntent).toContain('Players secure the chain');
    expect(captainIntent).toContain('Captain can act; Captain can reach the chain');
    expect(captainIntent.indexOf("Captain: Axe (1 action, Captain's turn, priority 0)")).toBeLessThan(
      captainIntent.indexOf("Captain: Prepare Cut (1 action, Captain's turn, priority 10)")
    );
    expect(captainIntent.indexOf("Captain: Disengage (1 action, Captain's turn, priority 2)")).toBeLessThan(
      captainIntent.indexOf("Captain: Dodge (1 action, Captain's turn, priority 40)")
    );

    // Round 1 node guard must be preserved in stat-block intent
    const guardedPlan = structuredClone(plan);
    guardedPlan.rounds[0].primary.when = observed('chain_reachable');
    const guardedCaptainIntent = actorStatBlockIntent(captain, guardedPlan);
    expect(guardedCaptainIntent).toMatch(/If Captain can reach the chain:[^.]*Captain: Dodge \(1 action, Captain's turn, priority 40\)/);

    // Fallback-only Guard must not claim "No authored round command"
    const fallbackPlan = structuredClone(plan);
    for (const r of fallbackPlan.rounds) {
      r.primary.commands = r.primary.commands.filter(c => c.actor !== 'Guard');
      for (const o of r.overrides) o.node.commands = o.node.commands.filter(c => c.actor !== 'Guard');
    }
    fallbackPlan.continuing_commands = fallbackPlan.continuing_commands.filter(c => c.actor !== 'Guard');
    fallbackPlan.rounds[0].primary.fallback_commands.push(command('r1_guard_fb', 'Dodge', 90, 'Guard'));
    const guard = required(state.section_5_actors_structured).actors[1];
    const guardIntent = actorStatBlockIntent(guard, fallbackPlan);
    expect(guardIntent).not.toContain('No authored round command');
    expect(guardIntent).toContain('Fallback');
    expect(guardIntent).toContain("Guard: Dodge (1 action, Guard's turn, priority 90)");
  });

  it('S1: keeps a due option available through an independent matching override', () => {
    const plan = flowState().combat_plan;
    const round = plan.rounds[1];
    round.primary.when.events = [{ event: 'cut_chain', status: 'resolved' }];
    const overlay = round.overrides[0].node;
    overlay.when = observed('chain_reachable');
    overlay.applies_when = 'Captain can reach the chain';

    const primary = nodeFields(round.primary, plan);
    expect(primary[0][1]).not.toContain('Due if Cut the gate chain pending');
    expect(slots(primary)[0]?.[1] ?? '').toContain('Due action:');
    const override = fieldsText(nodeFields(overlay, plan));
    expect(override).toContain("Captain: Axe (1 action, Captain's turn, priority 0)");
    expect(override).toContain('Round 2 Slot 1 conditional event mechanics');
  });

  it('S1: lists a same-window execution only on its initiation round', () => {
    const state = flowState();
    const plan = state.combat_plan;
    const event = plan.events[0];
    event.major_consequence = false;
    event.due.after = 'same_window';
    event.initiation.command = null;
    event.initiation.no_cost_reason = 'Already braced at the chain.';
    plan.rounds[0].primary.when.events = [{ event: event.id, status: 'not_started' }];
    plan.bindings = bindPreparedRules(plan, state).bindings;
    expect(() => validateCombatPlan(plan, state, true)).not.toThrow();

    const lead = nodeFields(plan.rounds[0].primary, plan)[0][1];
    expect(lead).toContain('Due if Cut the gate chain pending (same window');
    expect(lead).toContain("Captain: Axe (1 action, Captain's turn, priority 0)");
    expect(lead).toContain("Captain: Dodge (1 action, Captain's turn, priority 40)");

    const first = advance(plan, emptyMemory(), {
      ...captainFrame(plan, 1), initiate: [event.id], results: { [event.id]: 'success' },
    });
    expect(first.selected).toEqual([event.execution.id]);
    expect(first.memory.events[event.id]?.status).toBe('resolved');
    const second = advance(plan, first.memory, captainFrame(plan, 2));
    expect(second.selected).toEqual(['round_two_captain']);
    expect(advance(plan, second.memory, captainFrame(plan, 3)).selected).toEqual(['overflow_captain']);

    for (const fields of [nodeFields(plan.rounds[1].primary, plan), terminalFields(plan)]) {
      expect(fieldsText(fields)).toContain("Captain: Dodge (1 action, Captain's turn, priority 40)");
      expect(fieldsText(fields)).not.toContain('Captain: Axe');
    }
  });

  it.each([
    ['S2: renders Setext headings on every surface', 'Captain\n-------\nArmor Class 16\nHit Points 65', ['Captain']],
    ['S2: renders blockquoted Setext headings on every surface', '> Captain\n> -------\n> Armor Class 16', ['Captain']],
    ['S6: closes a Markdown actor before an inline HTML heading',
      '### Captain\nArmor Class 16\n\n<section class="guard-section"><h3>Guard</h3><p>Armor Class 15</p></section>',
      ['Captain', 'Guard']],
    ['S6: keeps a nested HTML actor inside its section after a Markdown actor',
      '### Captain\nArmor Class 16\n\n<section class="guard-section">\n<h3>Guard</h3>\n<p>Armor Class 15</p>\n</section>',
      ['Captain', 'Guard']],
    ['S6: gives Legendary Guard a separate stat block despite the subsection keyword',
      '### Captain\nArmor Class 16\n\n<section class="guard-section"><h3>Legendary Guard</h3><p>Armor Class 15</p></section>',
      ['Captain', 'Legendary Guard']],
    ['S6: keeps nested actor actions in the same stat block',
      '### Captain\nArmor Class 16\n\n<section class="captain-actions"><h4>Actions</h4><p><strong>Axe:</strong> 1d8+3 slashing damage.</p></section>',
      ['Captain']],
    ['S6: keeps Captain Actions and Axe inside the Captain stat block',
      '### Captain\nArmor Class 16\n\n<section class="captain-actions"><h4>Captain Actions</h4><p><strong>Axe:</strong> 1d8+3 slashing damage.</p></section>',
      ['Captain']],
    ['S6: keeps mixed HTML and Markdown stat blocks in their own containers',
      '<section class="captain-section">\n<h3>Captain</h3>\n<p>Armor Class 16</p>\n</section>\n\n### Guard\n**Armor Class** 15',
      ['Captain', 'Guard']],
  ] as const)('%s', async (label, body, actors) => {
    const state = flowState();
    if (label.includes('Legendary Guard')) {
      required(state.section_5_actors_structured).actors[1].name = 'Legendary Guard';
      for (const command of flowCommands(state.combat_plan)) {
        if (command.actor === 'Guard') command.actor = 'Legendary Guard';
        if (command.window.actor === 'Guard') command.window.actor = 'Legendary Guard';
      }
    }
    state.styled_output = body;
    const live = mapEncounterResult(state).htmlContent;
    const archive = mapEncounterResult(structuredClone(state)).htmlContent;
    const standalone = await generateStandaloneHtml(body, 'actor-boundaries', '', state);
    for (const [surface, html] of Object.entries({ live, archive, sanitized: sanitizeHtml(live), standalone })) {
      const doc = new JSDOM(html).window.document;
      const blocks = [...doc.querySelectorAll('.stat-block')];
      expect(blocks.map(block => block.querySelector('h2, h3')?.textContent), `${label} — ${surface}`).toEqual(actors);
      expect(doc.querySelectorAll('[data-actor-intent="1"]'), surface).toHaveLength(actors.length);
      for (const [index, block] of blocks.entries()) {
        expect(block.querySelector('[data-actor-intent="1"]')?.textContent, surface).toContain(`${actors[index]}:`);
      }
      if (body.includes('guard-section')) {
        expect(doc.querySelector('.guard-section .stat-block')?.textContent, surface).toContain('Armor Class 15');
        expect(blocks[0].textContent, surface).not.toContain('Armor Class 15');
      }
      if (body.includes('captain-actions')) {
        expect(blocks[0].querySelector('.captain-actions')?.textContent ?? '', surface).toContain('Axe: 1d8+3 slashing damage.');
      }
      if (body.includes('captain-section')) {
        expect(doc.querySelector('.captain-section .stat-block')?.textContent, surface).toContain('Armor Class 16');
        expect(doc.querySelector('.captain-section')?.textContent, surface).not.toContain('Armor Class 15');
      }
    }
  });

  it('S2: supports .stat-block-name, single-quote classes, decoded HTML entities, and Markdown stat blocks in live/archive projection and standalone HTML', async () => {
    const state = flowState();
    // Rename Captain to include an ampersand that HTML/Markdown encodes as &amp;
    const renamed = 'Captain & Gardé';
    required(state.section_5_actors_structured).actors[0].name = renamed;
    const plan = state.combat_plan;
    for (const c of flowCommands(plan)) {
      if (c.actor === 'Captain') c.actor = renamed;
      if (c.window.actor === 'Captain') c.window.actor = renamed;
      if (c.source?.owner === 'Captain') c.source.owner = renamed;
    }
    for (const event of plan.events) {
      if (event.initiation.window.actor === 'Captain') event.initiation.window.actor = renamed;
      if (event.due.window.actor === 'Captain') event.due.window.actor = renamed;
    }
    for (const binding of plan.bindings) if (binding.source.owner === 'Captain') binding.source.owner = renamed;


    // 1. HTML with single-quoted classes, .stat-block-name, and &amp; entity
    const singleQuoteHtml = "<div class='stat-block'><p class='stat-block-name'>Captain &amp; Gard&eacute;</p><p><strong>Armor Class</strong> 16</p></div>";
    state.publisher_output = singleQuoteHtml;
    state.styled_output = singleQuoteHtml;

    const liveHtml = mapEncounterResult(state).htmlContent;
    const archivedHtml = mapEncounterResult(JSON.parse(JSON.stringify(state))).htmlContent;
    const standaloneHtml = await generateStandaloneHtml(state.styled_output, 's2-html', '', state);
    const sanitizedLive = sanitizeHtml(liveHtml);

    expect(liveHtml).toBe(archivedHtml);
    for (const [label, payload] of Object.entries({ liveHtml, archivedHtml, standaloneHtml, sanitizedLive })) {
      const doc = new JSDOM(payload).window.document;
      const blocks = [...doc.querySelectorAll('.stat-block')];
      expect(blocks, label).toHaveLength(1);
      const intent = doc.querySelector('.stat-block [data-actor-intent="1"]');
      expect(intent, label).not.toBeNull();
      expect(intent?.textContent ?? '', label).toContain('Captain & Gardé: Prepare Cut (1 action');
    }

    // 2. Markdown stat block in live/archive projection as well as standalone
    const mdBody = [
      '### Captain & Gardé',
      '**Armor Class** 16',
      '**Hit Points** 65',
      '**Axe:** Melee attack +5, 1d8+3 damage.',
    ].join('\n');
    state.publisher_output = mdBody;
    state.styled_output = mdBody;

    const liveMd = mapEncounterResult(state).htmlContent;
    const archivedMd = mapEncounterResult(JSON.parse(JSON.stringify(state))).htmlContent;
    const standaloneMd = await generateStandaloneHtml(state.styled_output, 's2-md', '', state);
    const sanitizedMd = sanitizeHtml(liveMd);

    expect(liveMd).toBe(archivedMd);
    expect(withCombatCardsHtml(liveMd, state.combat_plan, required(state.section_5_actors_structured).actors)).toBe(liveMd);
    for (const [label, payload] of Object.entries({ liveMd, archivedMd, standaloneMd, sanitizedMd })) {
      const doc = new JSDOM(payload).window.document;
      expect(doc.querySelectorAll('.stat-block'), label).toHaveLength(1);
      const intent = doc.querySelector('.stat-block [data-actor-intent="1"]');
      expect(intent, label).not.toBeNull();
      expect(intent?.textContent ?? '', label).toContain('Captain & Gardé: Prepare Cut (1 action');
    }
  });

  it('S3: structurally strips stale banners with nested divs and single-quoted marker attributes while preserving wrappers and sibling sections', () => {
    const state = flowState();
    const publisher = '<section class="sibling-rules"><h2>Sibling Rules</h2><p>Keep me.</p></section>';
    const mutated = [
      '<section class="sibling-rules"><h2>Sibling Rules</h2><p>Keep me.</p></section>',
      "<div class='stat-block'><h3>Captain</h3><div class='stat-block-intent' data-actor-intent='1'><div><span>STALE NESTED</span></div>STALE TRAILING</div><p><strong>Armor Class</strong> 16</p></div>",
      "<section data-combat-cards='1'><section>NESTED STALE CARD</section><h2>CORRUPTED CARDS</h2></section>",
      '<article class="framing"><div data-actor-intent="1">STALE IMPLICIT END</article>',
      '<section class="after-rules"><h2>After Rules</h2><p>Still here.</p></section>',
    ].join('\n');

    const composed = composeStyledEncounter(mutated, publisher, state.combat_plan, required(state.section_5_actors_structured).actors);
    const sanitized = sanitizeHtml(composed);

    for (const [label, html] of Object.entries({ composed, sanitized })) {
      expect(html, label).not.toContain('STALE NESTED');
      expect(html, label).not.toContain('STALE TRAILING');
      expect(html, label).not.toContain('STALE IMPLICIT END');
      expect(html, label).toContain('<article class="framing"></article>');
      expect(html, label).not.toContain('NESTED STALE CARD');
      expect(html, label).not.toContain('CORRUPTED CARDS');
      const doc = new JSDOM(html).window.document;
      expect(doc.querySelectorAll('[data-combat-cards="1"]'), label).toHaveLength(1);
      expect(doc.querySelectorAll('.stat-block [data-actor-intent="1"]'), label).toHaveLength(1);
      const statBlock = required(doc.querySelector('.stat-block'));
      expect(statBlock.textContent, label).toContain('Captain');
      expect(statBlock.textContent, label).toContain('Armor Class 16');
      expect(doc.querySelector('.sibling-rules')?.textContent, label).toContain('Keep me.');
      expect(doc.querySelector('.after-rules')?.textContent, label).toContain('Still here.');
    }
  });

  it('S4: retains carried permanent-disable rule when a later event initiation.command.when requires earlier event unavailable', () => {
    const state = flowState();
    const plan = state.combat_plan;
    const second = structuredClone(plan.events[0]);
    second.id = 'second_cut';
    second.name = 'Second chain cut';
    second.slot = 2;
    second.when = { facts: [], events: [] };
    required(second.initiation.command).id = 'prepare_second';
    required(second.initiation.command).priority = 12;
    required(second.initiation.command).when = { facts: [], events: [{ event: 'cut_chain', status: 'unavailable' }] };
    second.execution.id = 'execute_second';
    second.execution.priority = 1;
    plan.events.push(second);
    plan.rounds[1].primary.initiates.push(second.id);
    expect(() => validateCombatPlan(plan, state, true)).not.toThrow();

    const r2Slot = slots(nodeFields(plan.rounds[1].primary, plan))[0][1];
    expect(r2Slot).toContain('Permanently disable unstarted: Players bypass the gate');
    expect(r2Slot).toContain('Abandon this unstarted attempt once the gate is bypassed.');

    // The disable is still actionable on an unstarted path, even without a due attempt.
    const round = plan.rounds[1];
    round.primary.initiates = [];
    round.primary.when.events.push({ event: 'cut_chain', status: 'not_started' });
    round.overrides[0].node.initiates = [second.id];
    expect(() => validateCombatPlan(plan, state, true)).not.toThrow();
    const unstarted = slots(nodeFields(round.primary, plan))[0][1];
    expect(unstarted).toContain('Permanently disable unstarted: Players bypass the gate');
    expect(unstarted).not.toContain('Due action:');
  });

  it.each(['unstarted override', 'expired with override', 'expired without override'] as const)(
    'S4: preserves the disable that unlocks primary initiation (%s)', scenario => {
    const sameWindow = scenario !== 'unstarted override';
    const state = flowState();
    const plan = state.combat_plan;
    const first = plan.events[0];
    const second = structuredClone(first);
    second.id = 'second_cut';
    second.name = 'Second chain cut';
    second.slot = 2;
    second.cancellations = second.cancellations.filter(c => c.scope !== 'disable_before_initiation');
    const prepare = required(second.initiation.command);
    prepare.id = 'prepare_second';
    prepare.priority = 12;
    prepare.when.events = [{ event: first.id, status: 'unavailable' }];
    second.execution.id = 'execute_second';
    second.execution.priority = 1;
    plan.events.push(second);

    const round = plan.rounds[1];
    round.primary.when.events = [{ event: first.id, status: 'unavailable' }];
    round.primary.initiates = [second.id];
    round.overrides[0].node.when = sameWindow
      ? observed('escape_blocked')
      : { facts: [], events: [{ event: first.id, status: 'not_started' }] };
    if (scenario === 'expired without override') {
      const removed = required(round.overrides.pop()).node.id;
      for (const node of [plan.rounds[0].primary, ...plan.rounds[0].overrides.map(entry => entry.node)]) {
        for (const transition of node.transitions) {
          if (transition.target === removed) transition.target = round.primary.id;
        }
      }
    }
    if (sameWindow) {
      first.major_consequence = false;
      first.due.after = 'same_window';
      first.initiation.command = null;
      first.initiation.no_cost_reason = 'Already braced at the chain.';
      plan.bindings = bindPreparedRules(plan, state).bindings;
    }
    expect(() => validateCombatPlan(plan, state, true)).not.toThrow();

    const frame = captainFrame(plan, 2);
    const result = advance(plan, emptyMemory(), {
      ...frame, facts: { ...frame.facts, gate_bypassed: true }, initiate: [second.id],
    });
    expect(result.selected).toEqual([prepare.id]);
    expect(result.memory.events[first.id]?.status).toBe('unavailable');
    expect(result.memory.events[second.id]?.status).toBe('pending');

    const firstSlot = slots(nodeFields(round.primary, plan)).find(([label]) => label.startsWith('Slot 1 '));
    expect(firstSlot?.[1] ?? '').toContain('Permanently disable unstarted: Players bypass the gate');
    expect(firstSlot?.[1] ?? '').not.toContain('Due action:');
  });

  it('S5: keeps override-initiated event compact with cost upfront once per context, short usable override reference across exports, and no duplicate VTT action allowances', async () => {
    const state = flowState();
    const plan = state.combat_plan;
    plan.rounds[0].primary.initiates = [];
    const override = plan.rounds[0].overrides[0].node;
    override.initiates = ['cut_chain'];
    override.when = observed('escape_blocked');
    override.applies_when = 'River route blocked';
    required(plan.events[0].initiation.command).priority = 1;
    expect(() => validateCombatPlan(plan, state, true)).not.toThrow();

    const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
    const ovFields = nodeFields(override, plan);
    const ovWordCount = words(ovFields.map(([, v]) => v).join(' '));
    expect(ovWordCount).toBeLessThan(148);
    expect(fieldsText(ovFields)).toContain('Round 1 Slot 1 conditional event mechanics');
    expect(fieldsText(ovFields)).toContain('[cut_chain]');

    const html = renderCombatCardsHtml(plan);
    const doc = new JSDOM(html).window.document;
    const art1 = doc.querySelectorAll('article')[0];
    const det1 = required(art1.querySelector('details'));
    const costPattern = /Captain: Prepare Cut \(1 action, Captain's turn, priority 1\)/g;
    expect((det1.textContent || '').match(costPattern)).toHaveLength(1);
    expect((art1.textContent || '').match(costPattern)).toHaveLength(1);
    // Full procedure lives once on the Round 1 card, not duplicated inside override details
    expect((art1.textContent || '').match(/Preparation:/g)).toHaveLength(1);
    expect(det1.textContent).not.toContain('Preparation:');

    // Short usable override reference survives every export
    const standalone = await generateStandaloneHtml('<h1>Gate</h1>', 's5-override', '', state);
    const exportsMap = {
      html,
      markdown: renderCombatCardsMarkdown(plan),
      vtt: buildVttMarkdown(state),
      obsidian: buildObsidianMarkdown(state),
      flowText: renderCombatFlowText(plan),
      flowDownload: renderCombatDownload(plan),
      standalone,
      live: mapEncounterResult(state).htmlContent,
    };
    for (const [name, out] of Object.entries(exportsMap)) {
      expect(plain(out), name).toContain('Round 1 Slot 1 conditional event mechanics');
    }

    // Standard Round 1 primary initiating cut_chain shows initiation cost once in Round 1 article
    const stdPlan = flowState().combat_plan;
    const stdArt1 = new JSDOM(renderCombatCardsHtml(stdPlan)).window.document.querySelectorAll('article')[0];
    expect((stdArt1.textContent || '').match(/Captain: Prepare Cut \(1 action, Captain's turn, priority 10\)/g)).toHaveLength(1);

    // VTT Actor Run Sheet must not duplicate authoritative action allowances
    const econState = flowState();
    required(econState.section_5_actors_structured).actors[0].action_economy = [
      { kind: 'legendary', uses_per_round: 2, ability_indices: [0], trigger: 'End of another creature turn' },
    ];
    const econText = actorEconomyText(required(econState.section_5_actors_structured).actors[0]);
    const vttWithEcon = buildVttMarkdown(econState);
    const captainRunSheet = vttWithEcon.slice(
      vttWithEcon.indexOf('### Captain'),
      vttWithEcon.indexOf('### Guard')
    );
    expect(captainRunSheet.split(econText).length - 1).toBe(1);
  });
});
