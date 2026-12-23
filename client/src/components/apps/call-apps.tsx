import { createContext, useContext, type ReactNode } from "react";
import type { AppLauncherMenuTrigger } from "@/components/apps/app-launcher";

/**
 * THE LAUNCHER, FROM THE CALL BAR (the new look only).
 *
 * The bar is drawn a long way below the page that knows the channel, its
 * permissions and its people, and in two homes (the stage and the composer's
 * dock). So the page provides one function that builds the launcher it already
 * builds for the composer, and the bar gives it a trigger. Null where there is
 * no launcher to open: a DM call, a watch party, a channel that is not this call.
 */
export type RenderCallApps = (trigger: AppLauncherMenuTrigger) => ReactNode;

const CallAppsContext = createContext<RenderCallApps | null>(null);

export const CallAppsProvider = CallAppsContext.Provider;

export function useCallApps(): RenderCallApps | null {
  return useContext(CallAppsContext);
}
