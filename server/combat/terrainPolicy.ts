import type { Actor, ComplexityBudget, FullPipelineState, GMSetup, MasterContextDocument } from '../types.js';
import { calculateComplexityBudget } from '../services/math/utils.js';

type TerrainPolicy = NonNullable<MasterContextDocument['terrain_policy']>;

export function defaultNewTerrainBrief(setup: GMSetup): GMSetup {
  return {
    ...setup,
    generateTerrainSuggestions: setup.generateTerrainSuggestions ?? false,
    existingBattlefieldNotes: setup.existingBattlefieldNotes ?? '',
  };
}

export function terrainPolicyFor(setup: GMSetup): TerrainPolicy {
  return {
    generateSuggestions: setup.generateTerrainSuggestions ?? true,
    existingBattlefieldNotes: setup.existingBattlefieldNotes ?? '',
  };
}

export function terrainPolicyMatches(state: FullPipelineState, setup: GMSetup): boolean {
  const saved = state.mcd?.terrain_policy;
  const current = terrainPolicyFor(setup);
  return saved?.generateSuggestions === current.generateSuggestions &&
    saved.existingBattlefieldNotes === current.existingBattlefieldNotes;
}

export function complexityBudgetFor(premise: Partial<MasterContextDocument['premise']> | undefined): ComplexityBudget {
  return calculateComplexityBudget(premise);
}

export function maxTerrainSuggestions(premise: MasterContextDocument['premise']): number {
  return complexityBudgetFor(premise).maxTerrainSuggestions;
}

export function maxConsequentialEvents(premise: MasterContextDocument['premise']): number {
  return complexityBudgetFor(premise).maxConsequentialEvents;
}

export function validateActorTerrainIndependence(state: FullPipelineState, actors: Actor[]): void {
  if (state.mcd?.terrain_policy && actors.some(actor => actor.phases?.some(phase =>
    phase.trigger.type === 'ENVIRONMENTAL_FLUX' || phase.environment_shift != null
  ))) {
    throw new Error('Base actor phases cannot depend on environmental triggers or introduce terrain shifts.');
  }
}

export const BASE_TERRAIN_GUIDANCE = `
BATTLEFIELD POLICY (takes precedence over earlier grid, toy, terrain, and axis instructions):
The GM chooses the map, placement, distances, routes, cover and sightlines. Use existingBattlefieldNotes as GM-provided facts and constraints. Preserve explicit features and restrictions. Treat missing placement facts as GM setup questions, never invent them. Ordinary movement and positioning remain legal.
The base encounter never uses generated terrain, hazards, an environmental action, a toy, or a fabricated map. Do not budget for any such effect. Use actor abilities and objectives for pressure and exits. Conditional positional tactics must have a legal actor-based alternative. Actor phases cannot have environmental triggers or terrain shifts. Leave round node terrain arrays empty and never bind commands to terrain or Environment. Describe supplied map facts when relevant without inventing stats or new features for them.
Optional suggestions are written separately. Never invent or incorporate them into the briefing, actor mechanics, base plan, narrative, timeline, or handout prose.
`;
