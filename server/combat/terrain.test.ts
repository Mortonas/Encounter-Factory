import { describe, expect, it } from 'vitest';
import { branchingState } from './fixture.js';
import { normalizeTerrainDamage } from './terrain.js';
import { inputFingerprint } from './checkpoints.js';

describe('terrain normalization before reconciliation', () => {
  it('copies inputs, normalizes all supported descriptions, and is idempotent across checkpoints', () => {
    const state = branchingState();
    Object.assign(state.section_4_zones_structured!.axes[0], {
      appearance: 'T-01: 2.0x PC DPR', passive_trigger: 'Damage equal to 2.0x the PC DPR',
      state_change: 'Apply 2.0 x PC DPR', telegraph: 'Threatens 2.0x PC DPR',
    });
    const original = structuredClone(state.section_4_zones_structured!);
    const normalized = normalizeTerrainDamage(state.section_4_zones_structured!, 20);
    expect(state.section_4_zones_structured).toEqual(original);
    for (const field of ['appearance', 'passive_trigger', 'state_change', 'telegraph'] as const) {
      expect(normalized.axes[0][field]).toContain('7d10');
      expect(normalized.axes[0][field]).not.toContain('PC DPR');
    }
    expect(normalizeTerrainDamage(normalized, 20)).toEqual(normalized);
    state.section_4_zones_structured = normalized;
    const fingerprint = inputFingerprint(state, 6);
    expect(inputFingerprint({ ...state, section_4_zones_structured: normalizeTerrainDamage(normalized, 20) }, 6)).toBe(fingerprint);
  });
});
