/**
 * The question word limit, and how words are counted.
 *
 * Both ends of Ask CAAIL read this: the widget disables its send button past the
 * limit (src/components/CaailChatWidget.tsx), and the Worker refuses a question
 * past it (workers/ask/src/index.ts), because the widget is not a trust boundary
 * and anyone can post to the Worker directly. That second check is only worth
 * anything while the two count words the same way and stop at the same number.
 *
 * In a module of its own because until tucca-cellag/caail-planning#157 the
 * Worker kept a copy and the check that held them together read the widget's
 * SOURCE, matched the arrow function with a regex, stripped its one type
 * annotation and ran the result through `new Function`. That test asserted
 * something real, and every part of its machinery existed only because the rule
 * was inside a Preact component where nothing outside the site bundle could
 * import it.
 *
 * Pure: no imports. The ask Worker bundles this file, so it must stay that way.
 * `pnpm --dir workers/ask run typecheck` is what holds it to that: the Worker's tsconfig
 * carries no Vite client types, so an `import.meta.env` read or a DOM-only global
 * added here is a type error in this file, in CI's `worker` job. What that does
 * NOT catch is an import of a package that happens to resolve from the site's
 * node_modules, which would bundle into the Worker and work; nothing checks for
 * that.
 */

/** The most words a question may have. */
export const WORD_LIMIT = 200;

/** Words in a question: whitespace-separated runs, with an empty string counting none. */
export function wordCount(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}
