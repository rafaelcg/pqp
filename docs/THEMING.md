# Theming — scope

> Produced 2026-08-01 against `main`. Grounded in `client/src/index.css`,
> `client/src/components/layout/settings-modal.tsx`, `client/src/main.tsx` and
> `server/src/schema.sql` as they actually are, not as the docs describe them.

Stages 1–5 shipped (role tokens, light/dark/system, synced preferences, named
appearance presets including Night, high contrast, accent hue). Stage 6 remains
upside. Stage 7 stays off the roadmap.

## Why now

Two visible bugs already come from the dark-only assumption:

- Clerk's sign-in modal renders in Clerk's default light theme inside our dark shell.
  `<ClerkProvider>` in `client/src/main.tsx` passes no `appearance`, and `@clerk/themes` is not
  a dependency.
- Every native `<select>`, range slider and scrollbar draws light OS chrome, because nothing in
  `client/` sets `color-scheme`. **One line fixes this today**, independent of everything else.

pqp also does not honour the OS light/dark setting at all, and user settings never leave the
browser — `LocalSettings` lives only in `localStorage` under `pqp-local-settings`, and
`PATCH /api/me` syncs only `displayName`, `username` and `avatarUrl`.

## What exists today

One dark theme, defined once, in `client/src/index.css`: an `@theme` block with 11 raw OKLCH
values (`ink`/`ink-2`/`ink-3`/`ink-4`, `paper`/`paper-muted`, `signal`/`signal-dim`,
`danger`/`warning`/`success`), 9 semantic aliases, and 3 font families.

The problem is not the palette, it is the naming and the leaks:

- **Components consume the raw names, not the aliases.** `text-paper-muted` ×113,
  `text-paper` ×47, `border-ink-4` ×33, `bg-ink-3` ×32, `text-danger` ×31 — versus
  `text-muted` ×4. The semantic layer exists and is essentially unused.
- **Zero** `dark:` variants, `prefers-color-scheme` queries, or `color-scheme` declarations.
- **Eight places bypass tokens entirely:** the body gradients and `::selection` in `index.css`,
  `.legal-prose`, the emoji-mart rgb-triplet bridge, a popover shadow repeated verbatim in four
  component files, the speaking-ring glow in `voice-avatar.tsx`, a hardcoded `theme="dark"` in
  `emoji-picker-panel.tsx`, and `backgroundColor: "#1a1f2a"` on the Electron `BrowserWindow`.

## Three Tailwind v4 facts this plan depends on

1. `@theme` emits `:root, :host` inside `@layer theme`. An **unlayered** `:root[data-theme=…]`
   block anywhere in `index.css` therefore wins without specificity hacks.
2. Alias indirection (`--color-accent: var(--color-signal)`) survives to runtime rather than
   being resolved at build time — which is what makes runtime theme switching possible at all.
3. `@theme` tree-shakes unused variables. Role tokens are consumed at runtime, not by the
   utility scanner, so the block must become **`@theme static`** — a one-word change.

Never use `@theme inline`: it inlines values and structurally kills runtime overriding. Leave a
comment in `index.css` saying so, because it is the obvious-looking wrong turn.

---

## Stage 1 — role tokens (1–2 days, no visible feature)

Rename colour-named tokens to elevation/role names, and keep the old names as deprecated
aliases pointing at the new ones (`--color-ink-3: var(--color-surface-2)`). All 200+ existing
class names keep working and **no component file changes**. Codemod the class names later; do
not block light mode on it.

Target set: `surface-0..3`, `border`/`border-strong`, `text`/`text-muted`, `indicator`,
`accent`/`accent-hover`/`on-accent`, `danger`/`warning`/`success`, `code-bg`/`code-text`,
`overlay`, `selection`, `focus-ring`, `ring-offset`.

Four of these renames are load-bearing rather than cosmetic:

- The ink ramp runs darkest→lightest and **must invert** for light mode.
- `ink-4` is a border token wearing a surface name — 33 `border-ink-4` uses vs 3 `bg-ink-4`.
- `bg-signal text-ink` appears 5× and needs a real `on-accent` token.
- Code background must be a role, not an alias. In dark, `--color-ink` sits *below* the message
  list; in light it is the page itself, so code blocks would vanish.

Also in this stage: put `--shadow-popover`, `--shadow-speaking` and `--gradient-app-*` in a
plain unlayered `:root` (not `@theme`, which would try to generate utilities for them) and
replace the eight inline literals. Convert the body `background:` shorthand to
`background-color` + `background-image` longhands so a theme can override the colour without
clobbering the gradients. Set `color-scheme: dark` — that alone fixes the native-control bug.

## Stage 2 — Light and System (3–4 days)

A `:root[data-theme="light"]` override block. Light is not an inversion; four things need real
decisions:

- The accent must darken. The current `oklch(0.88 …)` chartreuse fails contrast on white.
- Glows become solid rings — the speaking indicator reads as a smudge on light backgrounds.
- `--color-overlay` is deliberately **not** overridden. A modal scrim must darken in both themes.
- Skeletons need `surface-3` darker than the panel, or every loading state disappears.

New `client/src/lib/theme.ts` and `client/src/hooks/use-theme.ts` with a `matchMedia` listener
for System. A theme radio in `settings-modal.tsx` writing its own `pqp-theme` key — *not* inside
the audio-device blob, because the boot script must not have to parse that.

Anti-flash needs all three of:

1. An inline blocking script in `client/index.html` `<head>`. Vite injects `main.tsx` at the end
   of `<body>`, so a head script paints first. There is no CSP in the repo today; if one is
   added later it needs a hash for this script.
2. Never gate render on `/api/me`.
3. `electron/main.js` reads the persisted theme before `new BrowserWindow` to set
   `backgroundColor` and `nativeTheme.themeSource`.

Add `@clerk/themes` and a `<ClerkThemeBridge>` passing `baseTheme` plus `variables` read from
the resolved custom properties in a `useLayoutEffect`. Pass `theme={resolved}` to emoji-mart
along with hand-written `--rgb-*` triplets per theme.

Force `data-theme="dark"` on the four marketing routes. Those are compositions over a hero
photograph, not app chrome; light-moding them is scope creep.

## Stage 3 — server-side preferences (~2 days)

This absorbs the separate "settings don't follow the user" gap.

```sql
CREATE TABLE IF NOT EXISTS user_preferences (
  user_id    UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings   JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

JSONB validated by a `userPreferencesSchema` in `packages/shared/src/api.ts` (theme,
`muteOnJoin`, `compactPeers`, volumes, notification prefs). A column per preference means a
migration per preference, and this set will churn.

`inputDeviceId` / `outputDeviceId` **must stay local**: a device id from another machine is
meaningless, and `getUserMedia({ audio: { deviceId: { exact } } })` throws on it.

Fold reads into `toPublicUser` so `GET /api/me` carries preferences at zero extra round-trips.
Add `PATCH /api/me/preferences` (upsert, shallow merge, last-write-wins), debounced ~500ms
because `patchLocal` fires on every slider tick. Server wins on read, user action wins on
write — never reconcile-and-write on boot, or a stale tab clobbers the phone.

## Stage 3.5 — high contrast

A third axis, not a fourth appearance. Preference is `default | more | system`.
Resolved is `default | more`. `system` follows `prefers-contrast: more`.

The stylesheet keys off `data-contrast="more"` on `<html>`. The attribute is
absent at default, so existing skins keep their current specificity. High
contrast only retints text, muted text, borders and the indicator. It does not
change layout or accent hue. `--overlay` stays dark in both themes.

Storage is `pqp-contrast` and `user_preferences.settings.contrast`, same
boot-script rule as theme and appearance.

## Stage 4 — named appearance presets

A second axis, not a second `data-theme` value. Brightness stays
`light | dark | system`. The skin is `signal | harmony | hearth | night` plus the
ported `ocean | catppuccin | everforest` (and the seasonal looks, stage 5.5), stored as
`pqp-appearance` and `user_preferences.settings.appearance`.

`signal` is the default pqp look (labelled "pqp (classic)" / "pqp (clássico)" in the picker). `harmony` and `hearth` retint role tokens only.
`night` is a near-black look (true black page and rail, lifted panels). It is
dark-only: picking it pins brightness to dark, and Light / System stay off
until another look is chosen. They do not change layout. They do not use another product's
name or brand hex values. The exception is the three ported looks, credited copies
of MIT palettes (see `DECISIONS.md`); they follow light and dark like the others.
Hearth tints the rail; it does not paint a two-tone
sidebar. The tokens for that exist since stage 5.6, and only `pqp` uses them.

## Modo 2005 (hidden look)

`data-appearance="retro"`: a mid-2000s chat-client skin. Light is Modo 2005,
dark is Madrugada. Found by typing `/2005` in any composer (never sent) or the
Konami code, after which it has a tile in Aparência with a "novo" tag; `/2005`
again, or picking another look, turns it off.

It follows the account: `preferences.appearance = "retro"` while it is on, and
`preferences.easterEggs.retro` (when it was found) puts the tile on every
device. The server is the source of truth; `pqp-appearance-retro` and
`pqp-retro-found` are the fast-path copies the boot script and the first paint
read. In the client it is an overlay on the look underneath, kept in
`pqp-appearance`, so turning it off gives that look back on this device. A
find or a look turned on before this synced is sent up once rather than undone
(`mergeAccountAppearance` in `client/src/lib/appearance.ts`, `mergeFoundAt` in
`retro-look.ts`). The operator's kill switch is `retro_look`, read from
`GET /api/fun/config` (`{ retroLook }`, a 404 counts as on) only by a browser
that found the look; off paints the look underneath and hides the tile.

Tokens (including the `--retro-*` chrome tokens) live in `index.css` and the
bench scores both halves. Structure is `client/src/components/retro/`, one
lazy chunk with its own stylesheet, so nobody outside the look downloads it.
The nudge's `.nudge-shake` shakes harder there, and `.nudge-shake-retro` is the
explicit name for it.

## Stage 5 — accent hue

A fourth axis. Preference is `default` or an integer 0–360. `default` keeps the
look's own accent. A number sets `data-accent="custom"` and `--accent-hue`.

The stylesheet retints accent, hover, on-accent, code text, focus, selection
and glows. Surfaces stay with the named look. Light uses a darker lightness so
yellows still meet the accent-on-surface floor.

Storage is `pqp-accent-hue` and `user_preferences.settings.accentHue`.

## Stage 5.5: seasonal looks

Two more skins on the appearance axis: `halloween` and `christmas`.

Both are dark only, like Night.

- Halloween: aubergine surfaces, pumpkin accent.
- Christmas: pine surfaces, a cranberry rail, a gold accent. It is never red,
  because a red primary button reads as the danger colour.

The picker shows a seasonal look only in its season, or while it is the look
on screen. A corner card invites people once per season
(`docs/ONBOARDING.md`, Seasonal look). The windows live in
`lib/seasonal-looks.ts`; Christmas turns itself on on 1 December with no
deploy. The enum values are permanent: a stored pick keeps working all year.

`chooseLook` in `lib/choose-look.ts` is the one way to pick a look. It notes
the mode before a dark-only look and gives it back on the way out, also when
the person moves between two dark-only looks first.

## Stage 5.6: the new pqp look

`pqp`, labelled "pqp (novo)" / "pqp (new)" / "pqp (nuevo)". Colours and type
only: no layout, no shapes, no logo. `signal` stays the default and nobody is
moved.

**Green is the frame, never the page.** The server rail and the channel or
conversation list are green. Everything somebody reads is neutral: charcoal in
dark, near-white in light. The rail stays dark in light mode.

**How the frame is painted.** The columns carry `data-frame="rail"` or
`data-frame="sidebar"`. Under this look, `index.css` points the surface, text
and border roles at the `--color-sidebar*`, `--color-on-sidebar*`,
`--color-rail-*` and `--color-on-rail*` tokens inside those columns, so the
components keep their classes. In every other look the tokens default to the
roles they stand for and no rule matches. A menu or dialog drawn inside a frame
goes back to the page's colours. A new green column needs only the attribute.

**With the redesign.** This look and the redesign (`docs/DESIGN.md`, "The
redesign (Salas)") are one thing to a person. While `pqp` is the look on screen
the redesign is on, always, and it follows the account to other devices.

- Picking "pqp (novo)" in Aparência gives the full new look.
- Picking any other look gives that look in its normal layout.
- The palette button on the rail and Settings > Beta > Novo visual move between
  "pqp (novo)" and the look used before it (`pqp:look-before-pqp`, this browser;
  the default look when nothing was noted).
- A `pqp-redesign` value stored by an older build decides none of this, so it
  cannot leave new shapes with old colours or the reverse.
- `?redesign=1` / `?redesign=0` win for one visit. A click on the switch drops
  them from the address.
- Where the runtime flag `redesign` alone is on, every look has the new layout,
  and the switch turns the layout off and on for this device without touching
  the look. It is called "Layout novo" there. On `pqp`, which only exists in
  the new layout, off also brings back the look before it, and the switch says so.

`isRedesignOn` in `lib/redesign.ts` is the rule, and the boot script in
`index.html` repeats it.

A custom property is resolved where it is declared. A redesign token derived
from a role on `:root` (`--card-bg`, `--button-*`, `--menu-*`) would carry the
page's colour into a green column. So the redesign's own token blocks list the
frame as an extra selector (first, tests look for the plain one last), and are declared again inside it. A new redesign
token block needs that selector too. The bench measures both columns
(`FRAME_PAIRS` in `client/bench/theme-tokens.mjs`).

**Mentions and role names.** A message that pings you and its `@name` chip use
the warning yellow, never a green. In light, a role's name is drawn no lighter
than `--role-ink-l` and no stronger than `--role-ink-c`, with its own hue. The
stored colour does not change. The bench sweeps every hue against each ground
a name sits on (4.5:1).

**Type.** Onest for text and Parkinsans for headings, self-hosted, latin and
latin-ext. A browser fetches a face when something on screen uses it, so other
looks never download them; they are left out of the service worker's precache.

**The flag.** `pqp_look` (`PQP_LOOK`, global, default off) decides who is
offered the tile and nothing else. Somebody who picked the look keeps it, and
keeps the tile, with the flag off. To try it in one browser first, run this in
the console and reopen Aparência:

```js
localStorage.setItem("pqp:look-preview", "1")
```

**Deploy order.** The server has to accept `appearance: "pqp"` before a client
sends it, or the PATCH is a 400. The tile follows a field only the new server
sends, so the order takes care of itself; the console key skips that check, so
use it after the API deploy. An older web tab draws an unknown look as
`signal`.

**On Android.** The native app reads `appearance` from `GET /api/me` and paints
two looks: this one for `"pqp"`, and its own look for every other value,
unknown ones included. Builds from before that ignore the key. How it works:
[`ANDROID_DESIGN.md`](./ANDROID_DESIGN.md), "The new pqp look".

**On iOS.** The same rule: `"pqp"` paints this look, every other value today's
app, and older builds ignore the key. Two colours are one step off the web's so
small text reaches 4.5:1. How it works: [`IOS.md`](./IOS.md), "The look".

## Later stages (upside, not scoped here)

- **User custom themes** as a constrained set of token values. A form, not a stylesheet.
- **Per-server branding.** Tempting, but it fights the user's own theme choice and needs a clear
  rule about who wins. Do not start it without that rule.

## Not doing: free-form CSS themes

User-authored CSS is untrusted input in the same document as the app. It enables UI redress
(an invisible overlay over the Leave Server button), exfiltration via attribute selectors and
`background-image: url(...)`, and spoofing of system dialogs. It also turns every bug report
into "disable your theme and retry".

The safe subset is **CSS custom property values only**, validated against a known token list,
each parsed as a colour rather than passed through as a string. That is a form with colour
inputs. Stage 5 is a hue only. A full token form is stage 6, and it is enough.

## Effort summary

| Stage | Scope | Effort | Ships on its own |
|---|---|---|---|
| 1 | Role tokens, extract literals, `color-scheme` | 1–2 days | Fixes native-control chrome |
| 2 | Light + System, Clerk bridge, anti-flash | 3–4 days | The actual feature |
| 3 | `user_preferences`, settings sync | ~2 days | All settings follow the user |
| 3.5 | High contrast (`default` / `more` / `system`) | ~half a day | Accessibility |
| 4 | Named presets (`signal` / `harmony` / `hearth` / `night` + three ported) | ~1 day | Extra looks without layout clones |
| 5 | Accent hue picker | ~half a day | Colour without a new skin |
| 6 | Custom themes, server branding | — | Upside |
| 7 | Free-form CSS | — | Never |
