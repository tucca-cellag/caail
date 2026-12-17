/**
 * media.test.ts: covers the link-list rules Talks.md, the primers and
 * AwesomeLists.md share.
 *
 * Both live here, beside the functions that own them, rather than in any one
 * consumer's suite, because each is a contract between three sources that
 * write the same shape differently (`: ` in the primers, ` — ` in Talks.md and
 * AwesomeLists.md) and three renderers that drop different things. Three
 * drifted copies of these rules is what tucca-cellag/caail-planning#643 collapsed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { List, Paragraph, PhrasingContent } from 'mdast';
import { toString as mdastToString } from 'mdast-util-to-string';

import { parseMarkdown } from './markdown.js';
import {
  assertRenderableShape,
  itemFromListItem,
  stripNoteSeparator,
  stripNoteSeparatorFromNodes,
} from './media.js';

/** Repo root: parser → scripts → site → repo (three levels up). */
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

// ---------------------------------------------------------------------------
// A. The note separator: the flat-string form (Talks.md, the primers)
// ---------------------------------------------------------------------------

describe('itemFromListItem note separator', () => {
  /** The first item of the first list in a Markdown snippet. */
  const firstItem = (md: string) => {
    const list = parseMarkdown(md).children.find((n): n is List => n.type === 'list');
    if (!list) throw new Error('fixture has no list');
    return itemFromListItem(list.children[0]);
  };

  it('drops the ": " separator the primers use, leaving no leading colon', () => {
    expect(firstItem('* [A Title](https://example.org/a): the note text\n')).toMatchObject({
      title: 'A Title',
      url: 'https://example.org/a',
      note: 'the note text',
    });
  });

  it('drops the dash separators Talks.md items are written with', () => {
    expect(firstItem('* [A Title](https://example.org/a) — the note text\n')?.note).toBe('the note text');
    expect(firstItem('* [A Title](https://example.org/a) – the note text\n')?.note).toBe('the note text');
    expect(firstItem('* [A Title](https://example.org/a) -- the note text\n')?.note).toBe('the note text');
  });

  it('keeps a colon that follows a parenthetical rather than the title', () => {
    expect(firstItem('* [A Title](https://example.org/a) (Venue, 2026): the note text\n')?.note).toBe(
      '(Venue, 2026): the note text',
    );
  });

  it('keeps a colon inside the link title', () => {
    expect(firstItem('* [Course: Part One](https://example.org/a): the note text\n')).toMatchObject({
      title: 'Course: Part One',
      note: 'the note text',
    });
  });

  it('gives an empty note to an item with no text after the link', () => {
    expect(firstItem('* [A Title](https://example.org/a)\n')?.note).toBe('');
  });

  it('strips one separator only, so a note starting with a minus sign keeps it', () => {
    expect(firstItem('* [A Title](https://example.org/a): -80 °C storage\n')?.note).toBe('-80 °C storage');
    expect(firstItem('* [A Title](https://example.org/a) — -80 °C storage\n')?.note).toBe('-80 °C storage');
  });

  it('takes a hyphen as a separator only with a space on each side', () => {
    expect(firstItem('* [A Title](https://example.org/a) - the note text\n')?.note).toBe('the note text');
    expect(firstItem('* [A Title](https://example.org/a) -80 °C storage\n')?.note).toBe('-80 °C storage');
    expect(firstItem('* [PyTorch](https://pytorch.org)-based tutorials\n')?.note).toBe('-based tutorials');
  });

  // The hyphen branch once required EXACTLY one space before the hyphen while
  // the colon and dash branches took a run of whitespace, so two spaces turned
  // the separator back into note text. Review round 1 of
  // tucca-cellag/caail-planning#643; both halves now take a run.
  it('takes a hyphen separator after more than one space, as the dashes do', () => {
    expect(firstItem('* [A Title](https://example.org/a)  - the note text\n')?.note).toBe('the note text');
    expect(firstItem('* [A Title](https://example.org/a)  -- the note text\n')?.note).toBe('the note text');
    expect(firstItem('* [A Title](https://example.org/a)  — the note text\n')?.note).toBe('the note text');
    // Still not a separator: a run of space then a minus sign with no space after.
    expect(firstItem('* [A Title](https://example.org/a)  -80 °C storage\n')?.note).toBe('-80 °C storage');
  });

  // tucca-cellag/caail-planning#643: a colon or dash joined to the note is not a separator either. Before
  // the rules were unified only the hyphen required a space after it, so this
  // item lost its first character.
  it('takes a colon or dash as a separator only with a space after it', () => {
    expect(firstItem('* [Ratio](https://example.org/a):1 scale\n')?.note).toBe(':1 scale');
    expect(firstItem('* [Range](https://example.org/a)—20 to 40 °C\n')?.note).toBe('—20 to 40 °C');
  });

  it('accepts a separator at the very end of the item, leaving an empty note', () => {
    expect(firstItem('* [A Title](https://example.org/a):\n')?.note).toBe('');
    expect(firstItem('* [A Title](https://example.org/a) —\n')?.note).toBe('');
  });
});

// ---------------------------------------------------------------------------
// B. The note separator: the inline-node form (AwesomeLists.md)
// ---------------------------------------------------------------------------

describe('stripNoteSeparatorFromNodes', () => {
  /**
   * The inline nodes after the first link of a bullet, stripped and flattened,
   * which is how awesome-lists.ts reads a description. It keeps the mdast
   * rather than flattening first because it renders the description's own
   * links, so it needs the node form of the same rule.
   */
  const description = (md: string): string => {
    const list = parseMarkdown(md).children.find((n): n is List => n.type === 'list');
    if (!list) throw new Error('fixture has no list');
    const para = list.children[0].children.find((n): n is Paragraph => n.type === 'paragraph');
    if (!para) throw new Error('fixture bullet has no paragraph');
    const linkIdx = para.children.findIndex((c) => c.type === 'link');
    const rest = para.children.slice(linkIdx + 1) as PhrasingContent[];
    stripNoteSeparatorFromNodes(rest);
    return mdastToString({ type: 'paragraph', children: rest } as Paragraph).trim();
  };

  it('drops the " — " separator AwesomeLists.md items are written with', () => {
    expect(description('* [owner/repo](https://github.com/owner/repo) — a description\n')).toBe('a description');
  });

  // The three cases the old greedy `/^[\s—–-]+/` got wrong. Each is a latent
  // defect fixed by sharing one rule, so each is asserted in both directions:
  // the right answer now, and the specific wrong answer it used to give.
  it('drops a ": " separator, which the old dash-only rule left in place', () => {
    expect(description('* [owner/repo](https://github.com/owner/repo): a description\n')).toBe('a description');
  });

  it('keeps a minus sign, which the old rule ate along with the space', () => {
    expect(description('* [owner/repo](https://github.com/owner/repo) -80 °C protocols\n')).toBe('-80 °C protocols');
  });

  it('keeps a hyphenated word joined to the link', () => {
    expect(description('* [PyTorch](https://pytorch.org)-based tutorials\n')).toBe('-based tutorials');
  });

  // mdastToString flattens a link to its text, so the assertion is on the
  // words: the point is that nothing was stripped from the front.
  it('leaves a description that opens with a link untouched', () => {
    expect(description('* [owner/repo](https://github.com/owner/repo)[see](https://example.org/s) more\n')).toBe(
      'see more',
    );
  });

  // The two forms exist only because one consumer cannot flatten to text; they
  // must never disagree about what a separator is. A differential check fails
  // if one is changed without the other, rather than leaving it to review.
  it('agrees with the flat-string form on every case either form is given', () => {
    const cases = [
      ' — a description',
      ': a description',
      ' -80 °C protocols',
      '-based tutorials',
      ' (Venue, 2026): a description',
      ':1 scale',
      ' -- a description',
      ' - a description',
      '  - a description',
      '  -- a description',
      '  -80 °C protocols',
      ':',
      '',
    ];
    for (const text of cases) {
      const nodes: PhrasingContent[] = [{ type: 'text', value: text }];
      stripNoteSeparatorFromNodes(nodes);
      expect((nodes[0] as { value: string }).value, `case ${JSON.stringify(text)}`).toBe(stripNoteSeparator(text));
    }
  });
});

// ---------------------------------------------------------------------------
// C. The page-shape guard
// ---------------------------------------------------------------------------

describe('assertRenderableShape', () => {
  const page = (body: string) => parseMarkdown(`# Title\n\nLede.\n\n## Section\n\n${body}`);
  /** `rendersLede: true` is PrimerHub; `false` is /talks/ and /awesome-lists/. */
  const bothRenderers = [true, false];

  it('refuses a heading below ##, naming the file and the heading', () => {
    for (const rendersLede of bothRenderers) {
      expect(() =>
        assertRenderableShape(page('### Subsection\n\n* [A](https://example.org/a)\n'), 'X.md', { rendersLede }),
      ).toThrow(/X\.md: "Subsection" is a level-3 heading/);
    }
  });

  it('refuses a second level-1 heading, which drops the items under it', () => {
    const twoH1s = parseMarkdown(
      '# Title\n\nLede.\n\n## Section\n\n* [A](https://example.org/a)\n\n# Second\n\n* [B](https://example.org/b)\n',
    );
    for (const rendersLede of bothRenderers) {
      expect(() => assertRenderableShape(twoH1s, 'X.md', { rendersLede })).toThrow(
        /X\.md: the file has 2 level-1 headings/,
      );
    }
  });

  it('refuses a list before the first ## section, whatever the renderer shows', () => {
    const early = parseMarkdown(
      '# Title\n\nLede.\n\n* [A](https://example.org/a)\n\n## Section\n\n* [B](https://example.org/b)\n',
    );
    for (const rendersLede of bothRenderers) {
      expect(() => assertRenderableShape(early, 'X.md', { rendersLede })).toThrow(
        /X\.md: a list appears before the first ## section/,
      );
    }
  });

  // The one axis the three renderers differ on, and the reason the guard takes
  // a parameter instead of being copied: Talks.md and AwesomeLists.md both
  // carry a "Note for AI agents" blockquote before their first `##`, which
  // their page shells deliberately do not render, so refusing it would be wrong.
  it('refuses prose after the lede only where the renderer shows the lede', () => {
    const extra = parseMarkdown(
      '# Title\n\nLede.\n\n> A note the page does not show.\n\n## Section\n\n* [A](https://example.org/a)\n',
    );
    expect(() => assertRenderableShape(extra, 'X.md', { rendersLede: true })).toThrow(
      /X\.md: a blockquote appears before the first ## section\./,
    );
    expect(() => assertRenderableShape(extra, 'X.md', { rendersLede: false })).not.toThrow();
  });

  it('refuses a second lede paragraph where the renderer shows only the first', () => {
    const two = parseMarkdown(
      '# Title\n\nLede.\n\nA second paragraph.\n\n## Section\n\n* [A](https://example.org/a)\n',
    );
    expect(() => assertRenderableShape(two, 'X.md', { rendersLede: true })).toThrow(
      /X\.md: a paragraph appears before the first ## section\./,
    );
    expect(() => assertRenderableShape(two, 'X.md', { rendersLede: false })).not.toThrow();
  });

  // Review round 1 of tucca-cellag/caail-planning#643: the guard refused any
  // non-heading, non-list node before the first `##`, including ones that render
  // nothing anywhere, so a Markdown comment failed the build claiming content
  // "would vanish" when none does, with a remedy that does not apply.
  it('accepts a node before the first ## that renders nothing anywhere', () => {
    const withNode = (body: string) =>
      parseMarkdown(`# Title\n\nLede.\n\n${body}\n\n## Section\n\n* [A](https://example.org/a)\n`);
    for (const body of ['<!-- markdownlint-disable MD013 -->', '[ref]: https://example.org/r', '---']) {
      expect(() =>
        assertRenderableShape(withNode(body), 'X.md', { rendersLede: true }),
      ).not.toThrow();
    }
    // A real HTML element is not one of those: it would render on GitHub and
    // vanish from the page, so it is still refused.
    expect(() =>
      assertRenderableShape(withNode('<img src="x.png" alt="a figure">'), 'X.md', { rendersLede: true }),
    ).toThrow(/X\.md: a html appears before the first ## section/);
  });

  // Review round 2 of tucca-cellag/caail-planning#643. CommonMark ends an HTML
  // comment block at the end of the line carrying the first `-->`, so all of
  // this is ONE html node, and the repeated-group test that preceded
  // holdsOnlyComments let iteration k close at the second `-->` and waved the
  // visible text through. GitHub renders that text and the page drops it.
  it('refuses an html node that mixes comments with visible text', () => {
    const mixed = parseMarkdown(
      '# Title\n\nLede.\n\n<!-- a --> visible text <!-- b -->\n\n## Section\n\n* [A](https://example.org/a)\n',
    );
    expect(() => assertRenderableShape(mixed, 'X.md', { rendersLede: true })).toThrow(
      /X\.md: a html appears before the first ## section/,
    );
  });

  // Same round. The repeated-group form backtracked exponentially on input it
  // could not match: 0.2 ms at 14 `<!---->` pairs and 744 ms at 24, doubling
  // with each pair, and `pnpm parse` runs on fork pull requests. 40 pairs is
  // past anything that form could finish, so this test asserts the ANSWER
  // rather than a duration: a timing bound would be the load-shaped test the
  // reliability register warns about, while an exponential form cannot reach
  // the assertion at all and fails on vitest's own timeout.
  it('answers promptly on a long run of comment-like fragments', () => {
    const fragments = '<!---->'.repeat(40) + 'x';
    const page = parseMarkdown(
      `# Title\n\nLede.\n\n${fragments}\n\n## Section\n\n* [A](https://example.org/a)\n`,
    );
    // `x` is visible, so the right answer is to refuse it.
    expect(() => assertRenderableShape(page, 'X.md', { rendersLede: true })).toThrow(
      /X\.md: a html appears before the first ## section/,
    );
  });

  // Review round 3 of tucca-cellag/caail-planning#643. The case above covers
  // only TERMINATED fragments, and the stripping form that passed it was
  // quadratic on the opposite shape: with no `-->` in the value, every `<!--`
  // restarted a scan to the end. That shape is also the reachable one, because
  // remark's HTML block type 2 has no end condition without a `-->`, so one
  // unterminated comment swallows the rest of the file into this single node.
  it('answers promptly on unterminated comment openers, which take the whole file', () => {
    const page = parseMarkdown(
      `# Title\n\nLede.\n\n${'<!--'.repeat(4096)}\n\n## Section\n\n* [A](https://example.org/a)\n`,
    );
    // The `##` section and the list are inside that html node now, so the file
    // is malformed and refusing it is the right answer as well as a fast one.
    expect(() => assertRenderableShape(page, 'X.md', { rendersLede: true })).toThrow(
      /X\.md: a html appears before the first ## section/,
    );
  });

  // Same round: `titleAndLead` lifts the first paragraph AFTER the H1, so a
  // paragraph before it was counted as the lede. The refusal was right and the
  // message blamed the wrong node, naming the real lede as the surplus one.
  it('does not mistake a paragraph before the H1 for the lede', () => {
    const preamble = parseMarkdown('Preamble.\n\n# Title\n\nLede.\n\n## Section\n\n* [A](https://example.org/a)\n');
    expect(() => assertRenderableShape(preamble, 'X.md', { rendersLede: true })).toThrow(
      /X\.md: a paragraph appears before the first ## section\./,
    );
    // The lede itself is still accepted when it is the first paragraph after the H1.
    const ok = parseMarkdown('# Title\n\nLede.\n\n## Section\n\n* [A](https://example.org/a)\n');
    expect(() => assertRenderableShape(ok, 'X.md', { rendersLede: true })).not.toThrow();
  });

  it('accepts a well-formed page under either renderer', () => {
    for (const rendersLede of bothRenderers) {
      expect(() =>
        assertRenderableShape(page('* [A](https://example.org/a)\n'), 'X.md', { rendersLede }),
      ).not.toThrow();
    }
  });

  it('accepts the shape Talks.md and AwesomeLists.md are written in', () => {
    for (const file of ['Talks.md', 'AwesomeLists.md']) {
      expect(() =>
        assertRenderableShape(parseMarkdown(readFileSync(join(REPO_ROOT, file), 'utf-8')), file, {
          rendersLede: false,
        }),
      ).not.toThrow();
    }
  });
});
