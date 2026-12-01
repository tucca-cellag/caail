/** @jsxImportSource preact */
import '../styles/topic-hub.css';
import { useEffect, useState } from 'preact/hooks';
import topicsData from '../content/data/topics.json';
import catalog from '../content/data/catalog.json';
import papers from '../content/data/papers.json';
import datasets from '../content/data/datasets.json';
import reports from '../content/data/reports.json';
import { topicHref } from '../lib/topic-chips';
import { reportHubItems, type ReportRecord } from '../lib/report-groups';
import { TOPIC_CONTENT_TYPES, type TopicCounts } from '../lib/topic-types';
import HubFilterBar from './HubFilterBar';
import { readSecondary, type Secondary } from '../lib/hub-filters';
import {
  topicCounts,
  topicInventoryRows,
  topicItems,
  topicList,
  topicNarrowed,
  topicViewHref,
  type TopicNode,
} from '../lib/hub-lists';
import { chipStyle } from '../lib/theme-colors';
import { curatorFor, LEAD_GUARANTEE, LEAD_ASK, LEAD_CV_ASK, leadCoverageLine } from '../lib/topic-curators';
import { COMMUNITY_PATH } from '../lib/community';
import { CONTACT_EMAIL } from '../lib/report';

type Node = TopicNode;

const themes = topicsData.themes as Node[];
const tags = topicsData.tags as Node[];
const bySlug = new Map<string, Node>([...themes, ...tags].map((n) => [n.slug, n]));
const BASE = import.meta.env.BASE_URL;

// Unified, clickable content items, one list across every content type on the topic axis.
// What each type contributes, and why a report links to its own card, is documented on
// `topicItems` (lib/hub-lists.ts), which also holds each view's list and the counts.
const items = topicItems(
  papers,
  catalog,
  datasets,
  reportHubItems(reports.reports as unknown as ReportRecord[], BASE),
  BASE,
);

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
            {/* The parser's tally, the same source as the pills below it. hub-lists.test.ts
                holds it equal to what the theme's view lists. */}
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
  const narrowed = topicNarrowed(sec);
  const scoped = topicList(items, node, sec);
  const parentTheme = node.tier === 'tag' && node.theme ? bySlug.get(node.theme) : null;
  // 0 while a tier or band filter is on: see topicInventoryRows for why.
  const inventoryRows = topicInventoryRows(items, node, sec);
  // Each sub-tag's count follows the active tier and band filters, and its link keeps them,
  // so the number is what the link opens.
  const subtags = node.tags.map((s) => bySlug.get(s)!);
  const subtagCounts = topicCounts(items, subtags, sec);

  return (
    <div class="th-view not-content" data-theme={node.tier === 'theme' ? node.slug : node.theme ?? undefined} style={chipStyle(node.slug)}>
      <nav class="th-crumbs">
        <a href={`${BASE.replace(/\/$/, '')}/topics/`}>All themes</a>
        {/* The parent theme keeps the active tier and band, like the sub-tag links; "All themes"
            goes to the index, which applies neither. */}
        {parentTheme && <>{' / '}<a href={topicViewHref(BASE, parentTheme.slug, sec)}>{parentTheme.label}</a></>}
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
          {subtags.map((tag) => (
            <li><a class="th-subtag" href={topicViewHref(BASE, tag.slug, sec)}>{tag.label} <span class="th-subcount">{subtagCounts.get(tag.slug) ?? 0}</span></a></li>
          ))}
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
          {inventoryRows} more tagged dataset row{inventoryRows === 1 ? '' : 's'} in the data inventories of the class pages. Browse them from{' '}
          <a href={`${BASE.replace(/\/$/, '')}/datasets/readme/`}>Datasets</a>.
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
