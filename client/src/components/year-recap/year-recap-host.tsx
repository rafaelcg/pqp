import type { User } from "@pqp/shared";
import { useCallback, useMemo } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { deferredPanel } from "@/components/deferred";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useTranslation } from "@/lib/i18n";
import { isYearRecapPath, type YearRecapLocationState } from "@/lib/year-recap-path";

const YearRecapStory = deferredPanel(
  () => import("./year-recap-story").then((m) => ({ default: m.YearRecapStory })),
  null,
  ({ onClose }) => <StoryFailed onClose={onClose} />,
);

/** The story's code did not load. Its own look is in that code, so this is an ordinary dialog. */
function StoryFailed({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      size="sm"
      title={t("yearRecap.error.title")}
      description={t("yearRecap.error.code")}
      onClose={onClose}
      footer={<Button onClick={onClose}>{t("yearRecap.close")}</Button>}
    >
      {null}
    </Dialog>
  );
}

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
    // Opened from inside the app, the entry before this one is the app. Opened
    // by a link it is the landing page, another site or nothing.
    if ((location.state as YearRecapLocationState)?.yearRecapInside) {
      navigate(-1);
    } else {
      onClosed();
    }
  }, [location.state, navigate, onClosed]);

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
