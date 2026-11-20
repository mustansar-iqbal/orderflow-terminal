import { useIndicators } from "./indicators/store";
import { DEFS } from "./settings/defs";
import { useSettings } from "./settings/store";

/** "Reset pane layout": indicator pane sizes/placement (backed up first, nothing removed or hidden) plus the CVD and pane-stack proportions. */
const CHART_KEYS = ["cvd.height", "cvd.collapsed", "ind.panesMaxPct"];
export function resetPaneLayout(): void {
  useIndicators.getState().resetLayout();
  for (const k of CHART_KEYS) { const d = DEFS.find((x) => x.key === k); if (d) useSettings.getState().set(k, d.def); }
}
