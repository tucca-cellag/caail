/**
 * openapi.ts — describe the agent API with a document generated from the zod schemas,
 * and check every emitted payload against its own schema before it is written.
 *
 * The failure this addresses is not a crash. An agent with these files available locally
 * queried topics.json for `tags` and `themes`, got undefined for both, and concluded the
 * topic data was missing; the real shape is `{ tree, index, corpusDate }`. Nothing was
 * broken — the shape was unknowable without opening the file, and a remote consumer
 * cannot open it. A published schema turns "not documented" into "not there".
 *
 * GENERATED, never hand-written. A hand-written spec drifts from the payloads within a
 * release or two; this one is produced in the same pass that writes them, from the same
 * schemas, and `assertValid` then proves the payloads satisfy it. So the document is a
 * property of the output rather than a claim about it.
 *
 * SCOPE: static files served by GET. No request bodies, no parameters, no auth,
 * and deliberately no `servers` block — the paths are the deployed absolute paths, which
 * resolve correctly against the site's origin without one.
 */

import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { ValidateFunction } from 'ajv';
import { z } from 'zod';

import { REPO_RAW_BASE, SITE_BASE, SITE_ORIGIN } from '../../src/content/site-config.ts';
import { SOFTWARE_LICENSING } from '../../src/content/software-scope.ts';
import { TOPIC_CONTENT_TYPES, TOPIC_TYPES_PHRASE } from '../../src/lib/topic-types.ts';
import { CORPUS_DATE_COVERS, CORPUS_DATE_EXCLUDES } from './corpus-date-format.js';
import { ID_MAP_API_FILE, ID_MAP_DESCRIPTION, ID_MAP_RESPONSE, ID_MAP_SUMMARY } from './id-map-api.js';
import { SPECIES_GROUPS } from './species.js';

import {
  ApiCatalogIndexRowSchema,
  ApiCatalogIndexSchema,
  ApiCatalogSchema,
  ApiDatasetsSchema,
  ApiIdMapItemSchema,
  ApiIdMapSchema,
  ApiManifestSchema,
  ApiMatrixCellSchema,
  ApiMatrixSchema,
  ApiNetworkSchema,
  ApiPaperIndexRowSchema,
  ApiPapersIndexSchema,
  ApiPapersSchema,
  ApiReportsSchema,
  ApiTaxonomySchema,
  ApiTopicIndexEntrySchema,
  ApiTopicsSchema,
  AreaSchema,
  CatalogEntrySchema,
  CellSchema,
  CitationEdgeSchema,
  DatasetEntrySchema,
  DatasetInventoryRowSchema,
  GraphEdgeSchema,
  GraphModeStatsSchema,
  OnRequestStudySchema,
  ReferenceSchema,
  ReportSchema,
  TopicNodeSchema,
  TopicRefSchema,
} from './types.js';

/** The emitted document's own filename, and the value `index.json` points at. */
export const OPENAPI_FILE = 'openapi.json';

/**
 * Where the files sit on the deployed site. With no `servers` block the OpenAPI default
 * base is `/`, so these resolve against whatever origin the document was fetched from —
 * which is exactly right for the deployed site's /api/ and wrong for the
 * raw.githubusercontent mirror, whose prefix differs. `info.description` says so rather
 * than leaving a consumer to discover it by 404.
 *
 * Any segment before `/api/` is Astro's `base`, read from site-config.ts, which
 * astro.config.mjs also imports; the parser never loads the Astro config itself (that
 * would drag the whole plugin graph in for one string). `openapi.test.ts` asserts the
 * config really does read it, so the two cannot quietly part.
 */
export const PATH_PREFIX = `${SITE_BASE}/api/`;

/**
 * The raw GitHub mirror of these files on main, which `info.description` names. Exported so the
 * frozen copy of an earlier version (frozen-api.ts) can point the same sentence at its tag.
 */
export const RAW_MIRROR_BASE = `${REPO_RAW_BASE}/site/public/api/`;

/** The dialect OpenAPI 3.1 uses, and the one `z.toJSONSchema` emits. */
export const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

/**
 * The API's major version, served as `index.json`'s `apiVersion` and as the first part of
 * `info.version` (tucca-cellag/caail-planning#153). It changes only at a redesign of the whole
 * API. The schema version beside it, a counter kept in `api-schema-stamp.json` (schema-stamp.ts),
 * moves on every change of shape and does not restart when this changes.
 */
export const API_VERSION = 1;

/**
 * One endpoint: the file, the schema its body must satisfy, and the prose an agent reads
 * to decide whether to fetch it. `id` names the schema under `components.schemas`.
 */
export interface ApiEndpointSpec {
  file: string;
  id: string;
  schema: z.ZodType;
  summary: string;
  description: string;
  /** The 200 response's description, where it says more than `summary`, which it is otherwise. */
  responseDescription?: string;
}

/** The key of the field-report list in a topics.json index entry, read from the shared type list. */
const REPORTS_INDEX_KEY = (() => {
  const t = TOPIC_CONTENT_TYPES.find((x) => x.type === 'report');
  if (!t) throw new Error('openapi: TOPIC_CONTENT_TYPES has no report type for the Topics description to name');
  return t.indexKey;
})();

/**
 * Every endpoint, in manifest order. This is the single list: `assertValid` validates
 * against it and `buildOpenApiDocument` describes it, so an endpoint cannot be emitted
 * without a schema or described without being emitted (both are asserted in tests).
 */
export const API_ENDPOINTS: readonly ApiEndpointSpec[] = [
  {
    file: 'index.json',
    id: 'Manifest',
    schema: ApiManifestSchema,
    summary: 'Corpus manifest',
    description:
      'Read first. Corpus date, API and schema versions (`versionNote` says what each one ' +
      'dates), the endpoint list, a pointer to this document, and counts labelled with the ' +
      'population each one counted.',
  },
  {
    file: 'matrix.json',
    id: 'Matrix',
    schema: ApiMatrixSchema,
    summary: 'The complete AI-method × research-area grid',
    description:
      'All method×area cells, INCLUDING those with no indexed paper. papers.json carries ' +
      'only the populated ones, so this is the only endpoint that distinguishes "no paper ' +
      'here" from "I did not find one". Every empty cell carries its own scope caveat: ' +
      'absence in this corpus is not absence in the literature.',
  },
  {
    file: 'papers-index.json',
    id: 'PapersIndex',
    schema: ApiPapersIndexSchema,
    summary: 'Every reference, one compact row each',
    description:
      'Prefer this over papers.json unless you need a full record. One row per reference — ' +
      'id, title, year, first author, section, methods, areas, DOI, whether code or data is ' +
      'linked, and whether a post-publication notice is recorded (`hasNotice`; the notices ' +
      'themselves are in papers.json) — at roughly a sixth the size, because a fetch tool that converts a page to ' +
      'text and summarises it truncates the full endpoint and then answers confidently from ' +
      'the part it kept. Use this to decide WHICH references you want, then fetch papers.json ' +
      'for their full records. Carries `matrixNote`: a reference with empty `methods` and ' +
      '`areas` is indexed but sits in no matrix cell, so the matrix alone will not find it.',
  },
  {
    file: 'papers.json',
    id: 'Papers',
    schema: ApiPapersSchema,
    summary: 'Every reference, in full',
    description:
      'DOI, code URL, data URL, model URLs, topics, license and citation count per reference, and ' +
      'its post-publication notices (`notices`: a correction, an erratum, an expression of concern…, ' +
      'each its label, one of a closed list of the words publishers use, spelled as that list ' +
      'spells it whatever case the source used, and its URL); a notice leaves the paper standing, and ' +
      'none is a retraction. Spans ' +
      'six sections; only References is matrix-eligible, so say which population you counted. ' +
      'This file is large: if your fetch summarises rather than returning bytes, it may be ' +
      'silently truncated, and a "not found" from it is not evidence of absence. Use ' +
      'papers-index.json to enumerate, and come here for the records you selected.',
  },
  {
    file: 'network.json',
    id: 'Network',
    schema: ApiNetworkSchema,
    summary: 'The Citation Network page\'s edges between references',
    description:
      'Both edge sets the Citation Network page draws, built from the same model: ' +
      '`sharedAuthorEdges` (undirected, `source` the lower reference id, with the shared ' +
      'names) and `citationEdges` (directed, `source` cites `target`, from OpenAlex, between ' +
      'references CAAIL holds). Node ids are the `id`s of papers-index.json, whose rows carry ' +
      'everything else about a node. Per-mode counts and connectivity come first; read ' +
      '`edgesNote` and `limitsNote` before treating an edge, or its absence, as a finding.',
  },
  {
    file: 'catalog-index.json',
    id: 'CatalogIndex',
    schema: ApiCatalogIndexSchema,
    summary: 'Every tool and database, one compact row each',
    description:
      'Prefer this over catalog.json unless you need the summaries. One row per item — slug, ' +
      'name, kind, application-area group, URL, DOI and license tier — at roughly a tenth the ' +
      'size, since two thirds of catalog.json is each summary carried twice, as Markdown and ' +
      'as HTML. Enumerate here, then fetch catalog.json for the few summaries you want.',
  },
  {
    file: 'catalog.json',
    id: 'Catalog',
    schema: ApiCatalogSchema,
    summary: 'Software and databases, in full',
    description:
      `Software tools (${SOFTWARE_LICENSING}) and query/lookup resources, with ` +
      'topic, license tier and DOI. Large, for the same reason and with the same caveat ' +
      'as papers.json: enumerate with catalog-index.json and fetch this for the summaries ' +
      'you actually need. Every link in summaryHtml is an absolute URL, to a CAAIL site ' +
      'page or to the canonical Markdown on GitHub, so it resolves wherever this file ' +
      'was fetched from.',
  },
  {
    file: 'datasets.json',
    id: 'Datasets',
    schema: ApiDatasetsSchema,
    summary: 'Curated dataset entries and the per-study data inventory',
    description:
      'Two arrays of datasets, and one of studies that are not. `entries` are the curated portals, atlases and GEMs. `inventory` are the ' +
      'per-study deposits — accession, assay type, tissue, size — keyed by the source page\'s ' +
      'own column labels, since the tables differ per page. Use ' +
      '`inventory` for "what could I combine my own run with". Each `columns` value is the ' +
      'cell\'s Markdown. A link the page writes relative is served absolute: one to another ' +
      'CAAIL page points at that page on the CAAIL site or at its Markdown on GitHub, and one ' +
      'to a section of the same page at that page\'s Markdown on GitHub. Links the page writes ' +
      'absolute are served as written, so no link in a cell depends on where this file was ' +
      'fetched from; that is a property of each link\'s form, not a check that its target exists. ' +
      'When an inventory row\'s deposit is a SuperSeries, its `subseries` lists the member ' +
      'accessions: a SuperSeries accession is a container that resolves to no analysable ' +
      'data, so the parent row alone will not tell you the assay or design of anything you ' +
      'could actually use. Each member carries the `id` of its own inventory row where one ' +
      'exists, and null where it is recorded here only. ' +
      'The third array, `onRequest`, lists studies whose own data availability statement says their data are ' +
      'shared only on request: not datasets, so they carry no id and are not in the manifest\'s ' +
      '`datasetsTotal`, listed so the work stays findable. They record no species: their `page` is a whole class of ' +
      'animal or a reference page, so read the study\'s title for which animal it concerns. ' +
      'Every entry and row carries `species`, a list of species values. The `species` block has an entry for most ' +
      'values, holding the page it belongs to, its NCBI Taxonomy taxa, and the scientific and common names a search for it uses; ' +
      'a value may have no entry yet, and then only the value itself names it. ' +
      'Filter datasets by `species` (an empty list is none recorded, not no animal), not by `page`, which is a whole class of animal ("Mammals"), a reference page or a ' +
      `topical one. Take query words from its names, never from a key. A group value (${Object.keys(SPECIES_GROUPS).join(', ')}) ` +
      'stands for a group a record names and may hold several taxa.',
  },
  {
    file: 'reports.json',
    id: 'Reports',
    schema: ApiReportsSchema,
    summary: 'Field reports — recurring institutional state-of-field surveys',
    description:
      'Recurring institutional surveys of the field (GFI State of the Industry and the like), ' +
      'one record per edition. Each carries `seriesSlug`, `editionLabel`, and derived recency: ' +
      'recommend the record with `current: true` for its series, and treat any record with a ' +
      'non-null `supersededBy` (the id of the current edition) as historical only. ' +
      '`seriesEditions` lists every edition id of the series, oldest to newest, so you can walk ' +
      'the history. A one-off with `seriesSlug: null` is its own latest.',
  },
  {
    file: 'topics.json',
    id: 'Topics',
    schema: ApiTopicsSchema,
    summary: 'Subject tree and inverted index',
    // The content types are read from TOPIC_CONTENT_TYPES, so the description names every
    // key the schema serves and cannot fall a type behind it, as it once fell behind
    // field reports.
    description:
      'The theme→tag tree is under `tree`; the inverted index is under `index`. There is no ' +
      `top-level \`themes\` or \`tags\`. The subject axis spans ${TOPIC_TYPES_PHRASE}. ` +
      'In `tree`, each node\'s `counts` holds one count per content type (' +
      `${TOPIC_CONTENT_TYPES.map((t) => `\`${t.type}\``).join(', ')}) and their \`total\`; ` +
      'a theme counts the items tagged with it or with any of its finer tags. In `index`, ' +
      'each topic slug maps to the items tagged with exactly that slug, one list per content ' +
      `type: ${TOPIC_CONTENT_TYPES.map((t) => `\`${t.indexKey}\` (${t.indexId})`).join(', ')}. ` +
      // A tag says nothing about recency, so an id here can name an edition a newer one
      // has replaced; reports.json is where that is recorded.
      `A \`${REPORTS_INDEX_KEY}\` id can name a superseded edition of a series: resolve each ` +
      'one in reports.json and recommend the edition with `current: true`, which a superseded ' +
      'record names in `supersededBy`. ' +
      'Start here for "what should I use for X".',
  },
  {
    file: 'taxonomy.json',
    id: 'Taxonomy',
    schema: ApiTaxonomySchema,
    summary: 'What each method, area and subject theme means in CAAIL',
    description:
      "CAAIL's own definition of every matrix row and column, plus every subject theme, with " +
      'exclusion criteria. Read before trusting or disputing a placement. ' +
      'Definitions are keyed by vocabulary under `axes` (`area`, `method`, `theme`) because the ' +
      'three are separate and may share a label: "Bioprocess & Scale-Up" is both a matrix column ' +
      'and a subject theme, and only the column text carries in-scope/out-of-scope criteria. ' +
      '`definitions` is the flat lookup of every area and method, and a method with no cells has no row ' +
      'in matrix.json. It holds areas + methods ONLY: the eight theme ' +
      'labels it used to carry now live under `axes.theme`, so resolve a theme there. ' +
      '`searchTerms` holds the curated search vocabulary: `areas` and `methods` keyed by the ' +
      'same labels as `axes`, `methodGeneric` for text that applies some AI method (a generic term ' +
      'also listed under a method labels that method too), `fieldCore` for terms that name ' +
      'cellular agriculture itself, `subAreas` and `whitespace` holding the placement spec\'s own ' +
      'words for its sub-areas and whitespace records (each keyed by the spec\'s key, with its ' +
      '`terms` and its `parent`, one of the spec\'s own area keys and not a label in `areas`, ' +
      'copied from the spec at a pinned commit, and always ' +
      'served together), `labelOnly` naming the methods whose lists only label a passage, ' +
      'a `contract` saying how to match the terms and how the lists ' +
      'compose into a match, and `sha256`, which identifies the vocabulary for recording with each ' +
      'collection run (the `contract` says when it changes). An empty area list is deliberate: term ' +
      'matching never assigns that area, and a curator assigns it to work found through method terms.',
  },
  {
    file: ID_MAP_API_FILE,
    id: 'IdMap',
    schema: ApiIdMapSchema,
    summary: ID_MAP_SUMMARY,
    description: ID_MAP_DESCRIPTION,
    responseDescription: ID_MAP_RESPONSE,
  },
];

/**
 * Compiled validators for the PUBLISHED schemas, one per endpoint, built once.
 *
 * Validating with ajv against the emitted JSON Schema rather than with `schema.parse()`
 * is the whole point, and it was not the original design. Zod's `.strict()` does NOT
 * cascade: with a root-only strict check, an unknown key nested inside an array item
 * (`catalog.software[0].sneaky`) validated cleanly and was written to disk, into a file
 * whose own published schema says `additionalProperties: false`. A cross-model review
 * caught it; `openapi.test.ts` now covers it, injecting inside an array item rather
 * than at the payload root.
 *
 * `z.toJSONSchema` already emits `additionalProperties: false` at EVERY level — for plain
 * `z.object` as much as for `z.strictObject` — so checking the generated document closes
 * the gap by construction, at any nesting depth, and cannot rot when someone adds a new
 * nested type. It is also the more faithful check: this is the schema a consumer holds.
 */
let compiled: Map<string, ValidateFunction> | null = null;

function apiValidators(): Map<string, ValidateFunction> {
  if (compiled) return compiled;
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  // Register the components block under an id so `caail#/components/schemas/X` resolves
  // by JSON pointer exactly the way an OpenAPI consumer resolves it.
  ajv.addSchema({ $id: 'caail', components: { schemas: componentSchemas() } });
  compiled = new Map(
    API_ENDPOINTS.map((e) => [
      e.file,
      ajv.compile({ $ref: `caail#/components/schemas/${e.id}` }),
    ]),
  );
  return compiled;
}

/**
 * Validate one emitted body against its endpoint's schema.
 *
 * Called before the files are written, so a model that changed shape fails the build
 * instead of shipping. The error names the file, because a bare instance path is not
 * enough to find which of seven payloads went wrong.
 *
 * BOTH checks run, and they catch different things. Zod is the source schema and can
 * express constraints JSON Schema cannot round-trip, so it runs first for its clearer
 * message; ajv then checks the payload against the document consumers actually receive,
 * which is what closes the nested-object gap above. Neither subsumes the other.
 *
 * `openapi.json` itself is exempt: it is the description, not a described response, and
 * schema-ing it would just be re-implementing the OpenAPI meta-schema.
 */
export function assertValid(file: string, body: unknown): void {
  const spec = API_ENDPOINTS.find((e) => e.file === file);
  if (!spec) return;

  const fail = (issues: string[], total: number): never => {
    throw new Error(
      `agent-api: ${file} does not match its published schema ` +
        `(components.schemas.${spec.id}), so it was not written:\n` +
        issues.slice(0, 5).join('\n') +
        (total > 5 ? `\n  …and ${total - 5} more` : ''),
    );
  };

  const zod = spec.schema.safeParse(body);
  if (!zod.success) {
    fail(
      zod.error.issues.map((i) => `  ${i.path.join('.') || '<root>'}: ${i.message}`),
      zod.error.issues.length,
    );
  }

  const validate = apiValidators().get(file)!;
  if (!validate(body)) {
    const errs = validate.errors ?? [];
    fail(
      errs.map((e) => {
        const extra = (e.params as { additionalProperty?: string } | undefined)
          ?.additionalProperty;
        return `  ${e.instancePath || '<root>'}: ${e.message}${extra ? ` — "${extra}"` : ''}`;
      }),
      errs.length,
    );
  }
}

/**
 * Sub-shapes that recur across endpoints, named so they become one `$ref`-ed definition
 * rather than being inlined at every use site (TopicRef alone appears in four).
 *
 * Registering is what hoists a schema: `z.toJSONSchema` inlines anything not in the
 * registry. Naming them also makes the document legible to the reader it exists for,
 * since "a Reference" is a thing an agent can hold onto and an anonymous 24-property
 * object repeated three times is not.
 */
const SHARED_SCHEMAS: ReadonlyArray<readonly [string, z.ZodType]> = [
  ['TopicRef', TopicRefSchema],
  ['TopicNode', TopicNodeSchema],
  ['TopicIndexEntry', ApiTopicIndexEntrySchema],
  ['Area', AreaSchema],
  ['MatrixCell', ApiMatrixCellSchema],
  ['Cell', CellSchema],
  ['Reference', ReferenceSchema],
  ['PaperIndexRow', ApiPaperIndexRowSchema],
  ['CatalogEntry', CatalogEntrySchema],
  ['CatalogIndexRow', ApiCatalogIndexRowSchema],
  ['DatasetEntry', DatasetEntrySchema],
  ['DatasetInventoryRow', DatasetInventoryRowSchema],
  ['OnRequestStudy', OnRequestStudySchema],
  ['Report', ReportSchema],
  ['SharedAuthorEdge', GraphEdgeSchema],
  ['CitationEdge', CitationEdgeSchema],
  ['GraphModeStats', GraphModeStatsSchema],
  ['IdMapItem', ApiIdMapItemSchema],
];

/**
 * Lift the zod schemas into `components.schemas` via a registry.
 *
 * `io: 'output'` is what makes this describe the FILE rather than the constructor input:
 * a field with a `.default()` is optional going in but always present coming out, and
 * describing it as optional would tell an agent to handle an absence that cannot occur.
 */
function componentSchemas(): Record<string, unknown> {
  const registry = z.registry<{ id: string }>();
  for (const e of API_ENDPOINTS) registry.add(e.schema, { id: e.id });
  for (const [id, schema] of SHARED_SCHEMAS) registry.add(schema, { id });

  const { schemas } = z.toJSONSchema(registry, {
    uri: (id) => `#/components/schemas/${id}`,
    io: 'output',
  }) as { schemas: Record<string, Record<string, unknown>> };

  // The dialect is declared once at the document root (`jsonSchemaDialect`), and `$id`
  // restates the key it is already filed under. Both are noise inside components.
  const out: Record<string, unknown> = {};
  for (const [id, schema] of Object.entries(schemas)) {
    const { $schema: _schema, $id: _id, ...rest } = schema;
    out[id] = rest;
  }
  return out;
}

/**
 * Build the OpenAPI 3.1 document.
 *
 * `info.version` is `<API_VERSION>.<schemaVersion>`, the shape of the files, and
 * `x-corpus-date` is the corpus date, their content. They answer different questions: a
 * consumer written against today's fields needs to know when the fields change, which a corpus
 * date cannot say, since it moves on every catalog edit and stays put when a field is renamed.
 * The date used to sit in `info.version`, on the reasoning that "which corpus is this" was the
 * only version question a consumer had; tucca-cellag/caail-planning#153 is the case where it was not.
 *
 * `paths` and `components` depend on neither argument, which is what lets schema-stamp.ts hash
 * them (asserted in schema-stamp.test.ts).
 */
export function buildOpenApiDocument(corpusDate: string, schemaVersion: number): unknown {
  const paths: Record<string, unknown> = {};
  for (const e of API_ENDPOINTS) {
    paths[`${PATH_PREFIX}${e.file}`] = {
      get: {
        operationId: `get${e.id}`,
        summary: e.summary,
        description: e.description,
        responses: {
          '200': {
            description: e.responseDescription ?? e.summary,
            content: {
              'application/json': { schema: { $ref: `#/components/schemas/${e.id}` } },
            },
          },
        },
      },
    };
  }

  return {
    openapi: '3.1.0',
    jsonSchemaDialect: JSON_SCHEMA_DIALECT,
    info: {
      title: 'CAAIL agent API',
      version: `${API_VERSION}.${schemaVersion}`,
      summary: 'Static JSON endpoints describing the Cellular Agriculture AI Library.',
      description:
        'Static JSON files, served by GET, with nothing to install or authenticate. ' +
        'Generated from the same schemas that validate the payloads, in the same build step ' +
        'that writes them. ' +
        // Spelled out because the mirror is the DEFAULT path for the primary consumer, not
        // a fallback: SKILL.md routes agents at the raw URLs. With no `servers` block the
        // OpenAPI base is the document's own origin, so these paths resolve on the site and
        // NOT against the mirror, whose prefix is different. Saying "the same files are
        // also at <mirror>" without this invites joining the two into a 404.
        `The paths below are absolute on the site's origin, ${SITE_ORIGIN}. ` +
        'The same files are mirrored per-filename at ' +
        `${RAW_MIRROR_BASE}, which ` +
        'some clients can reach when that origin is not allow-listed. Resolve that mirror by ' +
        'filename; do not join the paths below onto it. ' +
        // What each version signal dates, said where a consumer of the shape reads first.
        'The version above is `<apiVersion>.<schemaVersion>`, two whole numbers as served in ' +
        'index.json, not a decimal: ' +
        'apiVersion changes only at a redesign of the whole API, and schemaVersion counts ' +
        'changes to the paths and components below, and to the OpenAPI version and JSON Schema ' +
        'dialect above (index.json\'s `versionNote` says exactly ' +
        'what it covers), so record it to tell a change of shape from a change of content. ' +
        // The exclusion is a sentence of its own: the covered words end on "a current item", and
        // a trailing ", not ..." would read as more of what those ids no longer name.
        `\`x-corpus-date\`, and each file's \`corpusDate\`, dates ${CORPUS_DATE_COVERS}. ` +
        `It does not date ${CORPUS_DATE_EXCLUDES}. ` +
        // A one-time pointer for consumers written before schema version 1, when info.version
        // carried the date: nothing else can tell them the field changed meaning.
        'Before schema version 1 (November 2026), `info.version` carried the corpus date; ' +
        '`x-corpus-date` carries it now.',
      license: {
        name: 'MIT (CAAIL curation). Linked third-party resources keep their own licenses.',
        identifier: 'MIT',
      },
    },
    // `x-` extension rather than a bare key: an unknown non-extension field at the root
    // makes the document invalid against the OpenAPI 3.1 schema.
    'x-corpus-date': corpusDate,
    paths,
    components: { schemas: componentSchemas() },
  };
}
