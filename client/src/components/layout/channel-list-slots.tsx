import { createContext, useContext, type ReactNode } from "react";

/**
 * What the channel list only PLACES and never reads: the sidebar's footer (the
 * call bar, the music, your own panel) and the stories strip.
 *
 * Both are rebuilt by every render of the app, and as plain props a fresh
 * element there re-rendered the whole list each time. Here the list is handed
 * two constant elements, and only these two slots follow the app's renders, so
 * the footer can never be stale and the list is left alone.
 */
export const ChannelListSlots = createContext<{
  footer: ReactNode;
  stories: ReactNode;
}>({ footer: null, stories: null });

function FooterSlot() {
  return useContext(ChannelListSlots).footer;
}

function StoriesSlot() {
  return useContext(ChannelListSlots).stories;
}

export const CHANNEL_LIST_FOOTER = <FooterSlot />;
export const CHANNEL_LIST_STORIES = <StoriesSlot />;
