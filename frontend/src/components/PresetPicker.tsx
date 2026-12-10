import { allPresetNames, useSettings } from "../lib/settings/store";
import { useUi } from "../lib/ui";

/** Header switcher for workspace presets (built-in + saved). Applying one only touches the keys that preset manages. */
export default function PresetPicker() {
  const { presets, activePreset, applyPreset, savePreset } = useSettings();
  return (
    <div className="flex items-center gap-1 text-xs">
      <select aria-label="Workspace preset" value={activePreset} onChange={(e) => e.target.value && applyPreset(e.target.value)} className="bg-bg border border-line rounded px-1 h-7 text-slate-200" title="Workspace preset">
        <option value="">Preset: custom</option>{allPresetNames(presets).map((n) => <option key={n} value={n}>{n}{presets[n] ? " ✎" : ""}</option>)}
      </select>
      <button className="px-2 h-7 rounded border border-line text-slate-300 hover:text-strong" title="Save the current workspace as a preset (same name overrides a built-in)"
        onClick={() => { const n = window.prompt("Save workspace preset as", activePreset || ""); if (n?.trim()) savePreset(n); }}>Save</button>
      <button className="px-2 h-7 rounded border border-line text-slate-300 hover:text-strong" title="Settings" onClick={() => useUi.getState().open("settings")}>⚙ Settings</button>
    </div>
  );
}
