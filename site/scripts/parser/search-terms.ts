/**
 * search-terms.ts: load the curated search vocabulary for every matrix area and
 * method, and prove it covers exactly the axes Taxonomy.md defines.
 *
 * `search-terms.json` (committed beside this module) holds, per research area and per
 * method, the short phrases a literature search or a relevance scorer should look
 * for: CAAIL's research phrasing plus the plain-language synonyms general science writing
 * uses instead. It ships in the agent API as `taxonomy.json` → `searchTerms`, so a tool
 * that searches for work CAAIL might index reads its vocabulary from CAAIL at run time,
 * and editing this file retunes that tool.
 *
 * ## Why the terms are curated rather than mined from the definitions
 *
 * Phrases mined from Taxonomy.md's definition prose are dominated by the prose's own
 * connective tissue ("better described", "neither half") and miss how the work is written
 * about elsewhere: "artificial intelligence", "large language model" and "protein design"
 * occur in no definition. The definitions state scope; they are not a search vocabulary.
 *
 * ## The matching contract
 *
 * Terms are written in base form, and the `contract` string in the file says how a
 * consumer must match them (case, dash variants, plural stems). It is data rather than
 * code here because the consumers live outside this repository; stating it beside the
 * terms is what lets two of them apply the same rule.
 *
 * ## Why the coverage check exists
 *
 * The file is keyed by axis label, and labels change: a row renamed in Taxonomy.md would
 * otherwise leave its terms under a key nothing reads, while the renamed row ships with
 * none, and every check stays green. So `buildSearchTerms` asserts the key sets equal the
 * live axes exactly, in both directions, and fails the build naming the difference.
 *
 * ## The core field list and how the lists compose
 *
 * `fieldCore` holds the terms that name cellular agriculture itself. How it composes with the
 * axes decides what a consumer collects, so the rule is written once, in the `contract`, rather
 * than left in each consumer's code or restated here. Core terms key off no Taxonomy.md heading, so the
 * list has no coverage check: it gets the form and repeat checks every list gets, and the
 * schema refuses it empty.
 *
 * ## The sub-area and whitespace blocks
 *
 * `subAreas` and `whitespace` are not curated here: they are the placement spec's own words for
 * its sub-areas and whitespace records, read from the catalog's pinned copy of the spec
 * (placement-spec.ts), which checks their coverage in both directions. They join the served block
 * beside this file's lists, so the vocabulary consumers pin covers them too.
 *
 * ## Why the vocabulary carries a hash
 *
 * Consumers pin the vocabulary they query with and record, per collection run, which one
 * produced it, because a term added to a query list later leaves a gap in everything collected
 * before it, and nothing shows where. `sha256` gives them one identifier to record. It is
 * computed over the whole served block (this file and the spec's two blocks) rather than a list
 * of member names, so a member added later is covered without anyone remembering to add it, and
 * over a canonical form with keys and lists sorted, so reordering terms or schema fields never
 * reads as a new vocabulary. `corpusDate` cannot serve, since this file is not part of the corpus
 * it dates.
 *
 * No disk writes; generate-data.ts passes the result to the agent API.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { ZodError } from 'zod';

import { PLACEMENT_SPEC_DIR, loadPlacementSpecVocabulary } from './placement-spec.js';
import {
  SEARCH_TERM_FORM,
  SearchTermsFileSchema,
  SearchTermsSchema,
  type SearchTerms,
  type TaxonomyData,
} from './types.js';

/** Absolute path to the committed search vocabulary, stable regardless of cwd. */
export const SEARCH_TERMS_PATH: string = fileURLToPath(
  new URL('./search-terms.json', import.meta.url),
);

/** Axes the file must cover, and where each one's live labels come from. */
const COVERED_AXES = [
  ['areas', 'area'],
  ['methods', 'method'],
] as const;

/**
 * The contract's regular plural rules, one row each. `name` is the wording the contract uses;
 * a test holds the contract's rule list equal to this table in both directions, so the rules
 * the duplicate check applies and the rules consumers are told to apply cannot drift apart.
 */
export const PLURAL_RULES: ReadonlyArray<{ name: string; plural: (w: string) => string | null }> = [
  { name: '+s', plural: (w) => `${w}s` },
  { name: '+es', plural: (w) => `${w}es` },
  { name: 'y to ies', plural: (w) => (w.endsWith('y') ? `${w.slice(0, -1)}ies` : null) },
  { name: 'is to es', plural: (w) => (w.endsWith('is') ? `${w.slice(0, -2)}es` : null) },
  { name: 'ix to ices', plural: (w) => (w.endsWith('ix') ? `${w.slice(0, -2)}ices` : null) },
];

/** A term as shown in an error: quoted, with anything outside printable ASCII as \uXXXX. */
function show(term: string): string {
  return JSON.stringify(term).replace(
    /[^\x20-\x7e]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** A zod issue path in the loader's own format: areas["label"][3], methodGeneric[0]. */
function showPath(path: ReadonlyArray<PropertyKey>): string {
  if (path.length === 0) return '(root)';
  const [head, ...rest] = path;
  return String(head) + rest.map((p) => (typeof p === 'number' ? `[${p}]` : `[${JSON.stringify(String(p))}]`)).join('');
}

/**
 * JSON with every object's keys sorted and every array's elements sorted, so two values that
 * differ only in order serialize alike. Order carries no meaning in the vocabulary (terms
 * produce labels, not counts, and there is no longest-match rule), so the hash must not see it.
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).sort().join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const fields = Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
    return `{${fields.join(',')}}`;
  }
  return JSON.stringify(value);
}

/** A word's regular plurals under PLURAL_RULES. */
function pluralsOf(word: string): string[] {
  return PLURAL_RULES.map((r) => r.plural(word)).filter((f): f is string => f !== null);
}

/**
 * Whether a consumer following the contract would treat two stored terms as one: hyphen and
 * space are the same, and each word may stand for its regular plural.
 */
function sameToConsumer(a: string, b: string): boolean {
  const wa = a.split(/[ -]/);
  const wb = b.split(/[ -]/);
  return (
    wa.length === wb.length &&
    wa.every((w, i) => w === wb[i] || pluralsOf(w).includes(wb[i]) || pluralsOf(wb[i]).includes(w))
  );
}

/**
 * Load `search-terms.json` and check it against the live taxonomy.
 *
 * @param taxonomy  The model from buildTaxonomyModel; its `axes.area` and `axes.method`
 *                  keys are the labels the file must cover.
 * @param path      Path to the terms file (defaults to the committed one).
 * @param specDir   The pinned copy of the placement spec (defaults to the committed one).
 * @throws          If the file fails its schema, if its area or method keys differ from
 *                  the live axes in either direction, or if a term appears twice in one list
 *                  as a consumer reads it. Every failure names the file. The spec's copy
 *                  throws on its own failures (see loadPlacementSpecVocabulary).
 */
export function buildSearchTerms(
  taxonomy: TaxonomyData,
  path: string = SEARCH_TERMS_PATH,
  specDir: string = PLACEMENT_SPEC_DIR,
): SearchTerms {
  let terms: ReturnType<typeof SearchTermsFileSchema.parse>;
  try {
    terms = SearchTermsFileSchema.parse(JSON.parse(readFileSync(path, 'utf-8')));
  } catch (err) {
    // Name the file on every failure, not only the checks below. A ZodError's own message is
    // its issues JSON-encoded, which escapes the quotes each term is shown in, so list them.
    const detail =
      err instanceof ZodError
        ? err.issues.map((i) => `${showPath(i.path)}: ${i.message} (${i.code})`).join('\n  - ')
        : String(err);
    throw new Error(`search-terms: ${path} failed to load:\n  - ${detail}`, { cause: err });
  }
  // Both spec blocks at once, so neither is ever served without the other.
  const { subAreas, whitespace } = loadPlacementSpecVocabulary(specDir);
  const coverage: string[] = [];
  const form: string[] = [];
  const specForm: string[] = [];

  for (const [field, axis] of COVERED_AXES) {
    const live = new Set(Object.keys(taxonomy.axes[axis]));
    const have = new Set(Object.keys(terms[field]));
    const missing = [...live].filter((l) => !have.has(l));
    const unknown = [...have].filter((l) => !live.has(l));
    if (missing.length > 0) {
      coverage.push(`${field}: no entry for ${missing.map((l) => `"${l}"`).join(', ')}`);
    }
    if (unknown.length > 0) {
      coverage.push(
        `${field}: ${unknown.map((l) => `"${l}"`).join(', ')} names no ${axis} in Taxonomy.md`,
      );
    }
  }

  // A label here that names no method would silently let the row it was meant for qualify passages.
  const stray = terms.labelOnly.filter((l, i) => !Object.hasOwn(terms.methods, l) || terms.labelOnly.indexOf(l) !== i);

  const lists: Array<[where: string, list: string[]]> = [
    ['fieldCore', terms.fieldCore],
    ['methodGeneric', terms.methodGeneric],
    ...Object.entries(terms.areas).map(([l, v]) => [`areas["${l}"]`, v] as [string, string[]]),
    ...Object.entries(terms.methods).map(([l, v]) => [`methods["${l}"]`, v] as [string, string[]]),
  ];
  // The spec's lists are served under the same contract, so they get the same checks, reported
  // apart: their words are changed in the spec, never in this file.
  const specLists: Array<[where: string, list: string[]]> = [
    ...Object.entries(subAreas).map(([k, r]) => [`subAreas["${k}"]`, r.terms] as [string, string[]]),
    ...Object.entries(whitespace).map(([k, r]) => [`whitespace["${k}"]`, r.terms] as [string, string[]]),
  ];
  for (const [where, list, report] of [...lists.map((l) => [...l, form] as const), ...specLists.map((l) => [...l, specForm] as const)]) {
    const bad = list.filter((t) => !SEARCH_TERM_FORM.test(t));
    if (bad.length > 0) {
      report.push(`${where}: not lowercase ASCII words joined by single spaces or hyphens: ${bad.map(show).join(', ')}`);
    }
    // Repeats are judged as the consumer sees them, so "water-holding" and "water holding",
    // or "cell line" and "cell lines", count as one term listed twice.
    const dupes = list.filter((t, i) => list.slice(0, i).some((earlier) => sameToConsumer(earlier, t)));
    if (dupes.length > 0) report.push(`${where}: repeated ${dupes.map(show).join(', ')}`);
  }

  const sections: string[] = [];
  if (coverage.length > 0) {
    sections.push(
      `does not match the live taxonomy:\n  - ${coverage.join('\n  - ')}\n` +
        `Every research area and method in Taxonomy.md needs exactly one entry, keyed by ` +
        `its heading text. When a row or column is added or renamed, add or move its entry ` +
        `here in the same change. An area may hold an empty list, which says deliberately that ` +
        `term matching never assigns it.`,
    );
  }
  if (form.length > 0) {
    sections.push(
      `has terms the matching contract cannot use:\n  - ${form.join('\n  - ')}\n` +
        `Store each term as lowercase ASCII words joined by single spaces or hyphens, in ` +
        `singular form, and list it once; a consumer treats hyphen and space, and a word and ` +
        `its regular plural, as the same term.`,
    );
  }
  if (stray.length > 0) {
    sections.push(`has a labelOnly label that is listed twice or is no key of methods: ${stray.map(show).join(', ')}`);
  }
  const failures = sections.length > 0 ? [`search-terms: ${path} ${sections.join('\nIt also ')}`] : [];
  if (specForm.length > 0) {
    failures.push(
      `placement-spec: the copy in ${specDir} has terms the matching contract cannot use:\n  - ${specForm.join('\n  - ')}\n` +
        `Its words belong to the spec: change them there and run spec:vendor again.`,
    );
  }
  if (failures.length > 0) throw new Error(failures.join('\n'));
  const served = { ...terms, subAreas, whitespace };
  // The hash takes every member the block serves but itself, in canonical form, so it moves
  // whenever the contents of any list, a label, the contract or the spec's words change, and
  // never for order alone.
  const sha256 = createHash('sha256').update(canonicalJson(served)).digest('hex');
  // Every term now passed SEARCH_TERM_FORM above or in the spec's loader, so this cannot fail;
  // it types the result as the served shape, whose pattern openapi.json publishes.
  return SearchTermsSchema.parse({ ...served, sha256 });
}

/**
 * The taxonomy model as the agent API serves it: the definitions plus `searchTerms`.
 * One constructor for every caller, so none can hand the API a taxonomy without the
 * vocabulary; ApiTaxonomySchema would reject it at run time, after it compiled.
 */
export function buildApiTaxonomy(
  taxonomy: TaxonomyData,
  path: string = SEARCH_TERMS_PATH,
): TaxonomyData & { searchTerms: SearchTerms } {
  return { ...taxonomy, searchTerms: buildSearchTerms(taxonomy, path) };
}
