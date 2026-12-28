import { createContext, useContext } from "react";
import type { ContextMenuItemDef } from "@/components/ui/context-menu";

/**
 * Jam mode's account menu (`lib/jam-mode.ts`): the two things somebody who came to jam may still want from the app,
 * "Abrir o pqp" and "Sair", offered INSIDE the song's own "more" menu and nowhere else (no strip, no corner card, no
 * link in the page). `JamModeApp` provides them; outside jam mode the context is empty and the menu is what it was.
 */
export const JamModeMenuContext = createContext<readonly ContextMenuItemDef[]>([]);

export const useJamModeMenuItems = (): readonly ContextMenuItemDef[] => useContext(JamModeMenuContext);
