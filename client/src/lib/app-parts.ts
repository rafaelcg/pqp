/**
 * The chat client's own code in more than one file.
 *
 * `App.tsx` and everything only it needs used to be one file (`App-*.js`), and
 * two deploys in three change something in it, so a person coming back
 * downloaded all of it again for one line. `vite.config.ts` names two more
 * entries, "everything `App.tsx` imports" and "the voice engine". The bundler
 * keeps modules together by which entries reach them, so three files come out:
 * `App.tsx` alone, the voice engine, and the rest. No module is moved by hand,
 * so there is no order to get wrong and no two files that need each other. (Some
 * small shared modules ride along in the last two; pages outside the app do not
 * need either.)
 *
 * The page asks for all of them at once (`defer-entry.ts`): the browser would
 * otherwise find the other two only when the first has arrived.
 */

/** What this needs of a bundler's output. */
export interface BuiltFile {
  type: string;
  name?: string;
  isEntry?: boolean;
  modules?: Readonly<Record<string, { renderedLength: number }>>;
}

/** The names of the two extra entries (`build.rollupOptions.input`). */
export const APP_IMPORTS_ENTRY = "app-imports";
export const APP_VOICE_ENTRY = "app-voice";

/**
 * The files the page asks for on `/app`: `app` itself, the voice engine, and
 * the one that holds most of what `App.tsx` imports (`imported`, module ids).
 * The rest of what it needs is shared with the panels and small, and is found
 * when these arrive, as it always was.
 */
export function appFiles(
  bundle: Readonly<Record<string, BuiltFile>>,
  app: string,
  imported: readonly string[],
): string[] {
  const direct = new Set(imported);
  let rest: string | undefined;
  let most = 0;
  let voice: string | undefined;
  for (const [file, built] of Object.entries(bundle)) {
    if (built.type !== "chunk" || file === app) {
      continue;
    }
    if (built.isEntry && built.name === APP_VOICE_ENTRY) {
      voice = file;
      continue;
    }
    const held = Object.entries(built.modules ?? {}).reduce(
      (sum, [id, module]) => sum + (direct.has(id) ? module.renderedLength : 0),
      0,
    );
    if (held > most) {
      most = held;
      rest = file;
    }
  }
  return [app, rest, voice].filter((file) => file !== undefined);
}
