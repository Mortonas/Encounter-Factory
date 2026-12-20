import fs from 'fs/promises';
import path from 'path';
import { sanitizeHtml } from '../../src/utils/sanitizeHtml.js';
import { normalizeEncounterBodyHtml, withCombatCardsHtml } from '../combat/presentation.js';

/**
 * generateStandaloneHtml
 * 
 * Takes the styled content and wraps it in the Grimoire template.
 * Injects necessary scripts for offline resilience and interactivity.
 */
export async function generateStandaloneHtml(content: string, jobId: string, obsidianMarkdown: string, jobData?: any): Promise<string> {
  const templatePath = path.join(process.cwd(), 'Base', 'template.html');
  let html = await fs.readFile(templatePath, 'utf-8');
  const actors = jobData?.section_5_actors_structured?.actors;

  // Shared Markdown parsing, drop-cap prestige pass, and stat-block normalization.
  let parsedContent = normalizeEncounterBodyHtml(content, {
    parseMarkdown: 'always',
    stripCombatCards: Boolean(jobData?.combat_plan),
    addDropCap: true,
    actors: jobData?.combat_plan?.version === 2 ? actors : undefined,
  });

  // Compose after layout processing, then sanitize with the rest of the document.
  parsedContent = withCombatCardsHtml(parsedContent, jobData?.combat_plan, actors);

  // --- GM INTELLIGENCE: Section Wrapping ---
  parsedContent = parsedContent
    .replace(/<!-- TACTICAL BRIEFING START -->/g, '<div class="tactical-briefing">')
    .replace(/<!-- TACTICAL BRIEFING END -->/g, '</div>')
    .replace(/<!-- MECHANICAL APPENDIX START -->/g, '<div class="mechanical-appendix">')
    .replace(/<!-- MECHANICAL APPENDIX END -->/g, '</div>');

  parsedContent = sanitizeHtml(parsedContent);

  // Injected Variables
  const title = jobData?.mcd?.premise?.setting || "Encounter Module";
  const level = jobData?.mcd?.party?.avg_level || "--";
  const difficulty = jobData?.mcd?.parameters?.target_difficulty || "--";
  const metaStr = `Level ${level} • ${difficulty}`;

  // Inject the content into the template
  html = html.split('{{ content }}').join(parsedContent);
  if (jobData?.combat_plan) html = html.replace('</style>', '[data-combat-cards] article { break-inside: avoid; margin-block: 1.5rem; } [data-combat-cards] dd { margin-bottom: .6rem; } [data-combat-cards] a, .stat-block-intent a { text-decoration: underline; text-underline-offset: 2px; } .stat-block-intent { border-left: 3px solid var(--accent-gold, currentColor); padding: .5rem .75rem; margin: .5rem 0 .75rem; background: rgba(184, 145, 58, 0.08); } @media print { [data-combat-cards] details::details-content { content-visibility: visible !important; display: block !important; } }</style>');

  // Update title for the specific encounter
  html = html.replace('<title>Encounter Factory | Grimoire Module</title>', `<title>Grimoire | ${title}</title>`);

  // Inject data for the client-side script
  const escapedMarkdown = obsidianMarkdown.replace(/`/g, '\\`').replace(/\$/g, '\\$');
  
  html = html.replace('{{ obsidian_markdown }}', escapedMarkdown);
  html = html.replace('{{ job_id }}', jobId);
  html = html.replace('{{ encounter_title }}', title);
  html = html.replace('{{ encounter_meta }}', metaStr);
  html = html.replace('{{ difficulty_badge }}', difficulty.toUpperCase());

  return html;
}
