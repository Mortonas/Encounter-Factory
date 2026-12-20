import { z } from 'zod';
import type { Actor, CartographerOutput, FullPipelineState, MechanicsBlock } from '../types.js';
import type { CombatPlanV2 } from './contracts.js';

export const StageStatusSchema = z.enum(['specified', 'missing', 'not_applicable']);

export const SocialExitStagesSchema = z.object({
  acquire_leverage: StageStatusSchema,
  attempt_negotiation: StageStatusSchema,
  failed_negotiation: StageStatusSchema,
  terminal_exit: StageStatusSchema,
}).strict();

export const SocialLeverageAuditSchema = z.object({
  applicability: z.enum(['applicable', 'not_applicable']),
  leverage_signals: z.array(z.string()),
  stages: SocialExitStagesSchema,
  multi_character_contribution: z.enum(['described', 'single_path_or_unspecified', 'not_applicable']),
  issues: z.array(z.string()),
}).strict();

export const MotiveFallbackAuditSchema = z.object({
  enemy_motive: z.string(),
  motive_clarity: z.enum(['described', 'requires_review']),
  role_cooperation: z.enum(['described', 'not_required', 'requires_review']),
  fallback_legality: z.enum(['legal', 'violation']),
  issues: z.array(z.string()),
}).strict();

export const MotiveSocialAuditSchema = z.object({
  version: z.literal(1),
  social_leverage: SocialLeverageAuditSchema,
  motive_fallback: MotiveFallbackAuditSchema,
  violations: z.array(z.string()),
  advisories: z.array(z.string()),
  summary: z.string(),
}).strict();

export type MotiveSocialAudit = z.infer<typeof MotiveSocialAuditSchema>;

const ILLEGAL_FALLBACK_RULES: { label: string; pattern: RegExp }[] = [
  {
    label: 'Fallback/bypass grants extra or unauthored actions/resources',
    pattern: /(?<=\b(?:on|when|if|after)\s+[^.;!?\n]{0,40}\b(?:bypass\w*|disrupt(?:ion|ed|s)?|fail(?:ed|ure|s)?(?:\s+negotiation)?|fallback|invalidat(?:ed|ion))\b[^.;!?\n]{0,90})\b(?:gain|gains|grant|grants|take|takes|gets?|receives?)\s+(?:an?\s+)?(?:(?:extra|free|additional)\s+(?:action|actions|bonus\s+action|bonus\s+actions|reaction|reactions|turn|turns|legendary\s+actions?)|bonus\s+(?:reaction|reactions|turn|turns|legendary\s+actions?))\b/i,
  },
  {
    label: 'Improvisation or dirty trick invents extra actions or unauthored abilities',
    pattern: /\b(?:improvis\w+|dirty\s+trick|unexpected\s+bypass)\b[^.;!?\n]{0,90}?\b((?:(?:grant|gain|take|receive|get)\w*\s+(?:an?\s+)?)?(?:(?:extra|free|additional)\s+(?:action|actions|bonus\s+action|bonus\s+actions|reaction|reactions|turn|turns|ability|abilities)|bonus\s+(?:reaction|reactions|turn|turns|ability|abilities)))\b|\b(invent\w*)\s+(?:a\s+|an\s+)?new\s+(?:ability|action|attack|spell|reaction)\b/i,
  },
  {
    label: 'Fallback/bypass restores lost advantages, spent resources, or cancelled events',
    pattern: /(?<=\b(?:bypass(?:ed)?|disrupt(?:ed|ion)?|fallback|failed\s+negotiation)\b[^.;!?\n]{0,90})\b(?:restore|restores|regain|regains|reset|resets|refill|refills|undo|undoes|revive|revives)\b[^.;!?\n]{0,60}?\b(?:spent|used|lost|cancelled|completed|full\s+(?:hp|hit\s+points)|all\s+(?:hp|hit\s+points)|objective|objectives|advantage|advantages|event|events|resource|resources|scene)\b/i,
  },
  {
    label: 'Regaining lost advantages or reviving cancelled attempts',
    pattern: /\b(?:regain|regains|restore|restores|reset|resets|refill|refills|undo|undoes|revive|revives)\s+(?:any\s+|all\s+|their\s+|its\s+|his\s+|her\s+)?(?:lost\s+advantages?|spent\s+resources?|spent\s+actions?|used\s+reactions?|cancelled\s+(?:events?|attempts?)|completed\s+objectives?)\b/i,
  },
  {
    label: 'Bypass/fallback accelerates a consequence past its tell or response window',
    pattern: /(?<=\b(?:bypass(?:ed)?|disrupt(?:ed|ion)?|fallback|failed\s+negotiation)\b[^.;!?\n]{0,90})\bimmediately\s+trigger(?:s|ing)?\s+(?:the\s+)?(?:alarm|collapse|consequence|event|hazard|trap|ritual|reinforcements?|summon\w*|effect)\b|\bskip(?:s|ping)?\s+(?:the\s+)?(?:tell|warning|response\s+window)\b|\b(?:trigger|triggers|triggering|resolve|resolves|resolving)\s+(?:the\s+)?[a-z0-9_-]+(?:\s+[a-z0-9_-]+){0,3}\s+(?:early|immediately)\s+without\s+(?:a\s+)?(?:tell|warning|response\s+window)\b|\baccelerat(?:e|es|ing)\s+[^.;!?\n]{1,60}\b(?:past|ahead\s+of)\s+(?:its\s+|the\s+)?(?:tell|due(?:\s+round)?|response\s+window)\b/i,
  },
];

const AUTOMATIC_SURRENDER_RULES: { label: string; pattern: RegExp }[] = [
  {
    label: 'Conflates HP threshold with automatic surrender instead of a motive-anchored exit',
    pattern: /\b(?:automatically|immediately)\s+(?:surrender(?:s|ed|ing)?|conced(?:e|es|ed|ing)|yields?|ends?\s+(?:the\s+)?(?:combat|fight|encounter))\s+(?:when|at|once)\s+(?:\d+%\s*)?(?:the\s+)?(?:(?:boss|anchor|enemy|enemies)\s+)?(?:hp|ehp|hit\s+points?)\b/i,
  },
  {
    label: 'Treats a boss HP percentage as automatic surrender',
    pattern: /(?<=\b(?:(?:at|below|under|reaches?)\s+\d+%\s*(?:(?:boss|anchor|total)\s+)?(?:hp|ehp|hit\s+points?)|(?:hp|ehp|hit\s+points?)\s+(?:(?:drops?|falls?|is\s+reduced|is|reaches?)\s+)?(?:(?:to|below|under|at)\s+)?\d+%)[^.;!?\n]{0,90})\b(?:automatically|immediately|auto-?)\s*(?:surrender(?:s|ed|ing)?|conced(?:e|es|ed|ing)|yields?|ends?\s+(?:the\s+)?(?:combat|fight|encounter))\b/i,
  },
  {
    label: 'Conflates gaining leverage or completing any objective with automatic victory/surrender',
    pattern: /\b(?:gaining\s+leverage|acquiring\s+leverage|opening\s+negotiation|completing\s+any\s+objective)\s+(automatically|immediately)\s+(?:ends?\s+(?:the\s+)?(?:combat|fight|encounter)|forces?\s+surrender|wins?\s+(?:the\s+)?(?:fight|encounter))\b/i,
  },
];

const SOCIAL_KEYWORDS = /\b(?:negotiat\w*|parley|persua\w*|intimidat\w*|decept\w*|deceiv\w*|bargain\w*|truce|surrender(?:s|ed|ing)?|conced(?:e|es|ed|ing)|concession|social\s+out|social\s+exit|offer\s+(?:of\s+)?quarter|ask(?:s|ing)?\s+for\s+quarter|cry\s+for\s+quarter|ceasefire|stand(?:s|ing)?\s+down|stand-down|yield(?:s|ed|ing)?\s+(?:the\s+fight|combat|to\s+the\s+party))\b/i;

const HP_MORALE_SIGNAL_PATTERN = /\b(?:bloodied|\d+%\s*(?:boss|anchor|roster)?\s*hp|hp\s+(?:threshold|loss|below)|surrender\s+threshold|morale\s+break|wounded|heavy\s+losses)\b/i;

const LEVERAGE_PATTERNS: { signal: string; pattern: RegExp }[] = [
  { signal: 'hostage_or_prisoner', pattern: /\b(?:hostage|prisoner|captive|informant|civilian|ally\s+freed|rescued)\b/i },
  { signal: 'control_device_or_object', pattern: /\b(?:control\s+device|relic|ledger|manifest|ward|crystal|key|beacon|mechanism|idol|lever|seal|artifact|sigil|console|engine|chain)\b/i },
  { signal: 'escape_route_pressure', pattern: /\b(?:escape\s+route|exit\s+blocked|blocked\s+escape|cut\s+off\s+retreat|skiff|bridge|portal|gate\s+sealed|trapped|cornered)\b/i },
  { signal: 'disrupted_cooperation', pattern: /\b(?:leader\s+(?:down|fallen|incapacitated|defeated)|anchor\s+(?:down|death|defeated)|guard\s+(?:down|neutralized|removed)|artillery\s+exposed|isolated|outnumbered|escort\s+broken)\b/i },
  { signal: 'credible_bargain', pattern: /\b(?:credible\s+bargain|bargain\w*|bribe\w*|ransom|safe\s+passage|offer\s+(?:of\s+)?quarter|blackmail|extort\w*|strike\s+a\s+deal|make\s+a\s+deal|offer\s+terms|trade\s+(?:the\s+)?(?:goods|gold|passage|prisoner|manifest|ledger|relic|information)|proof\s+of\s+(?:betrayal|treason|authority|ownership|forgery)|concede\s+(?:the\s+)?(?:toll|gold|cargo|relic))\b/i },
  { signal: 'hp_morale_signal', pattern: HP_MORALE_SIGNAL_PATTERN },
];

const HP_MORALE_CONTEXT_PATTERN = /\b(?:bloodied|\d+%\s*(?:boss|anchor|roster)?\s*hp|hp\s+(?:threshold|loss|below)|hit\s+points?|surrender\s+threshold|wounded|heavy\s+losses|self-preservation|morale\s+(?:break|check|collapse))\b/i;

const NEGOTIATION_ATTEMPT_PATTERN = /\b(?:negotiat\w*|parley|persua\w*|intimidat\w*|decept\w*|deceiv\w*|bargain\w*|truce|offer\s+terms|demand\s+surrender|appeal\s+to)\b/i;
const NEGOTIATION_COST_OR_CHECK_PATTERN = /\b(?:dc\s*\d+|charisma|persuasion|intimidation|deception|insight|skill\s+check|social\s+check|ability\s+check|(?:1\s+|an?\s+|their\s+|costs?\s+(?:1\s+|an?\s+)?|spend(?:s|ing)?\s+(?:1\s+|an?\s+)?|uses?\s+(?:1\s+|an?\s+)?|as\s+(?:an?\s+)?)(?:action|bonus\s+action|reaction)|credible\s+bargain|bribe\w*|ransom|safe\s+passage|offer\s+(?:of\s+)?quarter)\b/i;
const EXPLICIT_SOCIAL_FAILURE_PATTERN = /\b(?:if\s+(?:the\s+)?(?:negotiation|parley|bargain|persuasion|intimidation|deception|truce|social\s+check|social\s+attempt)\s+fails?|failed\s+(?:negotiation|parley|bargain|persuasion|intimidation|deception|social\s+check)|negotiation\s+failure|parley\s+failure|reject(?:s|ed)?\s+(?:the\s+)?(?:offer|bargain|parley|terms|truce)|refuses?\s+(?:to\s+yield|the\s+offer|terms|parley|truce)|talks?\s+break\s+down|parley\s+breaks?\s+down|negotiation_failed|parley_failed)\b/i;
const SCOPED_FAILURE_PATTERN = /(?:\bon\s+(?:a\s+)?fail(?:ure|ed)?\b|\bfailure\s*:\s*\S)/i;
const COMBAT_FAILURE_OUTCOME_PATTERN = /(?:\bon\s+(?:a\s+)?failed\s+(?:(?:strength|dexterity|constitution|intelligence|wisdom|charisma|dc\s*\d+)\s+)?sav(?:e|ing\s+throw)\b|\btake(?:s|ing)?\s+\d+d\d+|\bdamage\b|\bfall(?:s|ing)?\s+prone\b|\b(?:acrobatics|athletics|dexterity|constitution|strength)\s+(?:check|sav(?:e|ing\s+throw))\b|\bsaving\s+throw\b)/i;
const TERMINAL_SOCIAL_PATTERN = /\b(?:surrender(?:s|ed|ing)?|conced(?:e|es|ed|ing)|concession|truce|parley\s+succeed(?:s|ed)?|deal\s+struck|terms\s+accepted|stand(?:s|ing)?\s+down|stood\s+down|ceasefire|retreat(?:s|ed|ing)?|withdraw(?:s|n|ing)?|withdrew|flees?|fled|fleeing|negotiation\s+succeed(?:s|ed)?|lay(?:s|ing)?\s+down\s+(?:their|his|her|its)\s+(?:arms|weapons)|yield(?:s|ed|ing)?\s+(?:the\s+fight|combat|to\s+the\s+party)|breaks?\s+off\s+(?:the\s+)?(?:attack|fight|combat)|abandons?\s+(?:the\s+)?(?:post|bridge|tollhouse|fight))\b/i;
const LEVERAGE_ONLY_OBSERVATION_PATTERN = /\b(?:leverage\s+(?:gained|secured|established|acquired|obtained)|(?:gained|secured|established|acquired|obtained)\s+(?:[a-z]+\s+){0,2}leverage|negotiation\s+(?:opened|available|unlocked|initiated)|(?:opened|unlocked|initiated)\s+(?:[a-z]+\s+){0,2}negotiation|parley\s+(?:opened|available|offered|initiated)|(?:opened|offered|initiated)\s+(?:[a-z]+\s+){0,2}parley)\b/i;

const MULTI_CHAR_TACTICAL_CONTRIBUTION = /\b(?:athletics|acrobatics|sleight\s+of\s+hand|stealth|arcana|investigation|history|medicine|religion|nature|survival|perception|insight|utilize|study|search|shove|push|grapple|disarm|rescue|free(?:s|ing)?\s+the|seize|destroy|sabotage|block(?:s|ing)?\s+(?:the\s+)?(?:escape|exit|route)|isolate|flank|disable)\b/i;
const MULTI_CHAR_SOCIAL_CONTRIBUTION = /\b(?:persuasion|intimidation|deception|charisma|parley|bargain\w*|negotiat\w*|offer\s+terms|offer\s+of\s+quarter)\b/i;

const COOPERATION_PATTERN = /\b(?:protect(?:s|ing)?|screen(?:s|ing)?|shield(?:s|ing)?|guard(?:s|ing)?\s+(?:the\s+)?(?:artillery|caster|archer|arbalest|anchor|boss|ally|flank)|flank(?:s|ing)?|expose(?:s|ing)?|cover(?:s|ing)?\s+(?:for|the)|cooperat\w*|pair(?:ed|ing)?\s+with|when\s+(?:the\s+)?(?:guard|brute|anchor|artillery|skirmisher|escort|ally)\s+(?:falls?|is\s+(?:down|neutralized|isolated|removed|incapacitated))|if\s+(?:separated|isolated|disrupted))\b/i;
const MOTIVE_PATTERN = /\b(?:want(?:s)?|value(?:s)?|protect(?:s|ing)?|preserve|survive|survival|escape|retreat|profit|greed|pay|ledger|manifest|ritual|prisoner|hostage|duty|orders|loyal|fanatic|self-preservation|motive|stop\s+fighting|unacceptable|concede|fallback|when\s+bypassed|if\s+bypassed)\b/i;

const PROHIBITION_WORD = /\b(?:never|not|no|cannot|can't|don't|doesn't|didn't|won't|mustn't|shouldn't|without|refus(?:e|es|ed|ing)\s+to)\s+/i;
const DIRECT_PROHIBITION = /^(?:(?:ever|automatically|immediately|silently|directly)\s+)*(?:(?:grant|gain|take|get|receive)(?:ing)?\s+(?:an?\s+)?)?$/i;
const PARALLEL_VERBS = [
  ['bare', /^(?:gain|grant|take|get|receive|restore|regain|reset|refill|undo|revive|accelerate|skip|trigger|resolve|invent|surrender|concede|yield|retreat|withdraw|flee)\b/i],
  ['finite', /^(?:gains|grants|takes|gets|receives|restores|regains|resets|refills|undoes|revives|accelerates|skips|triggers|resolves|invents|surrenders|concedes|yields|retreats|withdraws|flees)\b/i],
  ['gerund', /^(?:gaining|granting|taking|getting|receiving|restoring|regaining|resetting|refilling|undoing|reviving|accelerating|skipping|triggering|resolving|inventing|surrendering|conceding|yielding|retreating|withdrawing|fleeing)\b/i],
] as const;
const SUBORDINATE_CLAUSE = /^(?:(?:even\s+)?if|when(?:ever)?|unless|because|while|after|before|once|since|until|although|though|who(?:m|se)?|which|that)\b/i;
const COORDINATOR = /\b(?:and|or)\b/i;

function withoutLeadingAdverbs(text: string): string {
  return text.replace(/^(?:(?:ever|automatically|immediately|silently|directly)\s+)+/i, '');
}

function isNegatedEffect(text: string, effectStart: number): boolean {
  const prefix = text.slice(Math.max(0, effectStart - 240), effectStart);
  const clause = prefix.split(/[.;!?\n]|\b(?:but|instead|yet|however|so|then|therefore)\b/i).at(-1) ?? '';
  const commaUnits = clause.split(',').map(unit => unit.trimStart());
  const currentUnit = commaUnits.pop() ?? '';
  const items = currentUnit.split(COORDINATOR).map(item => item.trimStart());
  const current = items.pop() ?? '';
  const prohibitions = [...current.matchAll(new RegExp(PROHIBITION_WORD.source, 'gi'))];
  const direct = prohibitions.at(-1);
  if (direct && DIRECT_PROHIBITION.test(current.slice((direct.index ?? 0) + direct[0].length))) return true;

  if (current.trim() || SUBORDINATE_CLAUSE.test(currentUnit)) return false;
  const effect = withoutLeadingAdverbs(text.slice(effectStart));
  const parallelVerb = PARALLEL_VERBS.find(([, pattern]) => pattern.test(effect));
  if (!parallelVerb) return false;

  // Preserve the leading subordinate marker across conjunctions, including
  // "if A, and B". A prohibition only carries to verbs in the same form.
  const previousItems = [...commaUnits, ...items].reverse();
  const [verbForm, inherited] = parallelVerb;
  for (const [index, part] of previousItems.entries()) {
    const item = part.replace(/^(?:and|or)\s+/i, '');
    if (!item.trim()) continue;
    if (SUBORDINATE_CLAUSE.test(item)) return false;
    if (/^(?:and|or)\b/i.test(part) && SUBORDINATE_CLAUSE.test(previousItems[index + 1] ?? '')) return false;
    const prohibition = PROHIBITION_WORD.exec(item);
    if (prohibition) {
      const marker = prohibition[0].trim().toLowerCase();
      if (marker === 'without' ? verbForm !== 'gerund' : marker !== 'never' && verbForm !== 'bare') return false;
      return inherited.test(withoutLeadingAdverbs(item.slice(prohibition.index + prohibition[0].length)));
    }
    if (!inherited.test(withoutLeadingAdverbs(item))) return false;
  }
  return false;
}

function testRuleAcrossClauses(text: string, pattern: RegExp): boolean {
  const statedEffects = new RegExp(pattern.source, pattern.flags + 'dg');
  for (const match of text.matchAll(statedEffects)) {
    // Rules that include a trigger capture the effect separately so negation
    // in the trigger, or in a relative clause about the subject, stays local.
    const effect = match.indices?.slice(1).find(Boolean);
    if (!isNegatedEffect(text, effect?.[0] ?? match.index)) return true;
  }
  return false;
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?\n])\s+|\n+/)
    .map(s => s.trim())
    .filter(Boolean);
}

function isSocialOrLeverageText(text: string): boolean {
  return SOCIAL_KEYWORDS.test(text) ||
    LEVERAGE_PATTERNS.some(p => p.signal !== 'hp_morale_signal' && p.pattern.test(text));
}

export function findIllegalFallbackPatterns(text: string): string[] {
  if (!text.trim()) return [];
  const findings: string[] = [];
  for (const rule of ILLEGAL_FALLBACK_RULES) {
    if (testRuleAcrossClauses(text, rule.pattern)) {
      findings.push(rule.label);
    }
  }
  return findings;
}

export function findAutomaticSurrenderViolations(text: string, hasNonHpSocialContext = false): string[] {
  if (!text.trim()) return [];
  const findings: string[] = [];
  for (const rule of AUTOMATIC_SURRENDER_RULES) {
    if (testRuleAcrossClauses(text, rule.pattern)) {
      findings.push(rule.label);
    }
  }
  if (hasNonHpSocialContext) {
    const hpOnly = /\b(?:social[\s_-]out[\s_-]threshold|surrender[\s_-]threshold|boss\s+(?:ehp|hp)\s*(?:%|percent))[^.;!?\n]{0,60}\b(?:only|sole)\s+(?:way|condition|gate|path|trigger)\b/i;
    if (testRuleAcrossClauses(text, hpOnly)) {
      findings.push('Restricts social resolution solely to Boss HP percentage despite motive/leverage context');
    }
  }
  return findings;
}

function hasNonHpSocialContext(state?: FullPipelineState): boolean {
  const ctx = state?.mcd?.parameters?.social_out_context?.trim() ?? '';
  if (!ctx) return false;
  const matchesNonHpLeverage = LEVERAGE_PATTERNS.some(
    p => p.signal !== 'hp_morale_signal' && p.pattern.test(ctx)
  );
  if (matchesNonHpLeverage) return true;
  return !HP_MORALE_CONTEXT_PATTERN.test(ctx);
}

function collectCartographerChunks(
  zones?: Pick<CartographerOutput, 'axes' | 'suggestions'>
): [string, string][] {
  if (!zones) return [];
  const chunks: [string, string][] = [];
  for (const axis of zones.axes ?? []) {
    const label = `terrain axis "${axis.name}"`;
    const parts = [
      axis.manual_lever?.effect ?? '',
      axis.failing_forward_rider ?? '',
      axis.automatic_trigger?.details ?? '',
      ...(axis.prepared_rules ?? []).flatMap(r => [r.name, r.resolution.success, r.resolution.failure]),
    ].filter(Boolean);
    for (const part of parts) chunks.push([label, part]);
  }
  for (const suggestion of zones.suggestions ?? []) {
    const label = `terrain suggestion "${suggestion.name}"`;
    const parts = [suggestion.mechanics?.success ?? '', suggestion.mechanics?.failure ?? ''].filter(Boolean);
    for (const part of parts) chunks.push([label, part]);
  }
  return chunks;
}

export function validateBalanceMotives(
  mechanics: MechanicsBlock['mechanics'],
  state?: FullPipelineState,
  section7 = ''
): void {
  const texts = [
    section7,
    ...(mechanics.phase_triggers ?? []).flatMap(p => [p.trigger, p.new_mechanic, p.narrative_beat, p.sensory_ledger?.mechanical ?? '']),
  ].filter(Boolean);
  const nonHpContext = hasNonHpSocialContext(state);
  const errors: string[] = [];

  for (const chunk of texts) {
    for (const issue of findIllegalFallbackPatterns(chunk)) {
      errors.push(`Balance guidance violates legal fallback rules: ${issue}.`);
    }
    for (const issue of findAutomaticSurrenderViolations(chunk, nonHpContext)) {
      errors.push(`Balance social-exit guidance violates motive/leverage policy: ${issue}.`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`[MOTIVE_SOCIAL_VIOLATION] ${[...new Set(errors)].join(' ')}`);
  }
}

export function validateMechanistMotives(actors: Actor[], state?: FullPipelineState): void {
  const nonHpContext = hasNonHpSocialContext(state);
  const errors: string[] = [];

  for (const actor of actors) {
    const chunks = [
      actor.behavior_script ?? '',
      actor.design_justification ?? '',
      ...(actor.traits ?? []),
      ...(actor.actions ?? []),
      ...(actor.prepared_rules ?? []).flatMap(r => [r.name, r.resolution.success, r.resolution.failure]),
    ].filter(Boolean);

    for (const chunk of chunks) {
      for (const issue of findIllegalFallbackPatterns(chunk)) {
        errors.push(`${actor.name}: ${issue}.`);
      }
      for (const issue of findAutomaticSurrenderViolations(chunk, nonHpContext)) {
        errors.push(`${actor.name}: ${issue}.`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`[MOTIVE_SOCIAL_VIOLATION] ${[...new Set(errors)].join(' ')}`);
  }
}

export function validateCartographerMotives(
  zones: Pick<CartographerOutput, 'axes' | 'suggestions'>,
  state?: FullPipelineState
): void {
  const nonHpContext = hasNonHpSocialContext(state);
  const errors: string[] = [];

  for (const [label, chunk] of collectCartographerChunks(zones)) {
    for (const issue of findIllegalFallbackPatterns(chunk)) {
      errors.push(`${label}: ${issue}.`);
    }
    for (const issue of findAutomaticSurrenderViolations(chunk, nonHpContext)) {
      errors.push(`${label}: ${issue}.`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`[MOTIVE_SOCIAL_VIOLATION] ${[...new Set(errors)].join(' ')}`);
  }
}

function unseparatedSocialTerminalErrors(plan: CombatPlanV2): string[] {
  const errors: string[] = [];
  const obsById = new Map(plan.observations.map(o => [o.id, o.description]));

  for (const terminal of plan.terminals) {
    const terminalText = `${terminal.id} ${terminal.condition} ${terminal.outcome}`.replace(/[_-]+/g, ' ');
    const isNegotiationTerminal = TERMINAL_SOCIAL_PATTERN.test(terminalText) || /\b(?:negotiat\w*|parley|bargain\w*|social)\b/i.test(terminalText);
    if (!isNegotiationTerminal) continue;

    // Event status alone cannot certify agreement. Resolved events include
    // failed rolls, and cancelling an unrelated event only creates leverage.
    if (terminal.when.facts.length > 0) {
      const trueFactDescriptions = terminal.when.facts
        .filter(f => f.equals)
        .map(f => `${f.fact} ${obsById.get(f.fact) ?? ''}`.replace(/[_-]+/g, ' '));
      if (
        trueFactDescriptions.length > 0 &&
        trueFactDescriptions.every(desc => LEVERAGE_ONLY_OBSERVATION_PATTERN.test(desc))
      ) {
        errors.push(`Terminal "${terminal.id}" ends combat immediately upon gaining leverage/opening negotiation; separate acquiring leverage from actual negotiation resolution or concession.`);
      }
    }
  }

  return errors;
}

export function validatePlanMotivesAndFallbacks(plan: CombatPlanV2, state?: FullPipelineState): void {
  const nonHpContext = hasNonHpSocialContext(state);
  const errors: string[] = [];

  for (const [label, chunk] of collectPlanChunks(plan)) {
    for (const issue of findIllegalFallbackPatterns(chunk)) {
      errors.push(`${label}: ${issue}.`);
    }
    for (const issue of findAutomaticSurrenderViolations(chunk, nonHpContext)) {
      errors.push(`${label}: ${issue}.`);
    }
  }

  errors.push(...unseparatedSocialTerminalErrors(plan));

  if (errors.length > 0) {
    throw new Error(`[MOTIVE_SOCIAL_VIOLATION] ${[...new Set(errors)].join(' ')}`);
  }
}

function collectPlanChunks(plan: CombatPlanV2): [string, string][] {
  const fields = (label: string, ...values: string[]): [string, string][] => values.map(value => [label, value]);
  return [
    ['enemy_objective', plan.enemy_objective],
    ['continuing_combat', plan.continuing_combat],
    ...plan.objectives.flatMap(o => fields(`objective ${o.id}`, o.name, o.mechanics)),
    ...plan.terminals.flatMap(t => fields(`terminal ${t.id}`, t.condition, t.outcome)),
    ...plan.bindings.flatMap(({ mechanics: rule }) => fields(`binding ${rule.id}`, rule.name, rule.resolution.success, rule.resolution.failure)),
    ...plan.events.flatMap(e => fields(`event ${e.id}`, e.tell, e.intercept, e.details)),
    ...plan.rounds.flatMap(r => [r.primary, ...r.overrides.map(o => o.node)])
      .flatMap(n => fields(`node ${n.id}`, n.goal, n.directive, n.details)),
  ];
}

export function buildMotiveSocialAudit(state: FullPipelineState): MotiveSocialAudit {
  const mcd = state.mcd;
  const mechanics = state.mechanics?.mechanics;
  const actors = state.section_5_actors_structured?.actors ?? [];
  const axes = state.section_4_zones_structured?.axes ?? [];
  const suggestions = state.section_4_zones_structured?.suggestions ?? [];
  const plan = state.combat_plan?.version === 2 ? state.combat_plan : undefined;

  const socialRequired = mcd?.parameters?.social_out_required === true;
  const socialContext = mcd?.parameters?.social_out_context?.trim() ?? '';
  const hasTerrainSocialTrigger = axes.some(a => a.social_out_trigger);
  const hasPlanSocialContent = Boolean(
    plan && (
      plan.objectives.some(o => SOCIAL_KEYWORDS.test(`${o.name} ${o.mechanics}`)) ||
      plan.observations.some(o => SOCIAL_KEYWORDS.test(`${o.id} ${o.description}`.replace(/[_-]+/g, ' '))) ||
      plan.terminals.some(t => SOCIAL_KEYWORDS.test(`${t.id} ${t.condition} ${t.outcome}`.replace(/[_-]+/g, ' ')))
    )
  );
  const socialApplicable = socialRequired || Boolean(socialContext) || hasTerrainSocialTrigger || hasPlanSocialContent;

  // Build social-scoped blocks so unrelated combat attack rules (e.g., "Deal 1d8 damage", resource: "action")
  // cannot satisfy leverage, negotiation cost, failure outcome, or terminal exit stages.
  const socialBlocks: string[] = [
    ...(state.mechanics?.section_7 ? [state.mechanics.section_7] : []),
    ...actors.map(a => a.behavior_script ?? '').filter(Boolean),
    ...actors.flatMap(a => (a.prepared_rules ?? [])
      .map(r => `${r.name} ${r.ability} ${r.target} ${r.resource} ${r.resolution.kind} ${r.resolution.roll ?? ''} ${r.resolution.dc ? `DC ${r.resolution.dc}` : ''} ${r.resolution.success.trim() ? `success: ${r.resolution.success.trim()}` : ''} ${r.resolution.failure.trim() ? `failure: ${r.resolution.failure.trim()}` : ''}`)
      .filter(isSocialOrLeverageText)
    ),
    ...axes
      .filter(a => a.social_out_trigger)
      .map(a => `${a.name} ${a.manual_lever?.action_type ?? ''} ${a.manual_lever?.dc ? `DC ${a.manual_lever.dc}` : ''} ${a.manual_lever?.effect ?? ''} ${a.failing_forward_rider ?? ''}`),
    ...suggestions
      .map(s => `${s.name} ${s.purpose} ${s.mechanics.cost} ${s.mechanics.resolution} ${s.mechanics.success} ${s.mechanics.failure}`)
      .filter(isSocialOrLeverageText),
    ...(plan ? [
      plan.enemy_objective,
      plan.continuing_combat,
      ...plan.objectives.map(o => `${o.name}: ${o.mechanics}`),
      ...plan.observations.map(o => `${o.id.replace(/[_-]+/g, ' ')}: ${o.description}`),
      ...plan.terminals.map(t => `${t.id.replace(/[_-]+/g, ' ')}: ${t.condition} -> ${t.outcome}`),
      ...plan.events.map(e => `${e.name}: ${e.tell} ${e.intercept} ${e.details}`).filter(isSocialOrLeverageText),
      ...plan.bindings
        .map(b => `${b.mechanics.name} ${b.mechanics.ability} ${b.mechanics.target} ${b.mechanics.resource} ${b.mechanics.resolution.roll ?? ''} ${b.mechanics.resolution.dc ? `DC ${b.mechanics.resolution.dc}` : ''} ${b.mechanics.resolution.success.trim() ? `success: ${b.mechanics.resolution.success.trim()}` : ''} ${b.mechanics.resolution.failure.trim() ? `failure: ${b.mechanics.resolution.failure.trim()}` : ''}`)
        .filter(isSocialOrLeverageText),
      ...plan.rounds
        .flatMap(r => [r.primary, ...r.overrides.map(o => o.node)])
        .map(n => `${n.applies_when} ${n.goal} ${n.directive} ${n.details}`)
        .filter(isSocialOrLeverageText),
    ] : []),
  ].filter(Boolean);
  const socialCorpus = socialBlocks.join('\n');
  const negotiationProse = [
    state.mechanics?.section_7 ?? '',
    ...actors.map(actor => actor.behavior_script),
    ...(plan?.objectives.map(objective => `${objective.name}: ${objective.mechanics}`) ?? []),
    ...(plan?.rounds.flatMap(r => [r.primary, ...r.overrides.map(o => o.node)])
      .flatMap(node => [node.directive, node.details]) ?? []),
  ].filter(Boolean);
  const negotiationSentences = negotiationProse.flatMap(splitSentences);
  const negotiationRules = [
    ...(plan?.bindings.map(binding => binding.mechanics) ?? []),
    ...actors.flatMap(actor => actor.prepared_rules ?? []),
  ].filter(rule => NEGOTIATION_ATTEMPT_PATTERN.test(`${rule.name} ${rule.ability}`));

  const violations: string[] = [];
  const advisories: string[] = [];
  const socialIssues: string[] = [];
  const fallbackIssues: string[] = [];

  // 1. Social Leverage & Exit Separation Audit
  const leverageSignals: string[] = [];
  let stages: z.infer<typeof SocialExitStagesSchema> = {
    acquire_leverage: 'not_applicable',
    attempt_negotiation: 'not_applicable',
    failed_negotiation: 'not_applicable',
    terminal_exit: 'not_applicable',
  };
  let multiCharacter: 'described' | 'single_path_or_unspecified' | 'not_applicable' = 'not_applicable';

  const nonHpCtx = hasNonHpSocialContext(state);

  if (socialApplicable) {
    for (const lp of LEVERAGE_PATTERNS) {
      if (lp.pattern.test(socialCorpus)) {
        leverageSignals.push(lp.signal);
      }
    }
    if (leverageSignals.length === 0 && typeof mechanics?.surrender_threshold === 'number' && mechanics.surrender_threshold > 0 && mechanics.surrender_threshold < 1) {
      leverageSignals.push('hp_morale_signal');
    }

    const nonHpSignals = leverageSignals.filter(s => s !== 'hp_morale_signal');
    const hasLeverageDescribed = nonHpCtx
      ? nonHpSignals.length > 0
      : (nonHpSignals.length > 0 || HP_MORALE_SIGNAL_PATTERN.test(socialCorpus));

    const hasNegotiationRule = negotiationRules.some(r =>
      (r.resolution.dc !== null || Boolean(r.resolution.roll) || r.resolution.kind === 'automatic')
    );

    const hasNegotiationAttemptInSentence = negotiationSentences.some(
      sentence => NEGOTIATION_ATTEMPT_PATTERN.test(sentence) && NEGOTIATION_COST_OR_CHECK_PATTERN.test(sentence)
    );
    const hasNegotiationAttempt = hasNegotiationRule || hasNegotiationAttemptInSentence;

    const hasNegotiationFailureRule = negotiationRules.some(r => Boolean(r.resolution.failure.trim()));

    const hasFailedNegotiationObs = Boolean(
      plan?.observations.some(o =>
        /\b(?:negotiat\w*|parley|bargain\w*|truce|persua\w*|intimidat\w*|decept\w*)[^a-z0-9]*(?:fail\w*|reject\w*|refus\w*|broken)|(?:fail\w*|reject\w*|refus\w*)[^a-z0-9]*(?:negotiat\w*|parley|bargain\w*|truce)/i.test(`${o.id} ${o.description}`)
      )
    );

    const hasScopedNegotiationFailure = negotiationProse.some(block => {
      if (EXPLICIT_SOCIAL_FAILURE_PATTERN.test(block)) return true;
      const sentences = splitSentences(block);
      return sentences.some((sentence, index) => {
        if (!SCOPED_FAILURE_PATTERN.test(sentence)) return false;
        if (COMBAT_FAILURE_OUTCOME_PATTERN.test(sentence)) return false;
        if (NEGOTIATION_ATTEMPT_PATTERN.test(sentence)) return true;
        const prev = index > 0 ? sentences[index - 1] : '';
        if (prev && NEGOTIATION_ATTEMPT_PATTERN.test(prev) && !COMBAT_FAILURE_OUTCOME_PATTERN.test(prev)) {
          return true;
        }
        const prevIsSuccessOutcome = Boolean(
          prev &&
          /^(?:on\s+(?:a\s+)?success\b|if\s+(?:the\s+)?(?:check|attempt|negotiation|parley|roll)\s+succeeds?\b|success\s*:)/i.test(prev) &&
          !COMBAT_FAILURE_OUTCOME_PATTERN.test(prev)
        );
        const prevPrev = index > 1 ? sentences[index - 2] : '';
        return Boolean(
          prevIsSuccessOutcome &&
          prevPrev &&
          NEGOTIATION_ATTEMPT_PATTERN.test(prevPrev) &&
          !COMBAT_FAILURE_OUTCOME_PATTERN.test(prevPrev)
        );
      });
    });

    const hasFailedNegotiation = hasNegotiationFailureRule || hasFailedNegotiationObs || hasScopedNegotiationFailure;

    const planHasSocialTerminal = Boolean(
      plan?.terminals.some(t => testRuleAcrossClauses(t.outcome, TERMINAL_SOCIAL_PATTERN))
    );
    const proseHasSocialTerminal = !plan && testRuleAcrossClauses(socialCorpus, TERMINAL_SOCIAL_PATTERN);
    const hasTerminalExit = planHasSocialTerminal || proseHasSocialTerminal;

    stages = {
      acquire_leverage: hasLeverageDescribed ? 'specified' : 'missing',
      attempt_negotiation: hasNegotiationAttempt ? 'specified' : 'missing',
      failed_negotiation: hasFailedNegotiation ? 'specified' : 'missing',
      terminal_exit: hasTerminalExit ? 'specified' : 'missing',
    };

    const hasTacticalPath = MULTI_CHAR_TACTICAL_CONTRIBUTION.test(socialCorpus);
    const hasSocialPath = MULTI_CHAR_SOCIAL_CONTRIBUTION.test(socialCorpus);
    multiCharacter = (hasTacticalPath && hasSocialPath) ? 'described' : 'single_path_or_unspecified';
    if (multiCharacter === 'single_path_or_unspecified') {
      advisories.push('Consider allowing multiple characters/roles to establish leverage (tactical, investigative, or positioning actions) alongside social checks.');
    }

    // Check unseparated social terminals on v2 plans
    if (plan) {
      for (const err of unseparatedSocialTerminalErrors(plan)) {
        socialIssues.push(err);
        violations.push(err);
      }
    }

    // If social_out_required is explicitly true, enforce stage separation & non-HP motive alignment
    if (socialRequired) {
      if (nonHpCtx && nonHpSignals.length === 0) {
        const msg = 'social_out_required is enabled with motive/leverage context, but no non-HP observable leverage pathway is specified beyond a raw HP threshold.';
        socialIssues.push(msg);
        violations.push(msg);
      }
      const missingStages = Object.entries(stages)
        .filter(([, status]) => status === 'missing')
        .map(([key]) => key);
      if (missingStages.length > 0) {
        const msg = `social_out_required is enabled, but required social-exit stages are missing: ${missingStages.join(', ')}.`;
        socialIssues.push(msg);
        violations.push(msg);
      }
    } else {
      const missingStages = Object.entries(stages)
        .filter(([, status]) => status === 'missing')
        .map(([key]) => key);
      if (missingStages.length > 0) {
        const msg = `Optional social exit references are incomplete (missing: ${missingStages.join(', ')}); clarify before play.`;
        socialIssues.push(msg);
        advisories.push(msg);
      }
    }
  }

  // 2. Enemy Motives, Role Cooperation & Legal Fallback Audit
  const motiveSources = [
    plan?.enemy_objective ?? '',
    ...actors.map(a => a.behavior_script ?? ''),
  ].filter(Boolean);
  const motiveCorpus = motiveSources.join(' ');
  const enemyMotive = plan?.enemy_objective?.trim()
    || actors.find(a => a.type === 'Anchor')?.behavior_script?.trim()
    || actors[0]?.behavior_script?.trim()
    || 'Enemy motive not explicitly stated.';
  const motiveClarity: 'described' | 'requires_review' = MOTIVE_PATTERN.test(motiveCorpus) ? 'described' : 'requires_review';
  if (motiveClarity === 'requires_review') {
    advisories.push('State concisely what the enemies want, what makes continued fighting unacceptable, and which existing legal tactic they use if bypassed.');
  }

  const distinctRoles = new Set(actors.map(a => a.type));
  const isShortSkirmish = mcd?.premise?.encounter_structure === 'Skirmish' && (mcd?.premise?.target_rounds ?? 3) <= 2;
  let roleCooperation: 'described' | 'not_required' | 'requires_review' = 'not_required';
  if (distinctRoles.size >= 2 && !isShortSkirmish) {
    const coopCorpus = [
      ...actors.map(a => a.behavior_script ?? ''),
      plan?.enemy_objective ?? '',
      plan?.continuing_combat ?? '',
      ...(plan?.rounds.flatMap(r => [r.primary, ...r.overrides.map(o => o.node)]).map(n => `${n.goal} ${n.directive} ${n.details}`) ?? []),
    ].join(' ');
    roleCooperation = COOPERATION_PATTERN.test(coopCorpus) ? 'described' : 'requires_review';
    if (roleCooperation === 'requires_review') {
      advisories.push(`Roster spans multiple roles (${[...distinctRoles].join(', ')}); note how their cooperation works and how disrupting a pairing shifts existing tactics.`);
    }
  }

  // Unify all authored tactical/narrative surfaces across Balance, Mechanist, Cartographer, and Combat Flow
  // so Auditor checks the full superset for both illegal fallbacks and automatic-surrender violations.
  const allAuthoredChunks: string[] = [
    state.mechanics?.section_7 ?? '',
    ...(mechanics?.phase_triggers ?? []).flatMap(p => [p.trigger, p.new_mechanic, p.narrative_beat, p.sensory_ledger?.mechanical ?? '']),
    ...actors.flatMap(a => [
      a.behavior_script ?? '',
      a.design_justification ?? '',
      ...(a.traits ?? []),
      ...(a.actions ?? []),
      ...(a.prepared_rules ?? []).flatMap(r => [r.name, r.resolution.success, r.resolution.failure]),
    ]),
    ...collectCartographerChunks(state.section_4_zones_structured).map(([, chunk]) => chunk),
    ...(plan ? collectPlanChunks(plan).map(([, text]) => text) : []),
  ].filter(Boolean);

  for (const chunk of allAuthoredChunks) {
    for (const issue of findIllegalFallbackPatterns(chunk)) {
      fallbackIssues.push(issue);
      violations.push(issue);
    }
    for (const issue of findAutomaticSurrenderViolations(chunk, nonHpCtx)) {
      socialIssues.push(issue);
      violations.push(issue);
    }
  }

  const uniqueViolations = [...new Set(violations)];
  const uniqueAdvisories = [...new Set(advisories)];
  const uniqueSocialIssues = [...new Set(socialIssues)];
  const uniqueFallbackIssues = [...new Set(fallbackIssues)];
  const fallbackLegality: 'legal' | 'violation' = uniqueFallbackIssues.length > 0 ? 'violation' : 'legal';

  const summary = uniqueViolations.length > 0
    ? `Motive/social/fallback audit failed with ${uniqueViolations.length} violation(s): ${uniqueViolations.join(' ')}`
    : socialApplicable
      ? `Social exit applicable (${leverageSignals.join(', ') || 'unspecified'}); stages ${Object.entries(stages).map(([k, v]) => `${k}=${v}`).join(', ')}; no fallback violations detected in the authored text.`
      : `Social exit not applicable; enemy motive ${motiveClarity}; role cooperation ${roleCooperation}; no fallback violations detected in the authored text.`;

  return {
    version: 1,
    social_leverage: {
      applicability: socialApplicable ? 'applicable' : 'not_applicable',
      leverage_signals: leverageSignals,
      stages,
      multi_character_contribution: multiCharacter,
      issues: uniqueSocialIssues,
    },
    motive_fallback: {
      enemy_motive: enemyMotive,
      motive_clarity: motiveClarity,
      role_cooperation: roleCooperation,
      fallback_legality: fallbackLegality,
      issues: uniqueFallbackIssues,
    },
    violations: uniqueViolations,
    advisories: uniqueAdvisories,
    summary,
  };
}

export function renderMotiveSocialSummaryMarkdown(state: FullPipelineState): string {
  const hasFallbackAuditInput = Boolean(
    state.mcd?.parameters?.social_out_required ||
    state.mcd?.parameters?.social_out_context?.trim() ||
    state.section_4_zones_structured?.axes?.some(a => a.social_out_trigger) ||
    state.combat_plan?.version === 2
  );
  const audit = state.auditor_report?.validation_report?.motive_social_audit
    ?? (hasFallbackAuditInput ? buildMotiveSocialAudit(state) : undefined);
  if (!audit) return '';

  const lines: string[] = [
    '### Motives, Social Leverage & Legal Fallbacks',
    `- **Enemy Motive & Objective:** ${audit.motive_fallback.enemy_motive.replace(/\s+/g, ' ').trim()}`,
  ];

  if (audit.social_leverage.applicability === 'applicable') {
    const stageSummary = [
      `Leverage (${audit.social_leverage.stages.acquire_leverage})`,
      `Negotiation cost/check (${audit.social_leverage.stages.attempt_negotiation})`,
      `Failure outcome (${audit.social_leverage.stages.failed_negotiation})`,
      `Terminal exit (${audit.social_leverage.stages.terminal_exit})`,
    ].join(' | ');
    lines.push(`- **Social Leverage Signals:** ${audit.social_leverage.leverage_signals.length ? audit.social_leverage.leverage_signals.map(s => s.replace(/_/g, ' ')).join(', ') : 'None specified'}`);
    lines.push(`- **Social Exit Separation:** ${stageSummary}`);
    if (audit.social_leverage.multi_character_contribution === 'described') {
      lines.push('- **Party Contribution:** Multiple characters can establish leverage (tactical/environmental/objective actions alongside social checks).');
    }
  } else {
    lines.push('- **Social Resolution:** Not applicable (no forced social exit; enemies act on declared motives and terminal conditions).');
  }

  if (audit.motive_fallback.role_cooperation !== 'not_required') {
    lines.push(`- **Role Cooperation:** ${audit.motive_fallback.role_cooperation === 'described' ? 'Described across roster tactics and disruption pivots.' : 'Review how disrupting enemy pairings shifts existing tactics.'}`);
  }

  lines.push('- **Fallback Guardrail:** On unexpected bypass or failed negotiation, enemies use only already-authored abilities and remaining resources (or declared concession terminals); never grant extra actions, restore lost advantages, or accelerate consequences past their tell and response window.');

  return lines.join('\n');
}
