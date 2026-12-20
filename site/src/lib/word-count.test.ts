/**
 * How a question's words are counted, and where the limit falls.
 *
 * Until tucca-cellag/caail-planning#157 this corpus lived in
 * workers/ask/src/words.test.ts and ran the Worker's copy of the count against
 * the widget's, which it reached by reading CaailChatWidget.tsx, matching the
 * arrow function with a regex, stripping its one type annotation and evaluating
 * the result. There is one implementation now, so the corpus is here as what the
 * count does. The inputs are the ones worth keeping: whitespace of every kind,
 * scripts that do not space words the way English does, and both sides of the
 * limit.
 *
 * Non-ASCII spaces are the cases to read twice, and they are written as escapes
 * rather than as the characters themselves, which are invisible in a diff. `\s`
 * in JavaScript matches U+00A0 NO-BREAK SPACE, U+2003 EM SPACE and U+3000
 * IDEOGRAPHIC SPACE, so each of those separates words; U+200B ZERO WIDTH SPACE
 * is not whitespace, so it does not, and the two characters on either side of it
 * count as one word.
 */
import { describe, it, expect } from 'vitest';
import { WORD_LIMIT, wordCount } from './word-count';

const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

describe('wordCount', () => {
  it.each<[string, number]>([
    ['', 0],
    [' ', 0],
    ['\t\n ', 0],
    ['one', 1],
    ['  two words  ', 2],
    ['tabs\tand\nnewlines\r\nmixed', 4],
    ['a\u00a0no-break space', 3],
    ['an\u2003em space', 3],
    ['zero\u200bwidth space', 2],
    ['ideographic\u3000space', 2],
    ['punctuation, counts! as? part-of words.', 5],
    ['10.1038/s41586-021-03819-2 GSE169291', 2],
    ['émigré naïve café', 3],
    ['多 語 言', 3],
  ])('counts %j as %i', (text, expected) => {
    expect(wordCount(text)).toBe(expected);
  });

  it('counts a run of n words as n, on both sides of the limit', () => {
    expect(wordCount(words(WORD_LIMIT - 1))).toBe(WORD_LIMIT - 1);
    expect(wordCount(words(WORD_LIMIT))).toBe(WORD_LIMIT);
    expect(wordCount(words(WORD_LIMIT + 1))).toBe(WORD_LIMIT + 1);
  });

  it('ignores a trailing newline rather than counting an empty word', () => {
    expect(wordCount(`${words(WORD_LIMIT)}\n`)).toBe(WORD_LIMIT);
  });

  // Both directions at the boundary, which is what the widget disables its send
  // button on and what the Worker refuses a question for.
  it('admits the limit and refuses one past it', () => {
    expect(wordCount(words(WORD_LIMIT))).toBeLessThanOrEqual(WORD_LIMIT);
    expect(wordCount(words(WORD_LIMIT + 1))).toBeGreaterThan(WORD_LIMIT);
  });
});
