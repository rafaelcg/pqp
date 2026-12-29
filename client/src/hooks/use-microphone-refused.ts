import { useEffect, useState } from "react";

/**
 * Whether this browser has already been told no for the microphone, so a call
 * would start without one. Asks for nothing: it only reads the answer, and a
 * browser that cannot say reads as "not refused".
 */
export function useMicrophoneRefused(enabled: boolean): boolean {
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let status: PermissionStatus | null = null;
    let gone = false;
    const read = () => setRefused(status?.state === "denied");
    void navigator.permissions
      ?.query({ name: "microphone" as PermissionName })
      .then((answer) => {
        if (gone) {
          return;
        }
        status = answer;
        status.addEventListener("change", read);
        read();
      })
      .catch(() => {});
    return () => {
      gone = true;
      status?.removeEventListener("change", read);
    };
  }, [enabled]);
  return refused;
}
