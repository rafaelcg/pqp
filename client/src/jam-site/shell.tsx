import { MoonIcon as Moon, Music2Icon, SunIcon as Sun, UserIcon, XIcon } from "./icons";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { jamLanguage, jt } from "@/lib/i18n/jam-site";
import { useAsk } from "./auth-sheet";
import { jamAttribution, mainHref } from "./attribution";
import { useInbox } from "./inbox-context";
import { minePath } from "./inbox-ui";
import { jamIntentHref } from "@/lib/jam-intent";
import { chooseLanguage, JAM_LANGUAGES, withLanguage } from "./language";
import { Link, mainOrigin, useJamRoute } from "./router";
import { jamPath } from "./route";
import { appHref, signOutFromSite, useSignedIn } from "./session";
import { setBrightness, useBrightness } from "./theme";
import { buttonClass } from "./ui";
import { cn } from "./util";

/** The frame of every page: a quiet header, the page, a quiet footer. */

export const CONTAINER = "mx-auto w-full max-w-[76rem] px-4 sm:px-8";

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("whitespace-nowrap font-brand text-[22px] leading-none tracking-tight", className)}>
      pqp <span className="text-accent">jam</span>
    </span>
  );
}

export function ThemeToggle() {
  const brightness = useBrightness();
  const next = brightness === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      onClick={() => setBrightness(next)}
      aria-label={jt("theme.toggle")}
      data-jam-theme-toggle=""
      className={cn(buttonClass.base, buttonClass.icon, "max-[359px]:w-9")}
    >
      {brightness === "dark" ? <Sun className="h-[18px] w-[18px]" aria-hidden /> : <Moon className="h-[18px] w-[18px]" aria-hidden />}
    </button>
  );
}

/**
 * Where "Entrar" was. A visitor the app says is signed in (`session.ts`) gets
 * their initial and "Tuas músicas", linking to that list in the app (the songs they
 * started and the parts they sent, each with its answer: round 3, N-3); everybody else gets
 * "Entrar". Both are drawn at every width: at 390 px "Entrar" used to be hidden
 * altogether (finding m10), which left a signed-out phone with no way to sign in.
 */
const MENU_ITEM =
  "flex min-h-11 w-full items-center rounded-[var(--radius-control)] px-3 text-left text-[15px] font-semibold text-text outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-focus-ring";

/**
 * The account chip as a menu (only while `jam_site_inbox` is on). Two entries: "Tuas músicas" and "Sair". "Sair" ends
 * the site's token, takes every local copy away and goes to the app's origin to sign out of the account there
 * (`signOutFromSite`), and comes back to this site signed out. Closes on an outside press and on Escape.
 */
function AccountMenu({
  chip,
  label,
  title,
  className,
  mine,
}: {
  chip: ReactNode;
  label: string;
  title: string;
  className: string;
  mine: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const press = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", press);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", press);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <div ref={box} className="relative" onClick={(event) => (event.target as HTMLElement).closest("[role=menuitem]") && setOpen(false)}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={title}
        data-jam-account=""
        data-jam-account-menu=""
        onClick={() => setOpen((before) => !before)}
        className={className}
      >
        {chip}
      </button>
      {open && (
        <div
          role="menu"
          aria-label={jt("account.menu")}
          data-jam-menu=""
          className="absolute right-0 top-full z-40 mt-2 w-56 rounded-[var(--radius-panel)] border border-border bg-surface-1 p-1 shadow-lg"
        >
          {mine}
          <button type="button" role="menuitem" data-jam-signout="" onClick={signOutFromSite} className={MENU_ITEM}>
            {jt("account.signOut")}
          </button>
        </div>
      )}
    </div>
  );
}

function AccountLink() {
  const signedIn = useSignedIn();
  const inbox = useInbox();
  const { mount } = useJamRoute();
  if (signedIn) {
    const initial = signedIn.name ? (Array.from(signedIn.name)[0] ?? "").toLocaleUpperCase() : "";
    // With the site's inbox on and a token the app left, "Tuas músicas" is a page of THIS site (`mine.tsx`) and the
    // chip carries a count; otherwise it is the app's own view, as it always was (`jam_site_inbox`).
    const onSite = inbox.status !== "off";
    const label = inbox.badge > 0 ? `${jt("nav.account")}, ${jt("inbox.badge", { count: inbox.badge })}` : jt("nav.account");
    const chip = (
      <>
        <span className="relative shrink-0">
          <span
            aria-hidden="true"
            className="grid h-8 w-8 place-items-center rounded-full bg-accent-soft text-sm font-extrabold text-on-accent-soft"
          >
            {initial || <UserIcon className="h-4 w-4" />}
          </span>
          {inbox.badge > 0 && (
            <span
              aria-hidden="true"
              data-jam-badge={inbox.badge}
              className="jam-badge absolute -right-1.5 -top-1.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-accent px-1 text-[11px] font-extrabold leading-none text-on-accent ring-2 ring-surface-0"
            >
              {inbox.badge > 9 ? "9+" : inbox.badge}
            </span>
          )}
        </span>
        {/* On a phone the short word says what the initial opens ("Músicas"): a bare note read as an unlabelled icon (launch screenshots, problem 7). Under 360 px there is no room for it, and the note stays, named by the link's own label. */}
        <Music2Icon className="h-4 w-4 shrink-0 text-text-secondary min-[360px]:hidden" aria-hidden />
        <span className="max-w-[6rem] truncate text-[13px] font-semibold text-text-secondary max-[359px]:hidden sm:hidden" data-jam-account-short="">
          {jt("nav.accountShort")}
        </span>
        {/* The door is named for what is behind it: the account chip opens "Tuas músicas" in the app (round 3, N-3). The name is in the title and on the initial. */}
        <span className="max-w-[9rem] truncate max-sm:hidden" data-jam-account-label="">
          {jt("nav.account")}
        </span>
      </>
    );
    const title = signedIn.name ? `${signedIn.name} · ${jt("nav.account")}` : jt("nav.account");
    const className = cn(buttonClass.base, buttonClass.ghost, "h-11 gap-1.5 px-1 text-sm min-[390px]:gap-2 sm:pl-1.5 sm:pr-4");
    if (inbox.enabled) {
      // The inbox is on: the chip is an account menu ("Tuas músicas", "Sair"), so a person who came to jam can leave.
      return (
        <AccountMenu
          chip={chip}
          label={label}
          title={title}
          className={className}
          mine={
            onSite ? (
              <Link role="menuitem" href={minePath(mount)} className={MENU_ITEM} data-jam-menu-mine="">
                {jt("nav.account")}
              </Link>
            ) : (
              <a role="menuitem" href={appHref("/app?jam=mine")} className={MENU_ITEM} data-jam-menu-mine="">
                {jt("nav.account")}
              </a>
            )
          }
        />
      );
    }
    return onSite ? (
      <Link href={minePath(mount)} aria-label={label} title={title} data-jam-account="" className={className}>
        {chip}
      </Link>
    ) : (
      <a href={appHref("/app?jam=mine")} aria-label={label} title={title} data-jam-account="" className={className}>
        {chip}
      </a>
    );
  }
  // With the site's inbox on, "Entrar" is a Jam link too: after signing in a person lands on "Tuas músicas" (and,
  // for an account made here, goes straight back to this site), never on the app's front door.
  const signInHref = inbox.enabled
    ? withLanguage(jamIntentHref({ kind: "mine" }, mainOrigin(), jamAttribution()))
    : mainHref("/app", mainOrigin());
  return (
    <a href={signInHref} data-jam-signin="" className={cn(buttonClass.base, buttonClass.ghost, "h-11 px-2 text-sm max-[359px]:px-1.5 min-[390px]:px-2.5 min-[430px]:px-[18px]")}>
      {jt("nav.signIn")}
    </a>
  );
}

export function Header() {
  const { mount, view } = useJamRoute();
  const ask = useAsk();
  const home = jamPath(mount, { kind: "home" });
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-surface-0">
      <div className={cn(CONTAINER, "flex h-16 items-center gap-1 min-[430px]:gap-3")}>
        <Link
          href={home}
          aria-label={jt("nav.home")}
          className="inline-flex h-11 items-center rounded-[var(--radius-control)] outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <Wordmark className="max-[389px]:text-[18px]" />
        </Link>
        <nav aria-label={jt("nav.label")} className="ml-3 hidden sm:block">
          <Link
            href={home}
            aria-current={view.kind === "home" ? "page" : undefined}
            className={cn(
              "inline-flex h-10 items-center rounded-[var(--radius-pill)] px-4 text-sm font-bold outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
              view.kind === "home" ? "bg-surface-2 text-text" : "text-text-secondary hover:bg-surface-2 hover:text-text",
            )}
          >
            {jt("nav.explore")}
          </Link>
        </nav>
        <span className="flex-1" />
        <AccountLink />
        {/* below 480 px the long label ("Começar uma jam") does not fit beside the wordmark, "Entrar" and the toggle (390
            px is a common phone): the short one is drawn and the long one stays the name, which still contains it */}
        <button type="button" data-jam-start="" aria-label={jt("nav.start")} onClick={() => ask({ kind: "start" })} className={cn(buttonClass.base, buttonClass.primary, "h-11 px-3 text-sm max-[389px]:px-2.5 min-[430px]:px-[18px]")}>
          <span className="max-[479px]:hidden">{jt("nav.start")}</span>
          <span className="min-[480px]:hidden" aria-hidden="true">
            {jt("nav.startShort")}
          </span>
        </button>
        <ThemeToggle />
      </div>
    </header>
  );
}

/**
 * The language choice: three plain buttons, each named in its own language (and
 * marked with it, so a screen reader says "English" in English), the current one
 * pressed. A button and not a link because it reloads into the choice
 * (`language.ts`). No motion: a reload is its own transition.
 */
export function LanguageSwitch() {
  const current = jamLanguage();
  return (
    <div role="group" aria-label={jt("footer.language")} data-jam-language="" className="flex flex-wrap items-center max-sm:-mx-2 sm:-mr-2">
      {JAM_LANGUAGES.map(({ locale, label }) => (
        <button
          key={locale}
          type="button"
          lang={locale}
          aria-pressed={locale === current}
          data-jam-language-option={locale}
          onClick={() => {
            if (locale !== current) chooseLanguage(locale);
          }}
          className={cn(
            "inline-flex min-h-11 min-w-11 items-center justify-center rounded-sm px-2 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
            locale === current ? "font-bold text-text" : "",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function Footer() {
  const origin = mainOrigin();
  // 44 px tall hit area, and the footer's padding gives back what the links take, so it looks as it did
  const link = "inline-flex min-h-11 min-w-11 items-center rounded-sm hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring";
  return (
    <footer className="mt-16 border-t border-border">
      <div className={cn(CONTAINER, "flex flex-col gap-1 py-5 text-sm text-text-secondary sm:flex-row sm:items-center sm:gap-x-6")}>
        <span className="max-sm:py-1">{jt("footer.line")}</span>
        <span className="flex-1 max-sm:hidden" />
        {/* the three links are one unit: on a phone they stay on one line under the sentence, never one orphaned word */}
        <nav className="flex flex-wrap gap-x-6" aria-label={jt("footer.line")}>
          <a className={link} href={mainHref("/", origin)}>
            {jt("footer.pqp")}
          </a>
          <a className={link} href={`${origin}/terms`}>
            {jt("footer.terms")}
          </a>
          <a className={link} href={`${origin}/privacy`}>
            {jt("footer.privacy")}
          </a>
        </nav>
        <LanguageSwitch />
      </div>
    </footer>
  );
}

export function Page({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-surface-0 text-text">
      <a
        href="#jam-main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-accent focus:px-4 focus:py-2 focus:text-on-accent"
      >
        {jt("nav.skip")}
      </a>
      <Header />
      <main id="jam-main" className="flex-1">
        {children}
      </main>
      <Footer />
    </div>
  );
}

/**
 * What the public page says when the app sent somebody back (`?from=app`,
 * `lib/jam-intent.ts`): recording in the app is on its way. Dismissable, and it
 * takes the marker off the address so a reload does not bring it back.
 */
export function FromAppNotice({ body }: { body: string }) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get("from") === "app") {
        url.searchParams.delete("from");
        window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // The notice just stays on the address; nothing breaks.
    }
  }, []);
  if (!open) return null;
  return (
    <div className="mt-3 flex items-start gap-3 rounded-[var(--radius-card)] border border-border bg-surface-1 py-3 pl-4 pr-2" role="status" data-jam-from-app="">
      <div className="min-w-0 flex-1">
        <p className="font-bold">{jt("fromApp.title")}</p>
        <p className="mt-0.5 text-sm text-text-secondary">{body}</p>
      </div>
      <button
        type="button"
        onClick={() => setOpen(false)}
        aria-label={jt("sheet.close")}
        className={cn(buttonClass.base, buttonClass.icon)}
      >
        <XIcon className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
