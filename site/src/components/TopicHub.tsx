/** @jsxImportSource preact */
import '../styles/topic-hub.css';
import { useEffect, useState } from 'preact/hooks';
import topicsData from '../content/data/topics.json';
import catalog from '../content/data/catalog.json';
import papers from '../content/data/papers.json';
import datasets from '../content/data/datasets.json';
import reports from '../content/data/reports.json';
import { topicHref } from '../lib/topic-chips';
import { editionAnchor, supersedingEdition, type ReportRecord } from '../lib/report-groups';
import { TOPIC_CONTENT_TYPES, type TopicCounts, type TopicType } from '../lib/topic-types';
import HubFilterBar from './HubFilterBar';
import { readSecondary, matchesTier, matchesBand, type Secondary } from '../lib/hub-filters';
import { chipStyle } from '../lib/theme-colors';
import { curatorFor, LEAD_GUARANTEE, LEAD_ASK, LEAD_CV_ASK, leadCoverageLine } from '../lib/topic-curators';
import { COMMUNITY_PATH } from '../lib/community';
import { CONTACT_EMAIL } from '../lib/report';

type TopicRef = { slug: string; label: string; theme: string };
type Node = {
  slug: string; label: string; tier: 'theme' | 'tag';
  theme: string | null; areaKey: string | null; counts: TopicCounts; tags: string[];
};

const themes = topicsData.themes as Node[];
const tags = topicsData.tags as Node[];
const bySlug = new Map<string, Node>([...themes, ...tags].map((n) => [n.slug, n]));
const BASE = import.meta.env.BASE_URL;

// Unified, clickable content items. Curated dataset ENTRIES (atlases/GEMs/reference)
// are linkable — an external home if it has one, else its in-page card anchor on the
// species page. Dataset INVENTORY rows have no site JSON and stay count-only (below).
// Field reports always link to their own card on /field-reports/, never straight to the
// publisher: the card badges the edition current or superseded and links forward to the
// current one, and recommending a superseded edition is the mistake that page exists to
// prevent. The ask Worker links a report the same way (workers/ask/src/corpus.ts).
// A tag says nothing about recency, so a superseded edition also says so here, in the
// list itself, with a link to the current edition's card (`EditionNote`). Which editions
// are superseded is read from the record's own flags (supersedingEdition), never from a
// year in its title.
type Item = {
  kind: TopicType;
  label: string;
  url: string;
  topics: TopicRef[];
  /** null for papers and field reports, which carry no license */
  tier: string | null;
  citationCount: number | null;
  /** a superseded field-report edition: the current edition that replaces it */
  supersededBy?: { label: string; url: string };
};
type Listed = Omit<Item, 'kind'>;

/** A field-report edition's own card on /field-reports/, which badges it current or superseded. */
const reportCardUrl = (id: string) => `${BASE}field-reports/#${editionAnchor(id)}`;

// One builder per content type on the topic axis (TOPIC_CONTENT_TYPES). Checked against
// that list just below, so a type added there with nothing listed here fails the build
// instead of being counted on the theme card and missing from the list beneath it.
const LISTED: Record<TopicType, () => Listed[]> = {
  paper: () => (papers.references as any[]).filter((r) => r.topics?.length).map((r) => ({
    label: `${r.authorsText}${r.year != null ? ` (${r.year})` : ''}${r.title ? `. ${r.title}` : ''}`,
    url: r.doi ? `https://doi.org/${r.doi}` : `${BASE}papers/explorer/`,
    topics: r.topics as TopicRef[],
    tier: null,
    citationCount: (r.citedByOpenAlex as number | null) ?? null,
  })),
  software: () => (catalog.software as any[]).map((e) => ({ label: e.name, url: e.url, topics: e.topics as TopicRef[], tier: (e.tier as string) ?? null, citationCount: e.citationCount ?? null })),
  database: () => (catalog.databases as any[]).map((e) => ({ label: e.name, url: e.url, topics: e.topics as TopicRef[], tier: (e.tier as string) ?? null, citationCount: e.citationCount ?? null })),
  dataset: () => (datasets.entries as any[]).map((e) => ({
    label: e.name,
    url: e.url ?? `${BASE}datasets/${String(e.page).toLowerCase()}/#${e.anchor}`,
    topics: e.topics as TopicRef[],
    tier: (e.tier as string) ?? null,
    citationCount: e.citationCount ?? null,
  })),
  report: () => (reports.reports as unknown as ReportRecord[]).map((r) => {
    const next = supersedingEdition(r);
    return {
      label: r.title,
      url: reportCardUrl(r.id),
      topics: r.topics as TopicRef[],
      tier: null,
      citationCount: null,
      ...(next ? { supersededBy: { label: next.title, url: reportCardUrl(next.id) } } : {}),
    };
  }),
};
const unlisted = TOPIC_CONTENT_TYPES.filter((t) => typeof LISTED[t.type] !== 'function');
if (unlisted.length > 0) {
  throw new Error(
    `TopicHub: no item list for ${unlisted.map((t) => t.type).join(', ')}. Add one to LISTED ` +
      'for each content type in TOPIC_CONTENT_TYPES (src/lib/topic-types.ts).',
  );
}
const items: Item[] = TOPIC_CONTENT_TYPES.flatMap((t) => LISTED[t.type]().map((it) => ({ kind: t.type, ...it })));

/**
 * Per-type counts, INCLUDING the zeros.
 *
 * These used to be gated on `> 0`, which quietly contradicted the homepage band one click
 * away: the band renders Scaffolding & Biomaterials as "software 0, databases 0". A reader
 * who clicked that card because of the empty columns landed here and found they had
 * vanished. Two surfaces, one linking to the other, disagreeing about what the first one
 * shows.
 *
 * A zero is muted rather than dropped, which is the same treatment the band gives it: an
 * answer, not a score.
 */
function CountPills({ c }: { c: TopicCounts }) {
  const pills = TOPIC_CONTENT_TYPES.map((t) => ({ n: c[t.type], label: t.plural }));
  return (
    <span class="th-pills">
      {pills.map((p) => (
        <span class="th-pill" data-empty={p.n === 0 ? 'true' : undefined}>
          {p.n} {p.label}
        </span>
      ))}
    </span>
  );
}

/**
 * The note under a superseded field-report edition: that it is an earlier edition, and a
 * link to the current one's card.
 *
 * The link's text is the current edition's full title, so it reads unambiguously in a
 * screen reader's list of links, where "see 2026" would not (WCAG 2.4.4). It is underlined
 * because it sits in a line of muted text, where colour alone does not mark a link
 * (axe `link-in-text-block`; see `.th-lead-full a`). The separator is a real text node, so
 * a copied selection keeps it.
 */
function EditionNote({ current }: { current: { label: string; url: string } }) {
  return (
    <p class="th-edition-note">
      Earlier edition{' · '}current: <a href={current.url}>{current.label}</a>
    </p>
  );
}

/**
 * Full attribution for a theme's lead: name, affiliation, and the ORCID where there is
 * one. This is the surface the index card's short form defers to, and it is the only place
 * a reader can see who holds an area in enough detail to contact or credit them.
 *
 * The ORCID is the point rather than decoration. A lead is being offered academic credit
 * for an area, and a name with no persistent identifier is credit that does not survive
 * the person changing institution.
 *
 * Renders nothing when nobody holds the theme. That is the one place an omission is right:
 * the index and the recruitment ask already carry the vacancy, and repeating "open" under
 * the title of the page you just opened adds nothing.
 */
function LeadFull({ slug }: { slug: string }) {
  const c = curatorFor(slug);
  if (!c) return null;
  // The explicit {' '} below is load-bearing, not formatting. JSX drops whitespace between
  // children on separate lines, so without it the text content is "LeadBenjamin Bromberg…":
  // a screen reader announces one run-together word and copying the credit yields a mangled
  // string, on the surface this component exists to provide. The visual gap came from
  // `.th-lead-role`'s margin, which is why it looked correct.
  return (
    <p class="th-lead-full">
      <span class="th-lead-role">Lead</span>{' '}
      {c.url ? <a href={c.url} rel="noopener noreferrer" target="_blank">{c.name}</a> : c.name}
      {' · '}
      <span class="th-lead-affil">{c.affiliation}</span>
    </p>
  );
}

/**
 * The lead for a theme, or the open state.
 *
 * Rendered on every card rather than only where someone holds it: an omitted line would
 * hide the ask on exactly the themes that need one. Kept to a name here (no affiliation,
 * no link) because this is a dense index card; the theme's own view carries the full
 * attribution, via LeadFull above.
 */
function LeadLine({ slug }: { slug: string }) {
  const c = curatorFor(slug);
  return (
    <p class="th-lead" data-open={c ? undefined : 'true'}>
      <span class="th-lead-role">Lead</span> {c ? c.name : 'open'}
    </p>
  );
}

function ThemeIndex() {
  return (
    <div class="th-index not-content">
      <ul class="th-theme-grid">
        {themes.map((t) => (
          <li class="th-theme-card" data-theme-card data-theme={t.slug} style={chipStyle(t.slug)}>
            <a class="th-theme-link" href={topicHref(BASE, t.slug)}>{t.label}</a>
            <div class="th-total">{t.counts.total} items</div>
            <CountPills c={t.counts} />
            <LeadLine slug={t.slug} />
          </li>
        ))}
      </ul>
      {/* Same ask as the homepage band, same constraint on it: tucca-cellag/caail-planning#15 has not settled
          what a lead commits to, so the copy says so instead of inventing it, and names
          the one limit that must not be left ambiguous while placements are under
          re-verification.
          Copy and route are both IMPORTED, not restated. This paragraph was once a
          verbatim duplicate of the band's kept in step by a comment saying so, and only
          the band's version was pinned by a test, so an edit to the guarantee sentence
          would have passed CI while the two surfaces promised different things. The
          community route comes from `lib/community.ts`, whose whole job is to hold it in
          one place. */}
      <aside class="th-recruit" aria-label="Topic leads">
        <p class="th-recruit-lede">{leadCoverageLine()}</p>
        <p class="th-recruit-body">
          {LEAD_GUARANTEE} {LEAD_ASK}{' '}
          <a href={`${BASE.replace(/\/$/, '')}${COMMUNITY_PATH}`}>get in touch</a>.{' '}
          {LEAD_CV_ASK} <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>
      </aside>
    </div>
  );
}

function TopicView({ node, sec }: { node: Node; sec: Secondary }) {
  // Membership: a theme collects items whose ref.theme === slug; a tag, ref.slug === slug.
  const inScope = (it: Item) =>
    node.tier === 'theme' ? it.topics.some((r) => r.theme === node.slug) : it.topics.some((r) => r.slug === node.slug);
  const narrowed = sec.tier !== null || sec.band !== null;
  const scoped = items.filter(
    (it) => inScope(it) && matchesTier(it.tier, sec.tier) && matchesBand(it.citationCount, sec.band),
  );
  const parentTheme = node.tier === 'tag' && node.theme ? bySlug.get(node.theme) : null;
  // Inventory rows = the tagged datasets NOT shown as linkable curated entries. This
  // subtraction is only valid against the UNFILTERED scope: with a secondary filter on,
  // `scoped` is smaller for reasons unrelated to linkability, which would overstate the
  // remainder. Inventory rows carry no tier or citation count of their own, so there is
  // no honest filtered figure — suppress the line instead of showing a wrong one.
  const inventoryRows = narrowed
    ? 0
    : node.counts.dataset - scoped.filter((it) => it.kind === 'dataset').length;

  return (
    <div class="th-view not-content" data-theme={node.tier === 'theme' ? node.slug : node.theme ?? undefined} style={chipStyle(node.slug)}>
      <nav class="th-crumbs">
        <a href={`${BASE.replace(/\/$/, '')}/topics/`}>All themes</a>
        {parentTheme && <>{' / '}<a href={topicHref(BASE, parentTheme.slug)}>{parentTheme.label}</a></>}
      </nav>
      <h2 class="th-title caail-display">{node.label}</h2>
      {node.tier === 'theme' && <LeadFull slug={node.slug} />}
      {!narrowed && <CountPills c={node.counts} />}
      <HubFilterBar
        base={BASE}
        path="topics"
        active={{ tier: sec.tier, band: sec.band }}
        count={scoped.length}
        noun="items in this topic"
      />

      {node.tier === 'theme' && node.tags.length > 0 && (
        <ul class="th-subtags">
          {node.tags.map((s) => {
            const tag = bySlug.get(s)!;
            return <li><a class="th-subtag" href={topicHref(BASE, s)}>{tag.label} <span class="th-subcount">{tag.counts.total}</span></a></li>;
          })}
        </ul>
      )}

      {TOPIC_CONTENT_TYPES.map(({ type, heading }) => {
        const group = scoped.filter((it) => it.kind === type);
        if (group.length === 0) return null;
        return (
          <section class="th-group">
            <h3 class="th-group-h">{heading} <span class="th-group-n">{group.length}</span></h3>
            <ul class="th-items">
              {group.map((it) => (
                <li>
                  <a class="th-item" href={it.url} target={it.url.startsWith('http') ? '_blank' : undefined} rel={it.url.startsWith('http') ? 'noopener noreferrer' : undefined}>{it.label}</a>
                  {it.supersededBy && <EditionNote current={it.supersededBy} />}
                </li>
              ))}
            </ul>
          </section>
        );
      })}

      {inventoryRows > 0 && (
        <p class="th-datasets">
          {inventoryRows} more tagged dataset row{inventoryRows === 1 ? '' : 's'} in the species inventories. Browse them under{' '}
          <a href={`${BASE.replace(/\/$/, '')}/datasets/`}>Datasets</a>.
        </p>
      )}
    </div>
  );
}

export default function TopicHub() {
  const [sel, setSel] = useState<string | null>(null);
  const [sec, setSec] = useState<Secondary>({ t: null, tier: null, band: null });
  useEffect(() => {
    const parsed = readSecondary(location.search);
    if (parsed.t) setSel(parsed.t);
    setSec(parsed);
  }, []);
  const node = sel ? bySlug.get(sel) ?? null : null;
  return node ? <TopicView node={node} sec={sec} /> : <ThemeIndex />;
}
