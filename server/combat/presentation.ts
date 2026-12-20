import { marked } from 'marked';
import { load } from 'cheerio';
import { executionRules, combatNodes, EVENT_RULES, type CombatPlan, type CombatNode } from './schema.js';
import { compactFields, overrideSummary } from './validation.js';
import {
  actorStatBlockIntent,
  continuingImmediateLead,
  eventFields,
  preparedFields,
  guardText,
  inlineSlotFields,
  SHARED_CARD_RULES,
  type StatBlockActor,
} from './flowPresentation.js';

const htmlEscapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => htmlEscapes[c] ?? c);
const markdownText = (s: string) => escapeHtml(s).replace(/([\\`*_\[\]{}|])/g, '\\$1').replace(/\r?\n/g, ' ');
const cardLineLabel = /^(Preparation|Warning|Due action|Interruption|Intent|Success|Failure|Prevent initiation \(temporary\)|Cancel pending|Permanently disable unstarted):/;
const linkCardRefsHtml = (escaped: string) =>
  escaped
    .replace(/\bShared rules\b/g, '<a href="#combat-shared-rules">Shared rules</a>')
    .replace(/\bRound (\d+) Slot (\d+) conditional event mechanics\b/g, '<a href="#round-$1-slot-$2">Round $1 Slot $2 conditional event mechanics</a>');

const parseFragment = (html: string) => load(html, { sourceCodeLocationInfo: true }, false);

function stripMarkedElementsHtml(html: string): string {
  if (!/data-(?:combat-cards|actor-intent)/i.test(html)) return html;
  const $ = parseFragment(html);
  const ranges = $('[data-combat-cards], [data-actor-intent]').toArray().flatMap(element => {
    const location = element.sourceCodeLocation;
    if (!location) return [];
    let end = location.endOffset;
    // An implicit close can include the ancestor's closing tag in the reported span.
    if (!location.endTag) {
      for (const parent of $(element).parents().toArray()) {
        const close = parent.sourceCodeLocation?.endTag?.startOffset;
        if (close !== undefined && close > location.startOffset) end = Math.min(end, close);
      }
    }
    return [{ start: location.startOffset, end }];
  }).sort((a, b) => a.start - b.start);
  let out = '';
  let offset = 0;
  for (const { start, end } of ranges) {
    if (start < offset) continue;
    out += html.slice(offset, start);
    offset = end;
  }
  return out + html.slice(offset);
}

function instructionLine(line: string, markdown: boolean): string {
  const label = cardLineLabel.exec(line)?.[0];
  if (markdown) {
    return label ? `**${markdownText(label)}**${markdownText(line.slice(label.length))}` : markdownText(line);
  }
  const rest = label ? linkCardRefsHtml(escapeHtml(line.slice(label.length))) : linkCardRefsHtml(escapeHtml(line));
  return label ? `<strong>${escapeHtml(label)}</strong>${rest}` : rest;
}

export function nodeFields(node: CombatNode, plan?: CombatPlan): [string, string][] { return compactFields(node, plan); }
export function openingFields(plan: CombatPlan): [string, string][] {
  return [
    ['Opening', plan.opening], ['Enemy objective', plan.enemy_objective], ['Starting positions', plan.starting_positions],
    ...plan.objectives.map(o => [`Objective: ${o.name}`, o.mechanics] as [string, string]),
    ...(plan.objective_counter ? [['Visible counter', `${plan.objective_counter.name} (0–${plan.objective_counter.maximum}): ${plan.objective_counter.rule}`] as [string, string]] : []),
  ];
}

export function terminalFields(plan: CombatPlan): [string, string][] {
  const terminals: [string, string][] = plan.version === 2
    ? plan.terminals.map(t => {
        const cond = guardText(t.when, plan);
        const desc = t.condition.replace(/\.$/, '').trim();
        const prefix = cond.trim().toLowerCase() === desc.toLowerCase() ? desc : `${desc}. ${cond}`;
        return [`Exit ${t.id}`, `${prefix} → ${t.outcome}`];
      })
    : plan.terminals.map(t => [`Exit ${t.id}`, `${t.condition} → ${t.outcome}`]);
  if (plan.version !== 2) return [...terminals, ['Beyond planned rounds', plan.continuing_combat]];
  return [
    ...terminals,
    ['Immediate intent & cost', continuingImmediateLead(plan)],
    ['Pending beyond horizon', 'Keep original event records, cancellations and due windows from recorded initiation (see Shared rules).'],
    ...inlineSlotFields(plan, plan.rounds.length + 1),
  ];
}

export function eventInstructionFields(plan: CombatPlan, expanded = false): [string, string][] {
  return plan.version === 2 ? [...plan.events.flatMap(e => [...eventFields(e, plan), ...(expanded ? [[`Event details: ${e.name}`, e.details] as [string, string]] : [])]), ...preparedFields(plan)] : [];
}

function fieldsMarkdown(fields: [string, string][], lines = false) {
  return fields.map(([label, value]) => `- **${markdownText(label)}:** ${lines ? value.split('\n').map(line => instructionLine(line, true)).join('  \n  ') : markdownText(value)}`).join('\n');
}

function overrideBodyFields(node: CombatNode, plan: CombatPlan): [string, string][] {
  const fields = nodeFields(node, plan);
  return plan.version === 2 ? fields.filter(([label]) => label !== 'Immediate intent & cost') : fields;
}

function expandedNode(node: CombatNode, plan: CombatPlan): string {
  return `${fieldsMarkdown(overrideBodyFields(node, plan), plan.version === 2)}\n- **Mechanical details:** ${markdownText(node.details)}`;
}

const manualRecords = (plan: CombatPlan) => eventInstructionFields(plan).filter(([label]) => label === 'Event / manual record');
const referenceFields = (plan: CombatPlan, expanded = false) => eventInstructionFields(plan, expanded).filter(([label]) => label !== 'Event / manual record');
const exitFields = (plan: CombatPlan) => terminalFields(plan).filter(([label]) => label.startsWith('Exit '));
const continuingFields = (plan: CombatPlan) => terminalFields(plan).filter(([label]) => !label.startsWith('Exit '));

export function renderCombatCardsMarkdown(plan: CombatPlan, expanded = false): string {
  const blocks = plan.version === 2
    ? [
        '## Combat Round Cards', fieldsMarkdown(openingFields(plan)),
        '### Shared rules',
        '#### Execution order', ...executionRules(plan).map((s, i) => `${i + 1}. ${s}`),
        '#### Event rules and manual records', ...[...EVENT_RULES, ...SHARED_CARD_RULES].map(s => `- ${markdownText(s)}`), fieldsMarkdown(manualRecords(plan)),
        expanded
          ? `#### Complete event rules and prepared mechanics\n\n${fieldsMarkdown(referenceFields(plan, true))}`
          : `<details>\n<summary>Complete event rules and prepared mechanics</summary>\n\n${fieldsMarkdown(referenceFields(plan))}\n\n</details>`,
        '### End the fight when', fieldsMarkdown(exitFields(plan)),
      ]
    : [
        '## Combat Round Cards', fieldsMarkdown(openingFields(plan)),
        '### Execution order', ...executionRules(plan).map((s, i) => `${i + 1}. ${s}`),
        '### End the fight when', fieldsMarkdown(terminalFields(plan)),
      ];
  for (const round of plan.rounds) {
    blocks.push(`### Round ${round.round}`, fieldsMarkdown(nodeFields(round.primary, plan), plan.version === 2));
    if (expanded) blocks.push(`**Mechanical details:** ${markdownText(round.primary.details)}`);
    for (const override of [...round.overrides].sort((a, b) => a.priority - b.priority)) {
      const heading = `Override ${override.priority}: ${markdownText(override.node.applies_when)}`;
      blocks.push(expanded
        ? `#### ${heading}\n\n${markdownText(overrideSummary(override.node, plan))}\n\n${expandedNode(override.node, plan)}`
        : `<details>\n<summary>${heading} — ${markdownText(overrideSummary(override.node, plan))}</summary>\n\n${expandedNode(override.node, plan)}\n\n</details>`);
    }
  }
  if (plan.version === 2) blocks.push('### Continuing combat', fieldsMarkdown(continuingFields(plan), true));
  return blocks.join('\n\n');
}

function fieldsHtml(fields: [string, string][], lines = false, roundNumber?: number) {
  const renderLines = (value: string) => value.split('\n').map(line => instructionLine(line, false)).join('<br>\n');
  return `<dl>${fields.map(([label, value]) => {
    const slotMatch = /^Slot (\d+) conditional event mechanics$/.exec(label);
    const conditionalEvents = lines && Boolean(slotMatch);
    const dtId = roundNumber !== undefined && slotMatch ? ` id="round-${roundNumber}-slot-${slotMatch[1]}"` : '';
    const body = conditionalEvents
      ? value.split('\n\n').map(event => `<p>${renderLines(event)}</p>`).join('\n\n')
      : lines ? renderLines(value) : linkCardRefsHtml(escapeHtml(value));
    return `<dt${dtId}><strong>${escapeHtml(label)}</strong></dt><dd>${body}</dd>`;
  }).join('')}</dl>`;
}

export function renderCombatCardsHtml(plan: CombatPlan): string {
  const sharedRulesHtml = plan.version === 2
    ? `<div role="region" aria-labelledby="combat-shared-rules" data-shared-rules="1"><h3 id="combat-shared-rules">Shared rules</h3>
<h4>Execution order</h4><ol>${executionRules(plan).map(p => `<li>${escapeHtml(p)}</li>`).join('')}</ol>
<h4>Event rules and manual records</h4><ul>${[...EVENT_RULES, ...SHARED_CARD_RULES].map(s => `<li>${escapeHtml(s)}</li>`).join('')}</ul>${fieldsHtml(manualRecords(plan))}<details><summary>Complete event rules and prepared mechanics</summary>${fieldsHtml(referenceFields(plan))}</details></div>`
    : `<h3>Execution order</h3><ol>${executionRules(plan).map(p => `<li>${escapeHtml(p)}</li>`).join('')}</ol>`;
  return `<section data-combat-cards="1"><h2>Combat Round Cards</h2>${fieldsHtml(openingFields(plan))}
${sharedRulesHtml}
<h3>End the fight when</h3>${fieldsHtml(plan.version === 2 ? exitFields(plan) : terminalFields(plan))}
${plan.rounds.map(r => `<article><h3>Round ${r.round}</h3>${fieldsHtml(nodeFields(r.primary, plan), plan.version === 2, r.round)}${[...r.overrides].sort((a, b) => a.priority - b.priority).map(o => `<details><summary>Override ${o.priority}: ${escapeHtml(o.node.applies_when)} — ${escapeHtml(overrideSummary(o.node, plan))}</summary>${fieldsHtml(overrideBodyFields(o.node, plan), plan.version === 2)}<p>${escapeHtml(o.node.details)}</p></details>`).join('')}</article>`).join('')}${plan.version === 2 ? `<h3>Continuing combat</h3>${fieldsHtml(continuingFields(plan), true)}` : ''}</section>`;
}

export function stripCombatCardsHtml(content: string): string {
  return stripMarkedElementsHtml(content
    .replace(/<!-- COMBAT_CARDS_START -->[\s\S]*?<!-- COMBAT_CARDS_END -->/g, '')
    .replace(/<!-- COMBAT_CARDS_(?:START|END) -->/g, ''));
}

const SUBHEADER_WHITELIST = ['action', 'trait', 'legendary', 'reaction', 'bonus', 'lair', 'spell', 'description', 'stat', 'ability'];
const GLOBAL_ANCHORS = ['tactical', 'hazards', 'vtt', 'obsidian', 'notes', 'summary', 'background', 'hook'];
const MECHANICAL_KEYWORDS = ['armor class', 'hit points', 'speed', 'str', 'dex', 'con', 'int', 'wis', 'cha', 'saving throws', 'skills', 'senses', 'languages', 'challenge', 'damage resistances', 'damage immunities', 'condition immunities', 'vulnerabilities'];

function wrapStatBlocksHtml(html: string, actors: readonly Pick<StatBlockActor, 'name'>[]): string {
  const $ = parseFragment(html);
  const headingSelector = 'h2, h3, h4, .stat-block-name';
  const actorLabels = actors.map(actor => normalizeActorLabel(actor.name)).filter(Boolean).sort((a, b) => b.length - a.length);
  const insertions: { offset: number; markup: string }[] = [];
  let wrappedThrough = 0;

  const isActorSubheading = (label: string) =>
    !GLOBAL_ANCHORS.some(anchor => label.includes(anchor)) && SUBHEADER_WHITELIST.some(word => label.includes(word));
  const hasMechanics = (markup: string, text: string) =>
    /\d+d\d+/i.test(text) ||
    MECHANICAL_KEYWORDS.some(keyword => text.toLowerCase().includes(keyword)) ||
    /<(strong|b)>[^<]*[.:]<\/\1>/i.test(markup);

  for (const heading of $(headingSelector).toArray()) {
    const location = heading.sourceCodeLocation;
    if (!location || location.startOffset < wrappedThrough || $(heading).closest('.stat-block').length) continue;

    const title = normalizeActorLabel($(heading).text());
    const currentActor = actorLabels.find(actor => matchesActorLabel(title, actor));
    let end = location.endOffset;
    let hasNearbyMechanics = false;
    let sparseCount = 0;
    for (let sibling = heading.nextSibling; sibling; sibling = sibling.nextSibling) {
      const loc = sibling.sourceCodeLocation;
      if (!loc) break;
      const markup = html.slice(loc.startOffset, loc.endOffset);
      if (/^<!--\s*(TACTICAL BRIEFING|MECHANICAL APPENDIX|BATTLEFIELD SETUP|COMBAT_CARDS)/i.test(markup)) break;
      const element = $(sibling);
      const text = element.text().trim();
      if (element.is('.stat-block, .stat-block-name') || element.find('.stat-block, .stat-block-name').length) break;
      const siblingHeadings = element.is(headingSelector) ? element.toArray() : element.find(headingSelector).toArray();
      if (siblingHeadings.some(child => {
        const label = normalizeActorLabel($(child).text());
        const namedActor = actorLabels.find(actor => matchesActorLabel(label, actor));
        // A subsection such as "Captain Actions" can repeat its own block's actor name.
        return !isActorSubheading(label) || (namedActor !== undefined && (namedActor !== currentActor || namedActor === label));
      })) break;

      if (hasMechanics(markup, text)) {
        hasNearbyMechanics ||= loc.startLine <= location.endLine + 7;
        sparseCount = 0;
      } else if (element.is('p') && ++sparseCount >= 2) {
        break;
      }
      end = loc.endOffset;
    }

    if (!hasNearbyMechanics) continue;
    insertions.push(
      { offset: location.startOffset, markup: '<div class="stat-block">\n' },
      { offset: end, markup: '\n</div>\n' },
    );
    wrappedThrough = end;
  }

  let offset = 0;
  let out = '';
  for (const insertion of insertions) {
    out += html.slice(offset, insertion.offset) + insertion.markup;
    offset = insertion.offset;
  }
  return out + html.slice(offset);
}

function dedentHtmlLinesForMarkdown(input: string): string {
  let inFence = false;
  return input
    .split('\n')
    .map(line => {
      if (/^[ \t]{0,3}(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (!inFence && /^[ \t]{4,}<\/?(?:div|section|article|header|footer|aside|main|nav|table|thead|tbody|tr|th|td|ul|ol|li|dl|dt|dd|details|summary|p|h[1-6]|blockquote|hr|!--)\b/i.test(line)) {
        return line.trimStart();
      }
      return line;
    })
    .join('\n');
}

function hasMarkdownStatOrHeadingSyntax(content: string): boolean {
  if (/^[ \t]{0,3}#{1,6}[ \t]+\S/m.test(content) || /(^|[\s(>])\*\*[^*\n]+\*\*/.test(content)) return true;
  if (!/^[ \t>]*(?:=+|-+)[ \t]*\r?$/m.test(content)) return false;

  let hasHeading = false;
  marked.walkTokens(marked.lexer(content), token => {
    if (token.type === 'heading') hasHeading = true;
  });
  return hasHeading;
}

/** Shared normalization for live/archive projection and standalone HTML export. */
export function normalizeEncounterBodyHtml(
  content: string,
  options: {
    parseMarkdown?: 'auto' | 'always';
    stripCombatCards?: boolean;
    addDropCap?: boolean;
    actors?: readonly Pick<StatBlockActor, 'name'>[];
  } = {}
): string {
  let work = options.stripCombatCards !== false ? stripCombatCardsHtml(content) : content;
  const shouldParseMarkdown =
    options.parseMarkdown === 'always' ||
    (options.parseMarkdown === 'auto' && hasMarkdownStatOrHeadingSyntax(work));

  if (shouldParseMarkdown) {
    work = marked.parse(dedentHtmlLinesForMarkdown(work), { async: false }) as string;
    work = work.replace(/(<!--[\s\S]*?-->)(<h[2-4]\b)/gi, '$1\n$2');
  }

  if (options.addDropCap && work.includes('<p>')) {
    work = work.replace('<p>', '<p class="drop-cap">');
  }

  return wrapStatBlocksHtml(work, options.actors ?? []);
}

function normalizeActorLabel(name: string): string {
  return name.replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function matchesActorLabel(heading: string, actor: string): boolean {
  return heading === actor || (heading.startsWith(actor) && /^[\s(:—–\-|]/.test(heading.slice(actor.length)));
}

function injectStatBlockIntentHtml(content: string, plan: CombatPlan, actors?: StatBlockActor[]): string {
  if (plan.version !== 2 || !actors?.length) return content;
  const $ = parseFragment(content);
  const names = actors.map(actor => ({ actor, label: normalizeActorLabel(actor.name) }))
    .filter(({ label }) => label).sort((a, b) => b.label.length - a.label.length);
  const insertions: { offset: number; html: string }[] = [];

  for (const block of $('.stat-block').toArray()) {
    const candidates = $(block).find('.stat-block-name, h2, h3, h4').toArray()
      .filter(element => $(element).closest('.stat-block').get(0) === block);
    const named = candidates.filter(element => $(element).hasClass('stat-block-name'));
    for (const anchor of named.length ? named : candidates) {
      const offset = anchor.sourceCodeLocation?.endTag?.endOffset;
      if (offset === undefined) continue;
      const text = normalizeActorLabel($(anchor).text());
      const match = names.find(({ label }) => matchesActorLabel(text, label));
      if (!match) continue;
      const summary = actorStatBlockIntent(match.actor, plan).split('\n').map(line => linkCardRefsHtml(escapeHtml(line))).join('<br>\n');
      insertions.push({ offset, html: `<div class="stat-block-intent" data-actor-intent="1"><strong>Immediate intent &amp; cost:</strong><br>\n${summary}</div>` });
      break;
    }
  }

  let offset = 0;
  let out = '';
  for (const insertion of insertions.sort((a, b) => a.offset - b.offset)) {
    out += content.slice(offset, insertion.offset) + insertion.html;
    offset = insertion.offset;
  }
  return out + content.slice(offset);
}

export function withCombatCardsHtml(content: string, plan?: CombatPlan, actors?: StatBlockActor[]): string {
  if (!plan) return content;
  // Remove any prior or Stylist-corrupted combat cards / actor intent banners before re-inserting authoritative blocks.
  const clean = injectStatBlockIntentHtml(stripCombatCardsHtml(content), plan, actors);
  return `${clean.trimEnd()}\n<!-- COMBAT_CARDS_START -->\n${renderCombatCardsHtml(plan)}\n<!-- COMBAT_CARDS_END -->`;
}

/** Preserve code-authored GM sections, shared rules, stat-block intent, and combat cards outside the model's style pass. */
export function composeStyledEncounter(content: string, publisher: string, plan?: CombatPlan, actors?: StatBlockActor[]): string {
  const extract = (name: string, last = false) => {
    const start = `<!-- ${name} START -->`;
    const end = `<!-- ${name} END -->`;
    const begin = last ? publisher.lastIndexOf(start) : publisher.indexOf(start);
    const finish = publisher.indexOf(end, begin);
    return begin >= 0 && finish >= begin ? publisher.slice(begin, finish + end.length) : '';
  };
  const body = stripCombatCardsHtml(content)
    .replace(/<!-- TACTICAL BRIEFING START -->[\s\S]*?<!-- TACTICAL BRIEFING END -->/g, '')
    .replace(/<!-- MECHANICAL APPENDIX START -->[\s\S]*?<!-- MECHANICAL APPENDIX END -->/g, '')
    .replace(/<!-- BATTLEFIELD SETUP START -->[\s\S]*?<!-- BATTLEFIELD SETUP END -->/g, '');
  return withCombatCardsHtml([extract('TACTICAL BRIEFING'), body.trim(), extract('MECHANICAL APPENDIX', true), extract('BATTLEFIELD SETUP', true)].filter(Boolean).join('\n\n'), plan, actors);
}

export function graphEntries(plan: CombatPlan) {
  return [
    ...plan.rounds.flatMap(r => [r.primary, ...[...r.overrides].sort((a, b) => a.priority - b.priority).map(o => o.node)].map(n => {
      const actions = n.commands.map(c => `${c.actor}: ${c.ability}`);
      if (plan.version === 2) actions.push(...(n as import('./contracts.js').FlowNode).initiates.map(id => `Prepare: ${plan.events.find(e => e.id === id)?.name ?? id}`));
      return { id: n.id, label: plan.version === 2 ? `Round ${r.round}: ${actions.join('; ') || n.directive}` : `Round ${r.round}: ${n.goal}`,
        caption: n === r.primary ? 'Default' : n.applies_when, round: r.round };
    })),
    ...plan.terminals.map(t => ({ id: t.id, label: `Exit: ${t.outcome}`, caption: 'Check at any time', round: plan.rounds.length + 1 })),
    { id: 'continuing_combat', label: 'Beyond planned rounds', caption: 'Keep pending due windows', round: plan.rounds.length + 1 },
  ];
}

export function renderCombatMermaid(plan: CombatPlan): string {
  // Numeric generated IDs and encoded labels prevent model text becoming syntax.
  const entries = graphEntries(plan);
  const ids = new Map(entries.map((n, i) => [n.id, `n${i}`]));
  const label = (s: string) => s.replace(/[^a-zA-Z0-9 .,;:_-]/g, c => `#${c.codePointAt(0)};`);
  return ['flowchart TD', ...entries.map(n => `  ${ids.get(n.id)}["${label(plan.version === 2 ? `${n.label} — ${n.caption}` : n.label)}"]`),
    ...combatNodes(plan).flatMap(n => n.transitions.map(t => `  ${ids.get(n.id)} -->|"${label(t.condition)}"| ${ids.get(t.target)}`)),
  ].join('\n');
}

export function renderCombatFlowText(plan: CombatPlan): string {
  return `${renderCombatCardsMarkdown(plan, true)}\n\n## Graph transitions\n\n${combatNodes(plan).map(n => `### ${n.id}\n${n.transitions.map(t => `- ${markdownText(t.condition)} → ${t.target}`).join('\n')}`).join('\n\n')}`;
}
export function renderCombatDownload(plan: CombatPlan): string {
  return `# Combat Flow\n\n\`\`\`mermaid\n${renderCombatMermaid(plan)}\n\`\`\`\n\n${renderCombatFlowText(plan)}\n`;
}
