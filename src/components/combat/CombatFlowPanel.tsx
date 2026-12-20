import { useId, useState } from 'react';
import { combatNodes, type CombatPlan } from '../../../server/combat/schema';
import { graphEntries, renderCombatDownload, renderCombatFlowText } from '../../../server/combat/presentation';

function labelLines(text: string, maximum: number) {
  const chunks = text.match(/.{1,34}(?:\s|$)|.{1,34}/g)?.map(s => s.trim()) ?? [];
  const lines = chunks.slice(0, maximum);
  if (chunks.length > maximum) lines[maximum - 1] = `${lines[maximum - 1].slice(0, 31)}…`;
  return lines;
}

export function CombatFlowPanel({ plan }: { plan: CombatPlan }) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const panelId = useId();
  const markerId = useId().replace(/:/g, '');
  const entries = graphEntries(plan);
  const positions = new Map(entries.map(n => {
    const row = entries.filter(e => e.round === n.round).findIndex(e => e.id === n.id);
    return [n.id, { x: (n.round - 1) * 350 + 15, y: row * 170 + 25 }];
  }));
  const height = Math.max(3, ...entries.map(n => entries.filter(e => e.round === n.round).length)) * 170;
  const transitions = combatNodes(plan).flatMap(n => n.transitions.map((t, index) => ({ ...t, source: n.id, index })));
  const entryName = (id: string) => {
    const entry = entries.find(e => e.id === id);
    return entry ? entry.round <= plan.rounds.length ? `Round ${entry.round}: ${entry.caption}` : entry.label : id;
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([renderCombatDownload(plan)], { type: 'text/markdown;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'Encounter-Combat-Flow.md';
    anchor.click();
    URL.revokeObjectURL(url);
  };
  const controlClass = 'rounded-lg border border-zinc-500/40 px-3 py-2 text-sm font-medium hover:bg-zinc-500/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current';
  return <section aria-labelledby={titleId} className="rounded-xl border border-zinc-500/30 p-4 print:hidden">
    <h3 id={titleId} className="mb-3 text-lg font-semibold">Combat flow</h3>
    <div className="flex flex-wrap gap-4">
      <button type="button" className={controlClass} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(v => !v)}>{open ? 'Hide combat flow' : 'View combat flow'}</button>
      <button type="button" className={controlClass} onClick={download}>Download combat flow</button>
    </div>
    {open && <div id={panelId} className="mt-4 space-y-4">
      <p>Check exits at any time. Apply every matching override and independent cancellation rule. Arrows describe transitions, not automatic event execution.</p>
      <div tabIndex={0} role="region" aria-label="Combat flow diagram" className="overflow-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current">
        <svg role="img" aria-label="Combat flow by round; numbered transition conditions and complete instructions follow" width={(plan.rounds.length + 1) * 350} height={height}>
          <defs><marker id={markerId} markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L0,6 L8,3 z" fill="currentColor" /></marker></defs>
          {transitions.map((t, i) => {
            const a = positions.get(t.source); const b = positions.get(t.target);
            return a && b ? <g key={`${t.source}-${t.index}`}><path d={`M${a.x + 270},${a.y + 55} C${a.x + 310},${a.y + 55} ${b.x - 30},${b.y + 55} ${b.x},${b.y + 55}`} fill="none" stroke="currentColor" opacity="0.5" markerEnd={`url(#${markerId})`}><title>{`${i + 1}. ${t.condition}`}</title></path><text x={a.x + 280} y={a.y + 20 + t.index * 18} fill="currentColor" fontSize="11">{i + 1}</text></g> : null;
          })}
          {entries.map(n => {
            const p = positions.get(n.id);
            if (!p) return null;
            return <g key={n.id} transform={`translate(${p.x},${p.y})`}><title>{`${n.label}. ${n.caption}`}</title><rect width="270" height="130" rx="8" fill="#faf6eb" stroke="#57534e" /><text fill="#292524" fontSize="12">{labelLines(n.label, 3).map((line, i) => <tspan key={i} x="10" y={22 + i * 17}>{line}</tspan>)}</text><text fill="#57534e" fontSize="11">{labelLines(n.caption, 2).map((line, i) => <tspan key={i} x="10" y={91 + i * 15}>{line}</tspan>)}</text></g>;
          })}
        </svg>
      </div>
      <details open><summary className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current">Numbered transition conditions</summary><ol className="list-decimal pl-6 space-y-2">{transitions.map((t, i) => <li key={i}>{entryName(t.source)} → {entryName(t.target)}: {t.condition}</li>)}</ol></details>
      <details><summary className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current">Text version and complete branch cards</summary><pre className="whitespace-pre-wrap text-sm mt-4">{renderCombatFlowText(plan)}</pre></details>
    </div>}
  </section>;
}
