import { closeAllPanels } from "@/lib/mobile/store";
import { useGlobe } from "@/lib/store/globe";
import { setPanel } from "./actions";
import type { PanelId } from "./registry";

/** Keep the requested panel in view, carrying a selected record into Watchlists. */
export function openGuidePanel(panel: PanelId): void {
  // Keep a modal's opener and the phone sheet available when it closes.
  if (panel === "explore") {
    setPanel(panel, true);
    return;
  }
  const { selected, selectedFeature } = useGlobe.getState();
  closeAllPanels();
  if (panel === "watch" && selected) useGlobe.getState().select(selected, selectedFeature);
  setPanel(panel, true);
}
