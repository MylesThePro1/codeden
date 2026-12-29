import { useLayoutStore } from "@/stores/layout";
import { useUiStore } from "@/stores/ui";

/**
 * Open the Files tab and focus its finder: the Find file shortcut (Ctrl/Cmd+P) and the
 * Find file button in the tab bar.
 */
export function openFilesFinder() {
  useLayoutStore.getState().openRightTab("files");
  useUiStore.getState().requestFindFile();
}
