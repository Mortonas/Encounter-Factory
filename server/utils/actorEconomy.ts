import type { z } from 'zod';
import type { ActorEconomySchema } from '../types.js';

/** These grants are rules, not model-written summary totals. Legacy actors have none. */
export function actorEconomyText(actor: { actions: string[]; action_economy?: z.infer<typeof ActorEconomySchema> }): string {
  if (!actor.action_economy) return '';
  return 'These are the only action allowances. Traits, abilities and phases cannot grant additional uses or turns. ' + actor.action_economy.map(grant =>
    `${grant.kind}: ${grant.uses_per_round}/round, shared across [${grant.ability_indices.map(i => actor.actions[i]).join('; ')}]. Window/trigger: ${grant.trigger}.`
  ).join(' ');
}

export function actorAllowancesHtml(actors: { name: string; actions: string[]; action_economy?: z.infer<typeof ActorEconomySchema> }[]): string {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const entries = actors.filter(actor => actor.action_economy).map(actor => `<li>${escape(actor.name)}: ${escape(actorEconomyText(actor))}</li>`);
  return entries.length ? `<section><h2>Authoritative action allowances</h2><p>Only these allowances grant actions; ability options share the listed uses.</p><ul>${entries.join('')}</ul></section>` : '';
}
