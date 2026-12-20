import type { CartographerOutput } from '../types.js';
import { TOYBOX_REGISTRY } from '../constants/toybox.js';

function diceString(target: number): string {
  if (target <= 0) return '0';
  const die = target > 30 ? 10 : 8;
  return `${Math.max(1, Math.round(target / ((die + 1) / 2)))}d${die}`;
}

// Normalize once at the map boundary, before plan generation and checkpoint
// fingerprints. Copy axes so auditing/serialization cannot mutate old inputs.
export function normalizeTerrainDamage(map: CartographerOutput, avgDpr: number): CartographerOutput {
  return { ...map, axes: map.axes.map(axis => {
    const blueprint = TOYBOX_REGISTRY.find(b => axis.name.includes(b.id) || axis.appearance.includes(b.id));
    if (!blueprint) return { ...axis };
    const dice = diceString(blueprint.base_math.dmg_multiplier * avgDpr);
    const normalized = { ...axis };
    for (const field of ['appearance', 'passive_trigger', 'state_change', 'telegraph'] as const) {
      const text = normalized[field];
      if (text) normalized[field] = text
        .replace(/damage equal to [\d.]+\s*x\s*(?:the\s+)?PC\s*DPR/gi, `damage equal to ${dice}`)
        .replace(/[\d.]+\s*x\s*PC\s*DPR/gi, dice);
    }
    return normalized;
  }) };
}
