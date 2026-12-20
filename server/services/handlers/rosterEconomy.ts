import { ActorEconomySchema, type MathEngineTargets } from '../../types.js';

type EconomyActor = {
  name: string; actions: string[]; action_economy?: unknown; traits?: string[];
  behavior_script?: string;
  phases?: { state_overrides: { added_traits?: string[]; new_actions?: string[] } }[];
};

// Allow costs ("as a reaction") and Multiattack's attacks, but not prose grants.
const PROSE_GRANT = /\b(?:extra|additional|another|unlimited)\s+(?:(?:\w+|\d+)\s+){0,3}(?:actions?|reactions?|turns?)\b|\b(?:take|takes|gain|gains|grant|grants|regain|regains|use|uses|has|have)\s+(?:up\s+to\s+)?(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|an?)\s+(?:\w+\s+){0,2}(?:actions?|reactions?|turns?)\s+(?:each|every|per|on|at)\b|\b(?:actions?|reactions?)\s*[:(]\s*\d|\b(?:actions?|reactions?)\s+(?:per|each|every)\s+(?:round|turn)\b/i;

/** Count explicit per-round grants, never the number of menu choices or attacks. */
export function validateRosterEconomy(actors: EconomyActor[], targets: MathEngineTargets): void {
  let total = 0;
  let reactions = 0;
  for (const actor of actors) {
    const prose = [...actor.actions, ...(actor.traits ?? []), actor.behavior_script ?? '',
      ...(actor.phases ?? []).flatMap(phase => [...(phase.state_overrides.added_traits ?? []), ...(phase.state_overrides.new_actions ?? [])])];
    if (prose.some(text => PROSE_GRANT.test(text))) {
      throw new Error(`ROSTER ACTION ECONOMY: ${actor.name} has a prose action grant; express allowances exclusively in action_economy.`);
    }
    const parsed = ActorEconomySchema.safeParse(actor.action_economy);
    if (!parsed.success) throw new Error(`ROSTER ACTION ECONOMY: ${actor.name} requires valid explicit per-round allowances.`);
    const kinds = new Set<string>();
    const covered = new Set<number>();
    for (const grant of parsed.data) {
      if (kinds.has(grant.kind)) throw new Error(`ROSTER ACTION ECONOMY: duplicate ${grant.kind} allowance for ${actor.name}.`);
      kinds.add(grant.kind);
      for (const index of grant.ability_indices) {
        if (covered.has(index) || !actor.actions[index]?.trim()) {
          throw new Error(`ROSTER ACTION ECONOMY: duplicate or missing base ability ${index} for ${actor.name}.`);
        }
        covered.add(index);
      }
      total += grant.uses_per_round;
      if (grant.kind === 'reaction') reactions += grant.uses_per_round;
    }
    if (covered.size !== actor.actions.length) throw new Error(`ROSTER ACTION ECONOMY: every base ability for ${actor.name} must belong to exactly one allowance.`);
  }
  const errors: string[] = [];
  if (total !== targets.target_action_budget) errors.push(`ROSTER ACTION BUDGET MISMATCH: ${total}; deterministic target is ${targets.target_action_budget}.`);
  if (reactions !== targets.reaction_budget) errors.push(`ROSTER REACTION BUDGET MISMATCH: ${reactions}; deterministic target is ${targets.reaction_budget}.`);
  if (errors.length) throw new Error(errors.join('\n'));
}
