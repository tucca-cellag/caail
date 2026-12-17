/**
 * media.ts — shared primitives for parsing curated link lists out of Markdown.
 *
 * Talks.md (talks.ts), the Primers/*.md files (primers.ts) and AwesomeLists.md
 * (awesome-lists.ts) follow one authoring shape: an H1, a lede paragraph, then
 * `##` sections whose bullet lists hold one link per item, optionally trailed by
 * a note after a separator. This module owns every rule common to the three:
 * YouTube id extraction, item-kind classification, section-intro lifting, the
 * title/lede lift, the note separator, and the page-shape guard.
 *
 * **One rule, one implementation.** The separator and the shape guard are the
 * reason this module exists rather than each parser carrying its own: three
 * copies drifted apart, which is what tucca-cellag/caail-planning#643 fixed.
 * Add a rule here and call it; never re-derive one in a consumer.
 *
 * These are pure functions over mdast nodes (no I/O). Parser modules add their
 * own concerns on top (talks: nothing extra; primers: internal-link rewriting;
 * awesome lists: the GitHub-metrics fold).
 */

import { toString as mdastToString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import type { Root, ListItem, Link, Heading, Paragraph, PhrasingContent, RootContent } from 'mdast';

import type { TalkItem } from './types.js';

/** Capture the 11-char video id from a `watch?v=…`, `youtu.be/…`, or `/embed/…` URL. */
const YOUTUBE_ID_RE = /(?:[?&]v=|youtu\.be\/|\/embed\/)([A-Za-z0-9_-]{11})/;
const YOUTUBE_PLAYLIST_RE = /youtube\.com\/playlist\?/i;

/** Extract the YouTube video id from a URL, or null if none is present. */
export function youtubeVideoId(url: string): string | null {
  return YOUTUBE_ID_RE.exec(url)?.[1] ?? null;
}

/** Classify a URL into a media-item kind, with the video id when applicable. */
export function classify(url: string): { kind: TalkItem['kind']; videoId: string | null } {
  const videoId = youtubeVideoId(url);
  if (videoId) return { kind: 'video', videoId };
  if (YOUTUBE_PLAYLIST_RE.test(url)) return { kind: 'playlist', videoId: null };
  return { kind: 'link', videoId: null };
}

/** First paragraph text in a section's body, or '' if none precedes the list. */
export function sectionIntro(nodes: RootContent[]): string {
  for (const node of nodes) {
    if (node.type === 'list') break;
    if (node.type === 'paragraph') return mdastToString(node as Paragraph).trim();
  }
  return '';
}

// ---------------------------------------------------------------------------
// The note separator: one rule for every link-list parser
// ---------------------------------------------------------------------------

/**
 * The one note separator rule. The three sources write the separator
 * differently (`: ` in the primers, ` — ` in Talks.md and AwesomeLists.md), so
 * all of them are accepted, and **exactly one is removed**.
 *
 * A separator must be *followed* by whitespace or the end of the text, and a
 * hyphen (or a typed `--`) must also be *preceded* by whitespace, any amount of
 * it on either side, as the colon and the dashes allow. Both halves
 * exist so that text merely containing a separator character keeps it:
 *
 *   - `… ) -80 °C storage` → `-80 °C storage` (a minus sign, not a separator)
 *   - `[PyTorch](url)-based tutorials` → `-based tutorials` (a hyphenated word)
 *   - `[Ratio](url):1 scale` → `:1 scale` (a colon joined to the text)
 *
 * The third case is why the trailing-whitespace half is required of the colon
 * and the dashes as well as the hyphen. Before tucca-cellag/caail-planning#643 only the hyphen carried it,
 * so a colon or dash with nothing after it ate the note's first character. None
 * of the three authoring conventions writes a separator without a space after
 * it, so requiring one costs nothing and the asymmetry bought nothing.
 */
export const NOTE_SEPARATOR_RE = /^(?:\s*(?::|[—–])|\s+--?)(?=\s|$)\s*/;

/**
 * Remove the leading note separator from an item's text, plus any whitespace
 * left in front of the note (there is none to remove once a separator matched,
 * since the rule consumes it, but a note with no separator may still open with
 * the space that followed the link).
 *
 * Callers hold the *text after the link title*, not the whole item.
 */
export function stripNoteSeparator(text: string): string {
  return text.replace(NOTE_SEPARATOR_RE, '').replace(/^\s+/, '');
}

/**
 * The same rule applied to inline nodes rather than a flat string, for a parser
 * that keeps the description's own mdast (AwesomeLists.md renders its links, so
 * it cannot flatten the description to text first). Mutates `nodes` in place.
 *
 * Only a leading `text` node can hold a separator: when the description opens
 * with a link or other inline node there is nothing to strip, which is also
 * what the flat-string form does with such an item.
 */
export function stripNoteSeparatorFromNodes(nodes: PhrasingContent[]): void {
  const first = nodes[0];
  if (first && first.type === 'text') {
    first.value = stripNoteSeparator(first.value);
  }
}

/** Build one typed item from a list item whose first link supplies title + url. */
export function itemFromListItem(item: ListItem): TalkItem | null {
  let firstLink: Link | null = null;
  visit(item, 'link', (link: Link) => {
    if (firstLink === null) firstLink = link;
  });
  if (firstLink === null) return null;
  const link: Link = firstLink;

  const title = mdastToString(link).trim();
  const full = mdastToString(item).trim();
  // `note` = the item text after the link title (venue/year/blurb), minus the
  // one leading separator. NOTE_SEPARATOR_RE owns that rule for every parser.
  const note = full.startsWith(title) ? stripNoteSeparator(full.slice(title.length)).trim() : '';

  return { title, url: link.url, note, ...classify(link.url) };
}

// ---------------------------------------------------------------------------
// The title/lede lift
// ---------------------------------------------------------------------------

/**
 * Lift the H1 title and the first lede paragraph that precedes the first `##`.
 *
 * Both consumers that need it (primers, awesome lists) once carried
 * byte-identical copies of this; it lives here instead (tucca-cellag/caail-planning#643).
 */
export function titleAndLead(root: Root): { title: string; lead: string } {
  let title = '';
  let lead = '';
  let seenH1 = false;
  for (const node of root.children) {
    if (node.type === 'heading') {
      const h = node as Heading;
      if (h.depth === 1 && !title) {
        title = mdastToString(h).trim();
        seenH1 = true;
        continue;
      }
      if (h.depth <= 2) break; // reached the first `##` section
      continue;
    }
    if (seenH1 && !lead && node.type === 'paragraph') {
      lead = mdastToString(node).trim();
    }
  }
  return { title, lead };
}

// ---------------------------------------------------------------------------
// The page-shape guard
// ---------------------------------------------------------------------------

/**
 * What the page built from this file actually shows, which is what decides
 * which shapes it would silently drop.
 *
 * `rendersLede` is the only axis the three renderers differ on. `PrimerHub`
 * shows the lede paragraph that follows the H1 and nothing else from before the
 * first `##`, so a second paragraph (or a blockquote, or a table) there would
 * vanish. `/talks/` and `/awesome-lists/` show **nothing** from before the
 * first `##` (each `.mdx` shell writes its own intro prose), so prose there is
 * deliberate, GitHub-only content and refusing it would be wrong. (Awesome
 * lists still *extracts* a title and lede into `awesome-lists.json`; nothing
 * renders them, which is why it passes `rendersLede: false`.)
 */
export interface RenderedShape {
  /** Whether the renderer shows the lede paragraph that follows the H1. */
  rendersLede: boolean;
}

/**
 * Refuse the three page shapes below, naming the file and the offending node so
 * `parse` and `build` fail with a fixable message rather than publishing a page
 * that is quietly missing something.
 *
 * **Three shapes, not every shape a renderer drops.** The known gap is inside a
 * section: `sectionIntro` returns the first paragraph *before* the section's
 * list, so a second intro paragraph, or any prose, blockquote or table after
 * the list and before the next `##`, is still dropped with no error. No
 * canonical file writes one today, measured over all four. Refusing that as
 * well would widen what the build rejects beyond what
 * tucca-cellag/caail-planning#643 asked for, so it is a curator decision rather
 * than one to take here. Do not read this guard as covering it.
 *
 * The three, all of them consequences of `sectionsAfter(root, 2)`:
 *
 *   1. **A heading below `##`.** A deeper heading is accumulated into the
 *      section above it, so its items are merged into the wrong section while
 *      the heading itself, and any intro paragraph after the parent's list,
 *      disappear from the page.
 *   2. **A second `#`.** A depth-1 heading closes the open section and opens
 *      none, so every list between it and the next `##` is dropped outright.
 *   3. **A list before the first `##`.** No section is open yet, so its items
 *      are dropped. This is the only pre-`##` shape every renderer drops;
 *      `rendersLede` decides whether prose there is dropped too.
 *
 * Each rule has a test that sees it fail on a fixture, in `media.test.ts`.
 */
export function assertRenderableShape(root: Root, file: string, shape: RenderedShape): void {
  // 1 + 2: headings, wherever they appear.
  let h1s = 0;
  visit(root, 'heading', (h: Heading) => {
    if (h.depth === 1) h1s += 1;
    if (h.depth > 2) {
      throw new Error(
        `${file}: "${mdastToString(h).trim()}" is a level-${h.depth} heading. This page renders only ` +
          '## sections, so it would vanish from the site; make it a ## section.',
      );
    }
  });
  if (h1s > 1) {
    throw new Error(
      `${file}: the file has ${h1s} level-1 headings. A second # closes the open section and opens ` +
        'none, so the items under it are dropped; keep one # title and make the rest ## sections.',
    );
  }

  // 3: what sits before the first `##`.
  let seenH1 = false;
  let seenLede = false;
  for (const node of root.children) {
    if (node.type === 'heading') {
      const h = node as Heading;
      if (h.depth === 2) break;
      if (h.depth === 1) seenH1 = true; // counted above; noted here for the lede
      continue;
    }
    if (node.type === 'list') {
      throw new Error(
        `${file}: a list appears before the first ## section, so its items are dropped. Put every ` +
          'item under a ## section.',
      );
    }
    if (!shape.rendersLede) continue; // prose here is GitHub-only by design
    // Nodes that carry no content of their own, so the page loses nothing by
    // dropping them: a link-reference definition, a horizontal rule (which does
    // rule a line on GitHub, but says nothing), and a Markdown comment. An html
    // node holding anything else still fails below, a real element and a
    // comment with visible text beside it alike.
    if (node.type === 'definition' || node.type === 'thematicBreak') continue;
    if (node.type === 'html' && holdsOnlyComments(node.value)) continue;
    // The lede is the first paragraph AFTER the H1, which is the one
    // `titleAndLead` lifts; a paragraph before the H1 is dropped like anything
    // else here, so it must not be mistaken for the lede and waved through.
    if (node.type === 'paragraph' && seenH1 && !seenLede) {
      seenLede = true;
      continue;
    }
    throw new Error(
      `${file}: a ${node.type} appears before the first ## section. This page renders the H1 and the ` +
        'one lede paragraph after it, so anything else there vanishes from the site; move it under a ' +
        '## section.',
    );
  }
}

/**
 * One Markdown comment, its body bounded by a lookahead so it cannot run past
 * its own `-->` into the next comment's opener.
 *
 * **Do not rewrite this as a repeated group.** `/^(?:<!--[\s\S]*?-->\s*)+$/`
 * reads as the same test and is two defects: iteration *k* may close at any
 * later `-->`, so it matched an html node holding visible text *between* two
 * comments (which GitHub renders and the page drops, the exact loss this guard
 * exists to catch), and the ambiguity backtracks exponentially on input that
 * does not match, measured on Node 22 at 0.2 ms for 14 `<!---->` pairs and
 * 744 ms for 24. `pnpm parse` runs on fork pull requests, so that one is
 * reachable from a contributor's branch and stalls CI rather than failing it.
 * Both were found by review round 2 of tucca-cellag/caail-planning#643.
 */
const COMMENT = /<!--(?:(?!-->)[\s\S])*-->/g;

/**
 * Whether an `html` node is nothing but Markdown comments and whitespace, which
 * render nowhere and so cost the page nothing when it drops them.
 *
 * Strips every complete comment and asks whether anything is left, rather than
 * matching the whole value against a pattern: the stripping is one pass, and
 * what remains is exactly the text a reader would see. An unterminated comment
 * leaves itself behind and is refused, which is the safe way round.
 */
function holdsOnlyComments(value: string): boolean {
  return value.replace(COMMENT, '').trim() === '';
}
