import { ZodMcdSchema, ZodPppSchema } from '../../types.js';

export function mechanicalBaseline() {
  const mcd = ZodMcdSchema.parse({
    chain_of_thought_scratchpad: '',
    premise: { setting: 'Gate', tone: 'Heroic', one_fight_day: false, encounter_structure: 'Skirmish', is_boss_fight: false, pipeline_mode: 'Precision', target_rounds: 2 },
    party: { size: 4, avg_level: 5, tier: 2, classes: [], avg_ac: 15, avg_hp_per_pc: 40, avg_hp_pool: 160, avg_dpr: 20, high_threat_pcs: [], weapon_masteries: [], strengths: [], vulnerabilities: [], resource_state: 'Fresh', rest_frequency: 'Mixed', is_dpr_estimated: true, is_ac_estimated: true, is_hp_estimated: true },
    parameters: { target_difficulty: 'Hard', pc_objective: 'Rescue', social_out_required: false, entry_condition: 'fresh', target_outcome: 'heavy_tax' }, flags: {},
  });
  const ppp = ZodPppSchema.parse({ chain_of_thought_scratchpad: '', power_profile: {
    tier_classification: 'B', primary_threat_vector: 'Melee', subclass_force_multipliers: [], known_exploits: [], nova_potential: 'Medium',
    one_fight_day_flags: { active: false, phase_count_required: 0, mandatory_initiative_expertise: false, concentration_break_required: false, xp_budget_modifier: 1 },
    recommended_monster_upgrades: { hp_increase_percent: 0, initiative_bonus: '+0', convert_actions_to_bonus_actions: false, unconditional_bps_resistance: false, solo_boss_legendary_actions: '' }, exploit_mitigations: [],
  } });
  return { mcd, ppp };
}
