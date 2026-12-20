import type { FullPipelineState } from '../types.js';

const escapeHtml = (text: string) => text
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const markdownText = (text: string) => text.replace(/([\\`*_[\]{}|<>])/g, '\\$1');

function terrainSections(state: FullPipelineState): { heading: string; fields: [string, string][] }[] {
  const policy = state.mcd?.terrain_policy;
  const audit = state.auditor_report?.validation_report.setup_audit;
  if (!policy && !audit) return [];
  const notes = policy?.existingBattlefieldNotes ?? '';
  const suggestions = policy?.generateSuggestions ? state.section_4_zones_structured?.suggestions ?? [] : [];
  return [
    ...(notes.trim() ? [{
      heading: 'Existing battlefield / terrain notes',
      fields: [['GM-supplied', notes] satisfies [string, string]],
    }] : []),
    ...suggestions.map(suggestion => ({
      heading: suggestion.name,
      fields: [
        ['Tactical purpose', suggestion.purpose],
        ['Placement', suggestion.placement],
        ['GM setup check', suggestion.setup_check],
        ['Trigger', suggestion.mechanics.trigger],
        ['Action or resource cost', suggestion.mechanics.cost],
        ['Tell', suggestion.mechanics.tell],
        ['Timing', suggestion.mechanics.timing],
        ['Resolution', suggestion.mechanics.resolution],
        ['Damage', suggestion.mechanics.damage],
        ['Success', suggestion.mechanics.success],
        ['Failure', suggestion.mechanics.failure],
        ['Use limit', suggestion.mechanics.limit],
      ] as [string, string][],
    })),
    ...(audit ? [{
      heading: 'Terrain and counterplay evidence',
      fields: [
        ['Generated terrain', audit.generated_terrain.replaceAll('_', ' ')],
        ['Supplied terrain', audit.supplied_terrain.replaceAll('_', ' ')],
        ['Evidence limits', 'Fields present means described rules, not verified mechanical completeness. Registry values are heuristics, not tactical efficiency. Physical feasibility requires GM setup.'],
      ] satisfies [string, string][],
    }, ...audit.entries.map(item => ({
      heading: `${item.name}: setup checklist`,
      fields: [
        ['Mechanical completeness', item.mechanical_completeness.replaceAll('_', ' ')],
        ['Counterplay', item.counterplay.replaceAll('_', ' ')],
        ['Physical feasibility', 'Requires GM setup'],
        ['Registry heuristic', item.registry_heuristic
          ? `${item.registry_heuristic.blueprint_id}: ${item.registry_heuristic.metric} = ${item.registry_heuristic.value}; no pass/fail threshold`
          : 'No unambiguous registry match; no score'],
        ['Cue', item.checklist.cue], ['Responder', item.checklist.responder],
        ['Movement requirement', item.checklist.movement_requirement],
        ['Action/resource cost', item.checklist.action_resource_cost],
        ['Deadline', item.checklist.deadline], ['Outcome', item.checklist.outcome],
        ['Contextual review', item.contextual_review.assessment],
      ] satisfies [string, string][],
    }))] : []),
  ];
}

const instruction = 'You choose the map and placement. The base encounter works without any terrain suggestions.';

export function renderTerrainMarkdown(state: FullPipelineState): string {
  const sections = terrainSections(state);
  if (!sections.length) return '';
  return ['## Battlefield setup (GM only)', instruction, ...sections.map(({ heading, fields }) =>
    [`### ${markdownText(heading)}`, ...fields.map(([label, value]) =>
      `- **${markdownText(label)}:** ${markdownText(value).replace(/\r?\n/g, '\n  ')}`)].join('\n')
  )].join('\n\n');
}

export function renderTerrainHtml(state: FullPipelineState): string {
  const sections = terrainSections(state);
  if (!sections.length) return '';
  return `<section class="gm-battlefield"><h2>Battlefield setup (GM only)</h2><p>${instruction}</p>${sections.map(({ heading, fields }) =>
    `<h3>${escapeHtml(heading)}</h3><dl>${fields.map(([label, value]) =>
      `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value).replace(/\r?\n/g, '<br>')}</dd>`).join('')}</dl>`
  ).join('')}</section>`;
}
