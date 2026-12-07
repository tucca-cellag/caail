/** @jsxImportSource preact */
/**
 * CitationHub — the /citations/ cross-content hub (mirrors LicenseHub). A banded index by
 * OpenAlex `cited_by_count` (1,000+ / 100–999 / 10–99 / under 10) → a per-band list of
 * every Paper, Software, Database, and Dataset entry with a citation count, param-routed
 * via `?band=`. Unlike the license hub, papers ARE included (they're the richest source).
 * Reads papers.json + catalog.json + datasets.json directly (client-side grouping), so no
 * extra build artifact. Items with no count (no DOI, or a DOI OpenAlex doesn't index) are
 * omitted — a missing count is "not indexed", not a citation level. The items, each
 * band's list and the index-card counts come from lib/hub-lists.ts.
 *
 * A coarse popularity signal, NOT a quality measure — verify significance at the source.
 */
import '../styles/citation-hub.css';
import { useEffect, useState } from 'preact/hooks';
import { CITATION_BANDS as BANDS, BAND_META, type CitationBand } from '../lib/citation-bands';
import HubFilterBar from './HubFilterBar';
import { readSecondary, type Secondary } from '../lib/hub-filters';
import { bandCounts, bandList, citationItems, NO_SECONDARY, type CitationItem } from '../lib/hub-lists';
import papers from '../content/data/papers.json';
import catalog from '../content/data/catalog.json';
import datasets from '../content/data/datasets.json';

const BASE = import.meta.env.BASE_URL;
const hub = (band: Band) => `${BASE.replace(/\/$/, '')}/citations/?band=${band}`;

/** Band definitions live in ../lib/citation-bands so the dashboard panel counts
 *  (metrics.ts) and this hub can't drift apart. */
type Band = CitationBand;

type Kind = CitationItem['kind'];

const KIND_LABEL: Record<Kind, string> = { paper: 'Papers', software: 'Software', database: 'Databases', dataset: 'Datasets' };
const items: CitationItem[] = citationItems(papers, catalog, datasets, BASE);
// The index applies no topic or tier filter, so each card counts its band's whole view.
const indexCounts = bandCounts(items, NO_SECONDARY);

function BandIndex() {
  const total = items.length;
  return (
    <div class="ch-index not-content">
      <p class="ch-disclaimer">
        Citation counts are OpenAlex <code>cited_by_count</code> values, a coarse <strong>popularity</strong>
        {' '}signal, <strong>not</strong> a measure of quality or significance. Counts move over time; confirm at the source.
      </p>
      <p class="ch-disclaimer">
        A <span class="ch-agg" aria-hidden="true">∑</span> marks a versioned resource whose count is
        {' '}<strong>summed across all its release papers</strong> (e.g. STRING's 2003–2023 papers), rather than a
        {' '}single publication; its link opens the whole set on OpenAlex.
      </p>
      <ul class="ch-band-grid">
        {BANDS.map((b) => (
          <li class="ch-band-card" data-band={b}>
            <a class="ch-band-link" href={hub(b)}>{BAND_META[b].label}</a>
            <div class="ch-total">{indexCounts.get(b) ?? 0} of {total} resources</div>
            <p class="ch-blurb">{BAND_META[b].blurb}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BandView({ band, sec }: { band: Band; sec: Secondary }) {
  const scoped = bandList(items, band, sec);
  const kinds: Kind[] = ['paper', 'software', 'database', 'dataset'];
  return (
    <div class="ch-view not-content" data-band={band}>
      <nav class="ch-crumbs"><a href={`${BASE.replace(/\/$/, '')}/citations/`}>All bands</a></nav>
      <h2 class="ch-title caail-display">{BAND_META[band].label}</h2>
      <p class="ch-blurb">{BAND_META[band].blurb}</p>
      <HubFilterBar
        base={BASE}
        path="citations"
        active={{ t: sec.t, tier: sec.tier }}
        count={scoped.length}
        noun="resources in this band"
      />
      {scoped.length === 0 ? (
        <p class="ch-empty">No resources in this band yet.</p>
      ) : (
        kinds.map((kind) => {
          const group = scoped.filter((it) => it.kind === kind);
          if (group.length === 0) return null;
          return (
            <section class="ch-group">
              <h3 class="ch-group-h">{KIND_LABEL[kind]} <span class="ch-group-n">{group.length}</span></h3>
              <ul class="ch-items">
                {group.map((it) => (
                  <li>
                    <a class="ch-item" href={it.url} target={it.url.startsWith('http') ? '_blank' : undefined} rel={it.url.startsWith('http') ? 'noopener noreferrer' : undefined}>
                      <span class="ch-label">{it.label}</span>
                      <span
                        class="ch-count"
                        title={it.sources > 1
                          ? `${it.count.toLocaleString()} citations summed across ${it.sources} release papers (OpenAlex)`
                          : `${it.count.toLocaleString()} citations (OpenAlex)`}
                      >
                        {it.count.toLocaleString()}
                        {it.sources > 1 ? <span class="ch-agg" aria-hidden="true"> ∑</span> : null}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}

export default function CitationHub() {
  const [sel, setSel] = useState<Band | null>(null);
  const [sec, setSec] = useState<Secondary>({ t: null, tier: null, band: null });
  useEffect(() => {
    const parsed = readSecondary(location.search);
    if (parsed.band) setSel(parsed.band);
    setSec(parsed);
  }, []);
  return sel ? <BandView band={sel} sec={sec} /> : <BandIndex />;
}
