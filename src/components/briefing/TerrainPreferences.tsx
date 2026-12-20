import { useId } from "react";
import type { GMSetup } from "../../types";

interface TerrainPreferencesProps {
  setup: GMSetup;
  setSetup: (setup: GMSetup) => void;
}

export function TerrainPreferences({ setup, setSetup }: TerrainPreferencesProps) {
  const id = useId();
  const enabled = setup.generateTerrainSuggestions ?? false;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={`${id}-toggle`} className="section-label">Generate terrain suggestions</label>
        <button
          id={`${id}-toggle`}
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-describedby={`${id}-help`}
          onClick={() => setSetup({ ...setup, generateTerrainSuggestions: !enabled })}
          className="cursor-pointer rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1 text-sm text-zinc-100"
        >
          {enabled ? "On" : "Off"}
        </button>
      </div>
      <p id={`${id}-help`} className="text-sm text-zinc-400">
        Suggest optional terrain features and how to use them. You choose the map and place them.
      </p>
      <label htmlFor={`${id}-notes`} className="section-label block">Existing battlefield / terrain notes</label>
      <textarea
        id={`${id}-notes`}
        className="premium-input w-full min-h-24"
        rows={3}
        value={setup.existingBattlefieldNotes ?? ""}
        onChange={event => setSetup({ ...setup, existingBattlefieldNotes: event.target.value })}
      />
    </div>
  );
}
