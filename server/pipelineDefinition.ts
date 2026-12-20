// Browser-safe sequence shared by monitoring and the server. Version 1 is the
// historical SERVER order (which differed from the old client display order).
export const PIPELINE_VERSION = 2;
export const LEGACY_STEP_IDS = ['BOT_0_BRIEFING', 'BOT_6_PROFILER', 'BOT_4_BALANCE', 'BOT_3_MECHANIST', 'BOT_2_CARTOGRAPHER', 'BOT_1_NARRATIVE', 'BOT_5_AUDITOR', 'BOT_9_SUMMARIST', 'BOT_8_PUBLISHER', 'BOT_10_STYLIST'] as const;
export const PIPELINE_DEFINITION = [
  { id: 'BOT_0_BRIEFING', name: 'Briefing Officer', bot: 'Bot 0', task: 'MCD Generation' },
  { id: 'BOT_6_PROFILER', name: 'Party Profiler', bot: 'Bot 6', task: 'Party Power Profile' },
  { id: 'BOT_4_BALANCE', name: 'Balance Analyst', bot: 'Bot 4', task: 'Mechanics Block' },
  { id: 'COMBAT_FLOW_DRAFT', name: 'Combat Flow Draft', bot: 'Flow', task: 'Round structure and branches' },
  { id: 'BOT_3_MECHANIST', name: 'Lead Mechanist', bot: 'Bot 3', task: 'Actors supporting combat flow' },
  { id: 'BOT_2_CARTOGRAPHER', name: 'Tactical Cartographer', bot: 'Bot 2', task: 'Terrain supporting combat flow' },
  { id: 'COMBAT_FLOW_RECONCILE', name: 'Combat Flow Reconciliation', bot: 'Flow', task: 'Bind flow to actors and terrain' },
  { id: 'BOT_1_NARRATIVE', name: 'Narrative Architect', bot: 'Bot 1', task: 'Tells and atmosphere' },
  { id: 'BOT_5_AUDITOR', name: 'Editor / Auditor', bot: 'Bot 5', task: 'Mechanical and flow validation' },
  { id: 'BOT_9_SUMMARIST', name: 'Tactical Cards', bot: 'Bot 9', task: 'Render validated round directives' },
  { id: 'BOT_8_PUBLISHER', name: 'Grimoire Publisher', bot: 'Bot 8', task: 'Digital Grimoire Export' },
  { id: 'BOT_10_STYLIST', name: 'Cinematic Stylist', bot: 'Bot 10', task: 'Visual Styling and Polish' },
] as const;
