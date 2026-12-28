/**
 * The footer's link to the public Jam site.
 *
 * HOSTED-ONLY, the same rule as the donation links in `support-links.ts`: the
 * default is off, so a self-hosted build does not link its visitors to
 * jam.pqp.gg. Only our Pages workflow sets `VITE_JAM_SITE_URL`.
 */
export function jamSiteLinkFrom(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return raw.trim() || null;
}

export function jamSiteLink(): string | null {
  return jamSiteLinkFrom(import.meta.env.VITE_JAM_SITE_URL);
}
