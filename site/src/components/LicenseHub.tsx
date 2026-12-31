/** @jsxImportSource preact */
/**
 * LicenseHub — the /licenses/ cross-content hub (mirrors TopicHub). A 4-tier index
 * (permissive / copyleft / restricted / unknown) → a per-tier list of every Software,
 * Databases, and Dataset entry and every paper at that tier, param-routed via `?tier=`. The
 * card corner badges link here. Reads catalog.json, datasets.json and papers.json directly
 * (client-side grouping), so no extra build artifact. Papers are counted apart from the
 * rest; lib/hub-lists.ts says why, and holds the items, each tier's list and the counts.
 *
 * License tiers are a coarse TRIAGE signal, not verified terms — verify at the source.
 */
import '../styles/license-hub.css';
import { useEffect, useState } from 'preact/hooks';
import catalog from '../content/data/catalog.json';
import datasets from '../content/data/datasets.json';
import papersData from '../content/data/papers.json';
import { LICENSE_TIERS, TIER_META, type LicenseTier } from '../lib/licenses';
import HubFilterBar from './HubFilterBar';
import { readSecondary, type Secondary } from '../lib/hub-filters';
import { licenseItems, licensePapers, NO_SECONDARY, tierCounts, tierList, type LicenseItem } from '../lib/hub-lists';

const BASE = import.meta.env.BASE_URL;
const hub = (tier: LicenseTier) => `${BASE.replace(/\/$/, '')}/licenses/?tier=${tier}`;

type Item = LicenseItem;

const items: Item[] = licenseItems(catalog, datasets, BASE);
const papers: Item[] = licensePapers(papersData, BASE);

const KINDS: Item['kind'][] = ['software', 'database', 'dataset', 'paper'];
const KIND_LABEL: Record<Item['kind'], string> = {
  software: 'Software',
  database: 'Databases',
  dataset: 'Datasets',
  paper: 'Papers',
};
// The index applies no topic or band filter, so each card counts its tier's whole view.
const indexCounts = tierCounts(items, NO_SECONDARY);
const paperCounts = tierCounts(papers, NO_SECONDARY);

function TierIndex() {
  return (
    <div class="lh-index not-content">
      <p class="lh-disclaimer">
        A coarse triage signal (auto-detected or curator-supplied), <strong>not</strong> verified terms. Always
        confirm the license at the source before relying on it, especially for commercial use.
      </p>
      <ul class="lh-tier-grid">
        {LICENSE_TIERS.map((t) => (
          <li class="lh-tier-card" data-tier={t}>
            <a class="lh-tier-link" href={hub(t)}>{TIER_META[t].label}</a>
            <div class="lh-total">
              <div>{indexCounts.get(t) ?? 0} resources</div>
              <div>{paperCounts.get(t) ?? 0} papers</div>
            </div>
            <p class="lh-blurb">{TIER_META[t].blurb}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TierView({ tier, sec }: { tier: LicenseTier; sec: Secondary }) {
  const resources = tierList(items, tier, sec);
  const tierPapers = tierList(papers, tier, sec);
  const scoped = [...resources, ...tierPapers];
  return (
    <div class="lh-view not-content" data-tier={tier}>
      <nav class="lh-crumbs"><a href={`${BASE.replace(/\/$/, '')}/licenses/`}>All tiers</a></nav>
      <h2 class="lh-title caail-display">{TIER_META[tier].label}</h2>
      <p class="lh-blurb">{TIER_META[tier].blurb}</p>
      <HubFilterBar
        base={BASE}
        path="licenses"
        active={{ t: sec.t, band: sec.band }}
        count={resources.length}
        noun={`resources and ${tierPapers.length} papers at this tier`}
        none={scoped.length === 0}
      />
      {scoped.length === 0 ? (
        <p class="lh-empty">No resources or papers at this tier.</p>
      ) : (
        KINDS.map((kind) => {
          const group = scoped.filter((it) => it.kind === kind);
          if (group.length === 0) return null;
          return (
            <section class="lh-group">
              <h3 class="lh-group-h">{KIND_LABEL[kind]} <span class="lh-group-n">{group.length}</span></h3>
              {kind === 'paper' && (
                <p class="lh-group-note">
                  By the license OpenAlex records for the best open copy of each. A paper that is free to
                  read is not always free to reuse.
                </p>
              )}
              <ul class="lh-items">
                {group.map((it) => (
                  <li>
                    <a class="lh-item" href={it.url} target={it.url.startsWith('http') ? '_blank' : undefined} rel={it.url.startsWith('http') ? 'noopener noreferrer' : undefined}>
                      {it.label}
                      {it.license && <span class="lh-lic">{it.license}</span>}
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

export default function LicenseHub() {
  const [sel, setSel] = useState<LicenseTier | null>(null);
  const [sec, setSec] = useState<Secondary>({ t: null, tier: null, band: null });
  useEffect(() => {
    const parsed = readSecondary(location.search);
    if (parsed.tier) setSel(parsed.tier);
    setSec(parsed);
  }, []);
  return sel ? <TierView tier={sel} sec={sec} /> : <TierIndex />;
}
