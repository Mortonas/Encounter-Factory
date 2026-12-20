import { z } from 'zod';
import type { Actor, FullPipelineState, MathEngineTargets } from '../types.js';

export const DefenseCategorySchema = z.enum([
  'control_resistance',
  'displacement_resistance',
  'cleanse',
  'reactive_mobility',
  'phase_defense',
  'reliability_counter',
]);

export const DefenseScopeSchema = z.enum([
  'partial_resistance',
  'costed_counter',
  'one_time_cleanse',
  'blanket_immunity',
]);

export const LimitedDefenseSchema = z.object({
  name: z.string().trim().min(1),
  category: DefenseCategorySchema,
  scope: DefenseScopeSchema.default('costed_counter'),
  cue: z.string().trim().min(1).describe('Visible or audible cue so players recognize the defense before or when it activates.'),
  cost_or_limitation: z.string().trim().min(1).describe('Explicit action/reaction cost, usage cap, or narrow scope.'),
  unavailable_when: z.string().trim().min(1).describe('Explicit window or state when this defense is spent or unavailable.'),
  persisting_progress: z.string().trim().min(1).describe('What player progress (spent enemy resources, objectives, damage, resolved effects) persists when this defense fires.'),
  negated_tactics: z.array(z.string().trim().min(1)).default([]).describe('Tactics or masteries resisted or blocked by this defense (e.g., Push, Topple, Slow, Stunned).'),
}).strict();

export type LimitedDefense = z.infer<typeof LimitedDefenseSchema>;

export interface DefenseBudget {
  maxDefensesPerAnchor: number;
  maxDefensesPerNonAnchor: number;
  resilienceTier: 'None' | 'Medium' | 'High' | 'Mythic';
  stabilityAdvisory: string | null;
  guidance: string;
}

export const LimitedDefenseTargetSchema = z.object({
  actor: z.string(),
  defense: z.string(),
  cue: z.string(),
  cost_or_limitation: z.string(),
  unavailable_when: z.string(),
}).strict();

export const MasteryDefenseCheckSchema = z.object({
  mastery: z.string(),
  sources: z.array(z.string()),
  susceptible_targets: z.array(z.string()),
  limited_defense_targets: z.array(LimitedDefenseTargetSchema),
  viable_targets: z.array(z.string()),
  immune_targets: z.array(z.string()),
  status: z.enum(['viable', 'limited_only', 'negated']),
  summary: z.string(),
}).strict();

export const ActorDefenseAuditSchema = z.object({
  actor: z.string(),
  role: z.string(),
  declared_defenses: z.array(LimitedDefenseSchema),
  prose_defense_signals: z.array(z.string()),
  contract_completeness: z.enum(['complete', 'incomplete', 'none']),
  stacking_status: z.enum(['limited', 'stacked_violation']),
  issues: z.array(z.string()),
}).strict();

export const DefenseAuditSchema = z.object({
  version: z.literal(1),
  actor_defenses: z.array(ActorDefenseAuditSchema),
  mastery_checks: z.array(MasteryDefenseCheckSchema),
  phase_persistence_issues: z.array(z.string()),
  violations: z.array(z.string()),
  summary: z.string(),
}).strict();

export type DefenseAudit = z.infer<typeof DefenseAuditSchema>;
export type MasteryDefenseCheck = z.infer<typeof MasteryDefenseCheckSchema>;

const VAGUE_UNAVAILABILITY = /^(?:never|none|n\/a|always|always active|permanent|permanently active|unlimited|passive)$/i;
const VAGUE_COST = /^(?:none|n\/a|free|no cost|automatic|automatically|unlimited|always|passive)$/i;

const RESET_VIOLATION_PATTERNS: RegExp[] = [
  /\b(?:restore|restores|refill|refills|reset|resets|regain|regains)\b[^.]{0,60}\b(?:spent|used|expended)\s+(?:reaction|reactions|legendary|defense|defenses|resource|resources|uses|charge|charges)\b/i,
  /\b(?:reset|resets|undo|undoes|revert|reverts|erase|erases|clear|clears)\b[^.]{0,60}\b(?:completed\s+objective|objectives?\s+progress|resolved\s+(?:consequence|consequences|effect|effects|event|events))\b/i,
];

interface TacticPattern {
  canonical: string;
  advertise: RegExp;
  blanketImmunity: RegExp;
  limitedCounter: RegExp;
}

const IMMUNITY_STOP_WORD = '(?!(?:can|cannot|but|yet|still|not|however|while)\\b)';
const IMMUNITY_HEADER = '(?:immune\\s+to\\s+|condition\\s+immunit(?:y|ies)(?:\\s+to\\s+|\\s*:\\s*))';
// Non-backtracking delimiter: \s* is inside the comma branch so \s* and \s+ are never adjacent.
const IMMUNITY_LIST_PREFIX =
  `${IMMUNITY_HEADER}(?:${IMMUNITY_STOP_WORD}(?:the\\s+|being\\s+)?[a-z-]+(?:\\s+${IMMUNITY_STOP_WORD}[a-z-]+){0,2}(?:\\s*,\\s*(?:and\\s+|or\\s+)?|\\s+(?:and|or)\\s+)){0,6}`;

function buildImmunityRegex(targetExpr: string, extras: string[] = []): RegExp {
  const branches = [`${IMMUNITY_LIST_PREFIX}${targetExpr}`, ...extras];
  return new RegExp(`\\b(?:${branches.join('|')})(?=\\W|$)`, 'i');
}

const ALL_CONDITIONS_EXPR = `${IMMUNITY_HEADER}all\\s+conditions`;

const TACTIC_PATTERNS: TacticPattern[] = [
  {
    canonical: 'Push',
    advertise: /\b(?:push|shove|forced movement|knock(?:ed|ing)?\s+back|displace(?:ment)?)\b/i,
    blanketImmunity: buildImmunityRegex(
      '(?:any\\s+effect\\s+that\\s+would\\s+move\\s+it|(?:being\\s+)?(?:pushed|shoved|displaced)|forced\\s+movement|push|shove|displacement)',
      ['cannot\\s+be\\s+(?:pushed|shoved|displaced|moved\\s+against\\s+its\\s+will)', 'anchored\\s*[:(]?\\s*immune']
    ),
    limitedCounter: /\b(?:sure[- ]footed|anchored\s+stance|reactive\s+recovery|flicker[- ]step|braced\s+stance|advantage\s+on\s+[^.]{0,40}(?:push|forced\s+movement)|reaction[^.]{0,50}(?:displace|pushed|moved))\b/i,
  },
  {
    canonical: 'Topple',
    advertise: /\b(?:topple|knock(?:ed|ing)?\s+prone|trip(?:ping)?)\b/i,
    blanketImmunity: buildImmunityRegex(
      '(?:the\\s+|being\\s+(?:knocked\\s+)?)?(?:prone|topple)',
      ['cannot\\s+be\\s+(?:knocked\\s+)?prone', 'hover\\b\\s*(?:\\([^)]*(?:prone|immune)[^)]*\\)|[:,-]\\s*immune)']
    ),
    limitedCounter: /\b(?:sure[- ]footed|reactive\s+recovery|advantage\s+on\s+[^.]{0,40}prone|stand\s+up\s+as\s+a\s+reaction)\b/i,
  },
  {
    canonical: 'Slow',
    advertise: /\b(?:slow|slowed|speed\s+reduction|reduce\s+speed)\b/i,
    blanketImmunity: buildImmunityRegex(
      '(?:the\\s+|being\\s+)?slow(?:ed)?',
      ['speed\\s+cannot\\s+be\\s+reduced', 'unstoppable\\s+momentum\\s*[:(]?\\s*immune']
    ),
    limitedCounter: /\b(?:flicker[- ]step|reactive\s+recovery|unstoppable\s+momentum|spend\s+[^.]{0,30}to\s+end\s+slow)\b/i,
  },
  {
    canonical: 'Sap',
    advertise: /\b(?:sap|impose\s+disadvantage\s+on\s+(?:its\s+)?next\s+attack)\b/i,
    blanketImmunity: buildImmunityRegex('disadvantage', ['cannot\\s+have\\s+disadvantage\\s+on\\s+attacks']),
    limitedCounter: /\b(?:reactive\s+parry|reliability\s+counter)\b/i,
  },
  {
    canonical: 'Vex',
    advertise: /\b(?:vex)\b/i,
    blanketImmunity: buildImmunityRegex('advantage', ['attacks\\s+against\\s+it\\s+cannot\\s+have\\s+advantage']),
    limitedCounter: /\b(?:mirror\s+image|reactive\s+parry|blurred\s+ward)\b/i,
  },
  {
    canonical: 'Stunned',
    advertise: /\b(?:stunned|stunning\s+strike|stun\s+lock)\b/i,
    blanketImmunity: buildImmunityRegex(
      '(?:the\\s+|being\\s+)?stunned',
      [ALL_CONDITIONS_EXPR, "condition\\s+immunity\\s+to\\s+(?:the\\s+)?party'?s\\s+primary"]
    ),
    limitedCounter: /\b(?:legendary\s+resistance|limited_cleanse|shake\s+off|cleanse|act[- ]on[- ]fail)\b/i,
  },
  {
    canonical: 'Restrained',
    advertise: /\b(?:restrained)\b/i,
    blanketImmunity: buildImmunityRegex('(?:the\\s+|being\\s+)?restrained', [ALL_CONDITIONS_EXPR, 'cannot\\s+be\\s+restrained']),
    limitedCounter: /\b(?:legendary\s+resistance|limited_cleanse|unstoppable\s+momentum|flicker[- ]step|escape\s+as\s+a\s+(?:bonus\s+action|reaction))\b/i,
  },
  {
    canonical: 'Grappled',
    advertise: /\b(?:grappled|grapple)\b/i,
    blanketImmunity: buildImmunityRegex('(?:the\\s+|being\\s+)?grappled', [ALL_CONDITIONS_EXPR, 'cannot\\s+be\\s+grappled']),
    limitedCounter: /\b(?:flicker[- ]step|reactive\s+recovery|escape\s+as\s+a\s+(?:bonus\s+action|reaction))\b/i,
  },
  {
    canonical: 'Frightened',
    advertise: /\b(?:frightened|fear\s+effect)\b/i,
    blanketImmunity: buildImmunityRegex('(?:the\\s+|being\\s+)?frightened', [ALL_CONDITIONS_EXPR]),
    limitedCounter: /\b(?:legendary\s+resistance|limited_cleanse|shake\s+off|advantage\s+against\s+(?:being\s+)?frightened)\b/i,
  },
  {
    canonical: 'Charmed',
    advertise: /\b(?:charmed)\b/i,
    blanketImmunity: buildImmunityRegex('(?:the\\s+|being\\s+)?charmed', [ALL_CONDITIONS_EXPR]),
    limitedCounter: /\b(?:legendary\s+resistance|limited_cleanse|advantage\s+against\s+(?:being\s+)?charmed)\b/i,
  },
  {
    canonical: 'Paralyzed',
    advertise: /\b(?:paralyzed|hold\s+monster|hold\s+person)\b/i,
    blanketImmunity: buildImmunityRegex('(?:the\\s+|being\\s+)?paralyzed', [ALL_CONDITIONS_EXPR]),
    limitedCounter: /\b(?:legendary\s+resistance|limited_cleanse|shake\s+off|spell[- ]eater)\b/i,
  },
  {
    canonical: 'Incapacitated',
    advertise: /\b(?:incapacitated)\b/i,
    blanketImmunity: buildImmunityRegex('(?:the\\s+|being\\s+)?incapacitated', [ALL_CONDITIONS_EXPR]),
    limitedCounter: /\b(?:legendary\s+resistance|limited_cleanse|act[- ]on[- ]fail)\b/i,
  },
  {
    canonical: 'Control',
    advertise: /\b(?:control\s+spell|hard\s+control|action\s+denial)\b/i,
    blanketImmunity: buildImmunityRegex('control', [ALL_CONDITIONS_EXPR, "condition\\s+immunity\\s+to\\s+(?:the\\s+)?party'?s\\s+primary"]),
    limitedCounter: /\b(?:legendary\s+resistance|condition_clear|limited_cleanse|shake\s+off|cleanse|act[- ]on[- ]fail|spell[- ]eater)\b/i,
  },
];

const BLANKET_DISPLACEMENT_REGEX = buildImmunityRegex(
  '(?:any\\s+effect\\s+that\\s+would\\s+move\\s+it|(?:being\\s+)?(?:pushed|shoved|displaced)|forced\\s+movement|push|shove|displacement)',
  ['cannot\\s+be\\s+(?:pushed|shoved|displaced|moved\\s+against\\s+its\\s+will)']
);
const BLANKET_SPEED_IMMUNITY_REGEX = buildImmunityRegex(
  '(?:the\\s+|being\\s+)?slow(?:ed)?(?:\\s+and\\s+restrained)?',
  ['speed\\s+cannot\\s+be\\s+reduced']
);

export function calculateDefenseBudget(
  targets?: Partial<Pick<MathEngineTargets, 'resilience_requirement' | 'resilience_factor' | 'stability_requirement'>>
): DefenseBudget {
  const required = Boolean(targets?.resilience_requirement);
  const factor = typeof targets?.resilience_factor === 'number' && Number.isFinite(targets.resilience_factor)
    ? targets.resilience_factor
    : 0;

  let resilienceTier: DefenseBudget['resilienceTier'] = 'None';
  let maxDefensesPerAnchor = 1;
  if (required) {
    if (factor >= 1.0) {
      resilienceTier = 'Mythic';
      maxDefensesPerAnchor = 2;
    } else if (factor >= 0.7) {
      resilienceTier = 'High';
      maxDefensesPerAnchor = 2;
    } else {
      resilienceTier = 'Medium';
      maxDefensesPerAnchor = 1;
    }
  }

  const stabilityAdvisory = targets?.stability_requirement
    ? 'Vertical or hazard terrain present: select at most one limited, telegraphed stability defense within the Anchor budget if fictionally justified; never stack blanket displacement immunity with reactive mobility.'
    : null;

  const guidance = required
    ? `Resilience ${resilienceTier} (factor ${factor.toFixed(1)}): choose at most ${maxDefensesPerAnchor} deliberate, non-overlapping limited defense${maxDefensesPerAnchor === 1 ? '' : 's'} for the Anchor (max 1 per non-Anchor). Each defense must declare its observable cue, cost or limitation, unavailability window, and persisting player progress.`
    : 'Standard resilience: choose 0-1 deliberate limited defense per actor with explicit cue, cost/limitation, and unavailability window; do not stack automatic cleanses or immunity windows.';

  return {
    maxDefensesPerAnchor,
    maxDefensesPerNonAnchor: 1,
    resilienceTier,
    stabilityAdvisory,
    guidance,
  };
}

function collectActorTraitItems(actor: Partial<Actor>): string[] {
  return [
    ...(actor.traits ?? []),
    ...(actor.phases ?? []).flatMap(p => p.state_overrides?.added_traits ?? []),
  ].filter(item => item.trim().length > 0);
}

function collectActorProseItems(actor: Partial<Actor>): string[] {
  const parts: string[] = [
    ...(actor.traits ?? []),
    ...(actor.actions ?? []),
    actor.behavior_script ?? '',
  ];
  for (const phase of actor.phases ?? []) {
    parts.push(
      phase.narrative_beat ?? '',
      phase.counter_play?.trigger ?? '',
      phase.counter_play?.effect ?? '',
      ...(phase.state_overrides?.added_traits ?? []),
      ...(phase.state_overrides?.new_actions ?? []),
    );
  }
  return parts.filter(part => part.trim().length > 0);
}

function collectActorPersistenceTexts(actor: Partial<Actor>): string[] {
  const texts: string[] = [
    ...(actor.traits ?? []),
    ...(actor.actions ?? []),
    actor.behavior_script ?? '',
  ];
  for (const phase of actor.phases ?? []) {
    texts.push(
      phase.narrative_beat ?? '',
      phase.counter_play?.effect ?? '',
      ...(phase.state_overrides?.added_traits ?? []),
      ...(phase.state_overrides?.new_actions ?? []),
    );
  }
  return texts.filter(t => t.trim().length > 0);
}

const LIMITED_ANCHORED_QUALIFIER = /\b(?:anchored\s+stance|reaction|bonus\s+action|once\s+per|broken|until|cost)\b/i;
const LIMITED_MOMENTUM_QUALIFIER = /\b(?:bonus\s+action|reaction|once\s+per|cost|until)\b/i;

function itemGrantsBlanketAnchored(item: string): boolean {
  return /\banchored\b/i.test(item) && !LIMITED_ANCHORED_QUALIFIER.test(item);
}

function itemGrantsBlanketMomentum(item: string): boolean {
  return /\bunstoppable\s+momentum\b/i.test(item) && !LIMITED_MOMENTUM_QUALIFIER.test(item);
}

function detectProseDefenseSignals(actor: Partial<Actor>): string[] {
  const items = collectActorProseItems(actor);
  const traitItems = collectActorTraitItems(actor);
  const text = items.join(' \n ');
  const signals: string[] = [];
  if (/\b(?:condition_clear|clears?\s+all\s+(?:current\s+)?conditions|automatically\s+shed(?:s)?\s+all\s+conditions|sheds?\s+all\s+conditions)\b/i.test(text)) {
    signals.push('automatic_condition_clear');
  }
  if (/\b(?:phase\s+shift[^.]{0,80}immune\s+to\s+the\s+last\s+condition|immune\s+to\s+the\s+last\s+condition\s+that\s+affected\s+it)\b/i.test(text)) {
    signals.push('phase_shift_immunity_window');
  }
  const hasBlanketDisplacement =
    BLANKET_DISPLACEMENT_REGEX.test(text) ||
    traitItems.some(itemGrantsBlanketAnchored);
  if (hasBlanketDisplacement) {
    signals.push('blanket_displacement_immunity');
  }
  if (/\b(?:flicker[- ]step|reactive\s+recovery|teleport\s+\d+\s*ft\s+when\s+hit)\b/i.test(text)) {
    signals.push('reactive_mobility');
  }
  const hasBlanketSpeedImmunity =
    BLANKET_SPEED_IMMUNITY_REGEX.test(text) ||
    traitItems.some(itemGrantsBlanketMomentum);
  if (hasBlanketSpeedImmunity) {
    signals.push('blanket_speed_control_immunity');
  }
  if (/\b(?:act[- ]on[- ]fail|even\s+if\s+incapacitated[^.]{0,40}can\s+still\s+take)\b/i.test(text)) {
    signals.push('act_on_fail');
  }
  if (/\b(?:full\s+condition\s+immunity|immune\s+to\s+all\s+conditions)\b/i.test(text)) {
    signals.push('full_condition_immunity');
  }
  return signals;
}

export function detectPersistenceViolations(texts: string[]): string[] {
  const issues: string[] = [];
  for (const text of texts) {
    for (const pattern of RESET_VIOLATION_PATTERNS) {
      if (pattern.test(text)) {
        issues.push(`Phase or defense prose attempts to reset lasting player progress: "${text.trim().slice(0, 140)}".`);
        break;
      }
    }
  }
  return issues;
}

function canonicalTacticsForText(text: string): string[] {
  const found: string[] = [];
  for (const pattern of TACTIC_PATTERNS) {
    if (pattern.advertise.test(text)) found.push(pattern.canonical);
  }
  return found;
}

export function normalizeTacticName(raw: string): string {
  const trimmed = raw.trim();
  for (const pattern of TACTIC_PATTERNS) {
    if (pattern.canonical.toLowerCase() === trimmed.toLowerCase() || pattern.advertise.test(trimmed)) {
      return pattern.canonical;
    }
  }
  return trimmed;
}

export function validateBalanceDefenses(
  mechanics: {
    phase_triggers?: Array<{
      phase_name?: string;
      effect?: string;
      new_mechanic?: string;
      narrative_beat?: string;
      sensory_ledger?: { mechanical?: string };
    }>;
  } | undefined,
  _targets?: Partial<MathEngineTargets>
): void {
  if (!mechanics?.phase_triggers?.length) return;
  const errors: string[] = [];
  for (const trigger of mechanics.phase_triggers) {
    const combined = `${trigger.new_mechanic ?? ''} ${trigger.narrative_beat ?? ''} ${trigger.sensory_ledger?.mechanical ?? ''}`;
    const persistenceIssues = detectPersistenceViolations([combined]);
    errors.push(...persistenceIssues);
    const hasConditionClear =
      trigger.effect === 'Condition_Clear' ||
      /\b(?:clears?\s+all\s+conditions|condition_clear)\b/i.test(combined);
    if (hasConditionClear && /\bimmune\s+to\s+(?:the\s+last\s+condition|all\s+conditions)\b/i.test(combined)) {
      errors.push(`Phase trigger "${trigger.phase_name ?? 'Phase'}" stacks automatic condition clearing with automatic condition immunity.`);
    }
  }
  const clearTriggers = mechanics.phase_triggers.filter(t => t.effect === 'Condition_Clear');
  if (clearTriggers.length >= 2) {
    errors.push(`Balance phase_triggers define ${clearTriggers.length} Condition_Clear phases; replace repeated full cleanses with deliberate, limited defenses.`);
  }
  if (errors.length) {
    throw new Error(`[DEFENSE_POLICY_VIOLATION] ${errors.join(' ')}`);
  }
}

export function validateActorDefenses(
  actors: Array<Partial<Actor>>,
  targets?: Partial<MathEngineTargets>,
  state?: Partial<FullPipelineState>
): void {
  const budget = calculateDefenseBudget(targets);
  const errors: string[] = [];

  for (const actor of actors) {
    const name = actor.name || 'Unnamed Actor';
    const isAnchor = actor.type === 'Anchor';
    const maxDefenses = isAnchor ? budget.maxDefensesPerAnchor : budget.maxDefensesPerNonAnchor;
    const declared = actor.defenses ?? [];

    if (declared.length > maxDefenses) {
      errors.push(`${name}: declares ${declared.length} defenses, exceeding the deliberate limit of ${maxDefenses} for ${isAnchor ? 'Anchor' : actor.type ?? 'actor'} (${budget.resilienceTier} resilience).`);
    }

    const seenCategories = new Set<string>();
    const blanketTactics = new Set<string>();
    for (const defense of declared) {
      const parsed = LimitedDefenseSchema.safeParse(defense);
      if (!parsed.success) {
        errors.push(`${name} defense "${defense?.name ?? 'unnamed'}": missing required cue, cost/limitation, unavailability window, or persisting progress.`);
        continue;
      }
      if (VAGUE_UNAVAILABILITY.test(defense.unavailable_when.trim())) {
        errors.push(`${name} defense "${defense.name}": unavailable_when ("${defense.unavailable_when}") must state a concrete window or state when the defense becomes unavailable.`);
      }
      if (VAGUE_COST.test(defense.cost_or_limitation.trim())) {
        errors.push(`${name} defense "${defense.name}": cost_or_limitation ("${defense.cost_or_limitation}") must state an explicit resource cost, usage cap, or narrow scope.`);
      }
      if (seenCategories.has(defense.category)) {
        errors.push(`${name}: stacks multiple defenses in category "${defense.category}"; select distinct, non-overlapping defenses instead.`);
      }
      seenCategories.add(defense.category);
      if (defense.scope === 'blanket_immunity') {
        for (const tactic of defense.negated_tactics ?? []) {
          blanketTactics.add(normalizeTacticName(tactic));
        }
      }
    }

    if (blanketTactics.size > 0 && declared.length > 1) {
      for (const defense of declared) {
        if (defense.scope === 'blanket_immunity') continue;
        const overlap = (defense.negated_tactics ?? [])
          .map(normalizeTacticName)
          .filter(t => blanketTactics.has(t));
        if (overlap.length > 0) {
          errors.push(`${name}: stacks blanket immunity with "${defense.name}" against the same tactic (${overlap.join(', ')}).`);
        }
      }
    }

    const signals = detectProseDefenseSignals(actor);
    if (signals.includes('phase_shift_immunity_window')) {
      errors.push(`${name}: uses a prohibited Phase Shift 1-round immunity window; replace with a declared, limited defense.`);
    }
    if (signals.includes('automatic_condition_clear') && signals.includes('phase_shift_immunity_window')) {
      errors.push(`${name}: stacks automatic condition clearing with a Phase Shift 1-round immunity window.`);
    }
    if (signals.includes('blanket_displacement_immunity') && signals.includes('reactive_mobility')) {
      errors.push(`${name}: stacks blanket forced-movement immunity with reactive displacement mobility.`);
    }
    if (signals.includes('full_condition_immunity') && (signals.includes('automatic_condition_clear') || signals.includes('act_on_fail'))) {
      errors.push(`${name}: stacks full condition immunity with condition clearing or Act-on-Fail.`);
    }
    if (signals.length >= 3) {
      errors.push(`${name}: stacks ${signals.length} overlapping automatic counter layers (${signals.join(', ')}); replace with deliberate, limited defenses.`);
    }
    if (signals.length > 0 && declared.length === 0) {
      errors.push(`${name}: prose defense signals (${signals.join(', ')}) must be declared in actor.defenses with explicit cue, cost_or_limitation, unavailable_when, and persisting_progress.`);
    }

    for (const issue of detectPersistenceViolations(collectActorPersistenceTexts(actor))) {
      errors.push(`${name}: ${issue}`);
    }
  }

  if (state && actors.length > 0) {
    const masteryChecks = auditMasteryConsistency({
      ...state,
      section_5_actors_structured: {
        chain_of_thought_scratchpad: state.section_5_actors_structured?.chain_of_thought_scratchpad ?? '',
        actors: actors as Actor[],
        section_5_actors: state.section_5_actors_structured?.section_5_actors ?? '',
        mission_stat_block: state.section_5_actors_structured?.mission_stat_block ?? '',
        initiative_tracker: state.section_5_actors_structured?.initiative_tracker ?? '',
      },
    });
    for (const check of masteryChecks) {
      if (check.status === 'negated') {
        errors.push(`Mastery contradiction: advertised "${check.mastery}" (${check.sources.join(', ')}) has zero viable targets because every actor is blanket-immune.`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`[DEFENSE_POLICY_VIOLATION] ${errors.join(' ')}`);
  }
}

function classifyActorAgainstTactic(
  actor: Partial<Actor>,
  canonicalTactic: string
): {
  kind: 'susceptible' | 'limited_defense' | 'immune';
  defense?: { actor: string; defense: string; cue: string; cost_or_limitation: string; unavailable_when: string };
} {
  const actorName = actor.name || 'Unnamed Actor';
  const pattern = TACTIC_PATTERNS.find(p => p.canonical === canonicalTactic);
  const declared = actor.defenses ?? [];

  // 1. Always check declared blanket immunity first so a limited defense never shadows it.
  let matchedLimited: LimitedDefense | undefined;
  for (const defense of declared) {
    const matchesTactic = (defense.negated_tactics ?? []).some(t => normalizeTacticName(t) === canonicalTactic);
    if (!matchesTactic) continue;
    if (defense.scope === 'blanket_immunity') {
      return { kind: 'immune' };
    }
    if (!matchedLimited) matchedLimited = defense;
  }

  // 2. Check prose blanket immunity before returning limited_defense.
  const proseItems = collectActorProseItems(actor);
  const prose = proseItems.join(' \n ');
  if (pattern) {
    const traitItems = collectActorTraitItems(actor);
    const hasHoverTrait = canonicalTactic === 'Topple' &&
      traitItems.some(t => /\bhover\b/i.test(t) && !/\b(?:reaction|bonus\s+action|once\s+per|cost)\b/i.test(t));
    const hasAnchoredImmunity = canonicalTactic === 'Push' && traitItems.some(itemGrantsBlanketAnchored);
    const hasMomentumImmunity = canonicalTactic === 'Slow' && traitItems.some(itemGrantsBlanketMomentum);

    if (hasHoverTrait || hasAnchoredImmunity || hasMomentumImmunity || pattern.blanketImmunity.test(prose)) {
      return { kind: 'immune' };
    }
  }

  // 3. Return declared limited defense if present.
  if (matchedLimited) {
    return {
      kind: 'limited_defense',
      defense: {
        actor: actorName,
        defense: matchedLimited.name,
        cue: matchedLimited.cue,
        cost_or_limitation: matchedLimited.cost_or_limitation,
        unavailable_when: matchedLimited.unavailable_when,
      },
    };
  }

  // 4. Fallback to prose limited counter detection.
  if (pattern && pattern.limitedCounter.test(prose)) {
    return {
      kind: 'limited_defense',
      defense: {
        actor: actorName,
        defense: `Prose defense against ${canonicalTactic}`,
        cue: 'Check actor stat block for visible cue.',
        cost_or_limitation: 'Check actor stat block for explicit reaction/save cost.',
        unavailable_when: 'Check actor stat block for unavailability window.',
      },
    };
  }

  return { kind: 'susceptible' };
}

export function auditMasteryConsistency(state: Partial<FullPipelineState>): MasteryDefenseCheck[] {
  const advertised = new Map<string, Set<string>>();
  const record = (mastery: string, source: string) => {
    const canonical = normalizeTacticName(mastery);
    if (!canonical) return;
    const existing = advertised.get(canonical);
    if (existing) existing.add(source);
    else advertised.set(canonical, new Set([source]));
  };

  for (const interaction of state.mechanics?.mechanics?.mastery_interactions ?? []) {
    const matches = canonicalTacticsForText(interaction);
    if (matches.length) matches.forEach(m => record(m, 'mechanics.mastery_interactions'));
    else if (interaction.trim()) record(interaction, 'mechanics.mastery_interactions');
  }

  for (const axis of state.section_4_zones_structured?.axes ?? []) {
    for (const synergy of axis.mastery_synergies ?? []) {
      record(synergy, `axis:${axis.name}`);
    }
    const axisText = `${axis.passive_trigger ?? ''} ${axis.interaction_trigger ?? ''}`;
    for (const m of canonicalTacticsForText(axisText)) {
      record(m, `axis:${axis.name}`);
    }
  }

  for (const suggestion of state.section_4_zones_structured?.suggestions ?? []) {
    const sugText = `${suggestion.purpose} ${suggestion.mechanics.trigger} ${suggestion.mechanics.success}`;
    for (const m of canonicalTacticsForText(sugText)) {
      record(m, `suggestion:${suggestion.name}`);
    }
  }

  const actors = state.section_5_actors_structured?.actors ?? [];
  const checks: MasteryDefenseCheck[] = [];

  for (const [mastery, sourceSet] of advertised.entries()) {
    const sources = [...sourceSet];
    const susceptible_targets: string[] = [];
    const limited_defense_targets: Array<{ actor: string; defense: string; cue: string; cost_or_limitation: string; unavailable_when: string }> = [];
    const immune_targets: string[] = [];

    for (const actor of actors) {
      const result = classifyActorAgainstTactic(actor, mastery);
      if (result.kind === 'susceptible') {
        susceptible_targets.push(actor.name);
      } else if (result.kind === 'limited_defense' && result.defense) {
        limited_defense_targets.push(result.defense);
      } else {
        immune_targets.push(actor.name);
      }
    }

    const viable_targets = [...susceptible_targets, ...limited_defense_targets.map(d => d.actor)];
    let status: MasteryDefenseCheck['status'] = 'viable';
    let summary: string;

    if (actors.length === 0) {
      status = 'viable';
      summary = `${mastery} advertised (${sources.join(', ')}); roster pending target check.`;
    } else if (viable_targets.length === 0) {
      status = 'negated';
      summary = `${mastery} advertised (${sources.join(', ')}), but all roster targets (${immune_targets.join(', ')}) are blanket-immune.`;
    } else if (susceptible_targets.length === 0) {
      status = 'limited_only';
      summary = `${mastery} faces limited defenses on ${limited_defense_targets.map(d => `${d.actor} (${d.defense})`).join(', ')}; players still make progress by expending enemy costs/windows${immune_targets.length ? ` (immune: ${immune_targets.join(', ')})` : ''}.`;
    } else {
      status = 'viable';
      const limitedNote = limited_defense_targets.length
        ? `; limited defense on ${limited_defense_targets.map(d => `${d.actor} (${d.defense})`).join(', ')}`
        : '';
      const immuneNote = immune_targets.length ? `; immune: ${immune_targets.join(', ')}` : '';
      summary = `${mastery} works directly against ${susceptible_targets.join(', ')}${limitedNote}${immuneNote}.`;
    }

    checks.push({
      mastery,
      sources,
      susceptible_targets,
      limited_defense_targets,
      viable_targets,
      immune_targets,
      status,
      summary,
    });
  }

  return checks;
}

export function buildDefenseAudit(state: FullPipelineState): DefenseAudit {
  const targets = state.math_engine_targets;
  const budget = calculateDefenseBudget(targets);
  const actors = state.section_5_actors_structured?.actors ?? [];
  const actor_defenses: DefenseAudit['actor_defenses'] = [];
  const phase_persistence_issues: string[] = [];
  const violations: string[] = [];

  for (const actor of actors) {
    const declared = actor.defenses ?? [];
    const proseSignals = detectProseDefenseSignals(actor);
    const issues: string[] = [];
    const maxDefenses = actor.type === 'Anchor' ? budget.maxDefensesPerAnchor : budget.maxDefensesPerNonAnchor;

    if (declared.length > maxDefenses) {
      issues.push(`Declares ${declared.length} defenses (budget max: ${maxDefenses}).`);
    }

    const categories = new Set<string>();
    const blanketTactics = new Set<string>();
    let incompleteContract = false;
    let hasBlanketOverlap = false;
    for (const def of declared) {
      if (VAGUE_UNAVAILABILITY.test(def.unavailable_when.trim()) || VAGUE_COST.test(def.cost_or_limitation.trim())) {
        incompleteContract = true;
        issues.push(`Defense "${def.name}" has an incomplete cost or unavailability contract.`);
      }
      if (categories.has(def.category)) {
        issues.push(`Overlapping defenses in category "${def.category}".`);
      }
      categories.add(def.category);
      if (def.scope === 'blanket_immunity') {
        for (const tactic of def.negated_tactics ?? []) {
          blanketTactics.add(normalizeTacticName(tactic));
        }
      }
    }

    if (blanketTactics.size > 0 && declared.length > 1) {
      for (const def of declared) {
        if (def.scope === 'blanket_immunity') continue;
        const overlap = (def.negated_tactics ?? [])
          .map(normalizeTacticName)
          .filter(t => blanketTactics.has(t));
        if (overlap.length > 0) {
          hasBlanketOverlap = true;
          issues.push(`Stacks blanket immunity with "${def.name}" against ${overlap.join(', ')}.`);
        }
      }
    }

    const hasProseStack =
      proseSignals.includes('phase_shift_immunity_window') ||
      (proseSignals.includes('automatic_condition_clear') && proseSignals.includes('phase_shift_immunity_window')) ||
      (proseSignals.includes('blanket_displacement_immunity') && proseSignals.includes('reactive_mobility')) ||
      (proseSignals.includes('full_condition_immunity') && (proseSignals.includes('automatic_condition_clear') || proseSignals.includes('act_on_fail'))) ||
      proseSignals.length >= 3;

    if (hasProseStack) {
      issues.push(`Prohibited or overlapping automatic counter layer detected in prose: ${proseSignals.join(', ')}.`);
    }

    if (proseSignals.length > 0 && declared.length === 0) {
      incompleteContract = true;
      issues.push(`Prose defense signals (${proseSignals.join(', ')}) lack structured cue, cost/limitation, and unavailability entries.`);
    }

    for (const issue of detectPersistenceViolations(collectActorPersistenceTexts(actor))) {
      phase_persistence_issues.push(`${actor.name}: ${issue}`);
      issues.push(issue);
    }

    const stacking_status: 'limited' | 'stacked_violation' =
      hasProseStack || hasBlanketOverlap || declared.length > maxDefenses || categories.size < declared.length
        ? 'stacked_violation'
        : 'limited';

    const contract_completeness: 'complete' | 'incomplete' | 'none' =
      declared.length === 0 && proseSignals.length === 0
        ? 'none'
        : incompleteContract
          ? 'incomplete'
          : 'complete';

    if (issues.length > 0) {
      violations.push(`${actor.name}: ${issues.join(' ')}`);
    }

    actor_defenses.push({
      actor: actor.name,
      role: actor.type || 'Actor',
      declared_defenses: declared,
      prose_defense_signals: proseSignals,
      contract_completeness,
      stacking_status,
      issues,
    });
  }

  const balanceTriggers = state.mechanics?.mechanics?.phase_triggers ?? [];
  const clearTriggers = balanceTriggers.filter(t => t.effect === 'Condition_Clear');
  if (clearTriggers.length >= 2) {
    const msg = `mechanics.phase_triggers defines ${clearTriggers.length} Condition_Clear phases; replace repeated full cleanses with a deliberate limited defense.`;
    phase_persistence_issues.push(msg);
    violations.push(msg);
  }
  for (const trigger of balanceTriggers) {
    const combined = `${trigger.new_mechanic ?? ''} ${trigger.narrative_beat ?? ''} ${trigger.sensory_ledger?.mechanical ?? ''}`;
    const hasClear = trigger.effect === 'Condition_Clear' || /\b(?:clears?\s+all\s+conditions|condition_clear)\b/i.test(combined);
    if (hasClear && /\bimmune\s+to\s+(?:the\s+last\s+condition|all\s+conditions)\b/i.test(combined)) {
      const msg = `Phase trigger "${trigger.phase_name}" stacks automatic condition clearing with automatic condition immunity.`;
      phase_persistence_issues.push(msg);
      violations.push(msg);
    }
    for (const issue of detectPersistenceViolations([combined])) {
      phase_persistence_issues.push(`Phase trigger "${trigger.phase_name}": ${issue}`);
      violations.push(`Phase trigger "${trigger.phase_name}": ${issue}`);
    }
  }

  const mastery_checks = auditMasteryConsistency(state);
  for (const check of mastery_checks) {
    if (check.status === 'negated') {
      violations.push(check.summary);
    }
  }

  const summary = violations.length === 0
    ? `Defense policy verified: ${actors.length} actor(s) audited with no stacked mandatory counters${mastery_checks.length ? ` and ${mastery_checks.length} mastery check(s) aligned` : ''}.`
    : `Defense policy flagged ${violations.length} issue(s): ${violations.join(' | ')}`;

  return DefenseAuditSchema.parse({
    version: 1,
    actor_defenses,
    mastery_checks,
    phase_persistence_issues,
    violations,
    summary,
  });
}

export function renderDefenseSummaryMarkdown(
  actors: Array<Partial<Actor>>,
  defenseAudit?: DefenseAudit
): string {
  const lines: string[] = [];
  const defendedActors = actors.filter(a => (a.defenses?.length ?? 0) > 0);
  if (defendedActors.length > 0) {
    lines.push('### Limited Defenses & Unavailability Windows');
    for (const actor of defendedActors) {
      for (const defense of actor.defenses ?? []) {
        lines.push(`- **${actor.name} - ${defense.name}** (${defense.scope.replaceAll('_', ' ')}):`);
        lines.push(`  - **Cue:** ${defense.cue}`);
        lines.push(`  - **Cost / Limitation:** ${defense.cost_or_limitation}`);
        lines.push(`  - **Unavailable When:** ${defense.unavailable_when}`);
        lines.push(`  - **Persisting Progress:** ${defense.persisting_progress}`);
      }
    }
  }
  if (defenseAudit?.mastery_checks.length) {
    lines.push('### Mastery Opportunity Check');
    for (const check of defenseAudit.mastery_checks) {
      lines.push(`- **${check.mastery}** [${check.status}]: ${check.summary}`);
    }
  }
  return lines.join('\n');
}
