import type { User } from "@pqp/shared";
import { useCallback, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { deferredPanel } from "@/components/deferred";
import { isYearRecapPath } from "@/lib/year-recap-path";

const YearRecapStory = deferredPanel(() =>
  import("./year-recap-story").then((m) => ({ default: m.YearRecapStory })),
);

interface YearRecapHostProps {
  user: User | null;
  /** The account exists and has a token. */
  ready: boolean;
  /** Closed with no page of ours to go back to: put the app's own address back. */
  onClosed: () => void;
  /** Opens the invite panel, or null when there is no server they can invite to. */
  onInvite: (() => void) | null;
}

/**
 * Opens the Retrospectiva while the address is `/app/retrospectiva`. Mounted
 * once by `App`; it draws and fetches nothing at any other address.
 */
export function YearRecapHost({ user, ready, onClosed, onInvite }: YearRecapHostProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const open = ready && isYearRecapPath(location.pathname);

  const close = useCallback(() => {
    // Opened from inside the app there is an entry of ours to go back to.
    // Opened by a link (or by `/retrospectiva`, which replaces itself) there
    // is not, and Back would leave pqp.
    const index = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (index > 0) {
      navigate(-1);
    } else {
      onClosed();
    }
  }, [navigate, onClosed]);

  const me = useMemo(
    () =>
      user && {
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        handle: user.handle,
      },
    [user],
  );
  if (!open || !me) {
    return null;
  }
  return (
    <YearRecapStory
      me={me}
      onClose={close}
      onInvite={
        onInvite &&
        (() => {
          onClosed();
          onInvite();
        })
      }
    />
  );
}
