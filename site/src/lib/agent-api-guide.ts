/**
 * agent-api-guide.ts — what the `/agent-api/` page shows, derived from the committed
 * agent manifest (`site/public/api/index.json`) rather than typed beside it.
 *
 * The page describes the agent API for people. The values it shows (the corpus date,
 * status, versions, counts and addresses, the license and scope sentences, the endpoint
 * list and each endpoint's note) are read from the manifest at build time, so a corpus
 * change, a new endpoint or a reworded endpoint note reaches the page with no edit to
 * it. The prose around those values is written by hand, so it is checked only where a
 * test ties it to the file it restates.
 *
 * Pure: the caller passes the manifest in. `agent-api-guide.test.ts` runs these against
 * the committed manifest, so a change in its wording that these rules cannot read fails
 * there by name instead of rendering a broken summary.
 *
 * One sentence is typed here rather than derived: `RATE_LIMIT_SENTENCE`, which the page
 * shares word for word with the install guide.
 */

import { repoRawBase } from '../content/site-config';

/**
 * CAAIL's rate-limit term, as the one sentence the page renders and the install guide
 * (`skills/caail-install/SKILL.md`, republished as `public/setup.md`) carries word for
 * word. GitHub serves both copies of the files (GitHub Pages the site's, GitHub the raw
 * one) and sets its own limits, so neither file says "no rate limit" anywhere outside
 * this sentence; `agent-api-guide.test.ts` checks both, and what the sentence says.
 */
export const RATE_LIMIT_SENTENCE = "CAAIL sets no rate limit of its own, and GitHub's own limits apply.";

/** One entry of the manifest's `endpoints` list. */
export interface ManifestEndpoint {
  path: string;
  use: string;
}

/** An endpoint as the page lists it. */
export interface GuideEndpoint {
  path: string;
  /** What this endpoint is the entry point for ("papers"), when its note opens with START HERE. */
  startHere: string | null;
  /** The note's first sentence, after any START HERE lead: what the file holds. */
  summary: string;
  /** The whole note, as an agent reads it. */
  use: string;
}

/** A run of text, either prose or a code span written between backticks. */
export interface Segment {
  code: boolean;
  text: string;
}

/** The lead some notes open with to name the file an agent should enumerate first. */
const START_HERE = /^START HERE for ([^.]+)\.\s+/;

/**
 * The first sentence of `text`: up to the first `.`, `!` or `?` that is followed by
 * whitespace or the end, outside parentheses and code spans. Skipping those is what
 * keeps `(e.g. "Cow")` and `` `a.b` `` from ending a sentence early. Text with no such
 * boundary is returned whole.
 */
export function firstSentence(text: string): string {
  const s = text.trim();
  let depth = 0;
  let inCode = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '`') inCode = !inCode;
    else if (inCode) continue;
    else if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (c === '.' || c === '!' || c === '?') && (i + 1 === s.length || /\s/.test(s[i + 1]))) {
      return s.slice(0, i + 1);
    }
  }
  return s;
}

/** Each manifest endpoint, in the manifest's order, with what the page shows for it. */
export function guideEndpoints(endpoints: readonly ManifestEndpoint[]): GuideEndpoint[] {
  return endpoints.map(({ path, use }) => {
    const lead = START_HERE.exec(use);
    return {
      path,
      startHere: lead ? lead[1].trim() : null,
      summary: firstSentence(lead ? use.slice(lead[0].length) : use),
      use,
    };
  });
}

/**
 * `text` split into prose and the code spans its backticks mark, so a field name renders
 * as code. Text with an unmatched backtick is returned as one prose run rather than
 * guessed at.
 */
export function codeSegments(text: string): Segment[] {
  const parts = text.split('`');
  if (parts.length % 2 === 0) return [{ code: false, text }];
  return parts.map((t, i) => ({ code: i % 2 === 1, text: t })).filter((p) => p.text !== '');
}

/** `items` joined as prose: "a", "a and b", "a, b and c". */
export function proseList(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * The raw GitHub address of the API directory, from the manifest's `canonical`
 * repository URL. The same files are committed under `site/public/api/` on `main`, and
 * some agents can reach GitHub where they cannot reach the site.
 */
export function rawApiBase(canonical: string): string {
  const m = /^https:\/\/github\.com\/([^/]+\/[^/]+?)\/?$/.exec(canonical);
  if (!m) throw new Error(`agent manifest canonical is not a GitHub repository URL: ${canonical}`);
  return `${repoRawBase(m[1])}/site/public/api/`;
}
