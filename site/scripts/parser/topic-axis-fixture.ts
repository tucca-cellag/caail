/**
 * topic-axis-fixture.ts — a small NDJSON corpus for the topic-axis tests, written to a
 * fresh temporary directory so the builders read it instead of the committed corpus.
 *
 * It holds one theme with one fine tag, one paper, and a two-edition field-report series
 * whose editions are tagged differently (the older at theme level, the current with the
 * fine tag), so a test can follow a report's `item_topics` row to every place the topic
 * axis surfaces it. The committed corpus cannot serve that purpose: which reports carry
 * which tags is curation, and a test pinned to it reddens on an unrelated retag.
 *
 * `extraItems` and `extraItemTopics` append rows for the guard tests: a tag on a report the
 * site does not hold, a tag whose id names no content type, an item type the axis lacks.
 *
 * Each call makes a new directory, and every directory made is recorded until
 * `removeTopicAxisFixtures` deletes it. A test file that writes fixtures calls that in
 * `afterEach`, so a run leaves nothing in the system's temporary directory.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The fixture's ids and slugs, named once for the assertions that follow them. */
export const FX = {
  theme: 'fx-theme',
  themeLabel: 'Fixture Theme',
  tag: 'fx-tag',
  tagLabel: 'Fixture Tag',
  paper: 'paper:1',
  superseded: 'report:fx-survey-2024',
  current: 'report:fx-survey-2026',
} as const;

interface ItemRow { id: string; type: string; slug: string }
interface ItemTopicRow { item_id: string; topic_id: string }

/** The fixture directories written and not yet removed. */
const written = new Set<string>();

/** Delete every fixture directory written so far. Safe to call when there is none. */
export function removeTopicAxisFixtures(): void {
  for (const dir of written) {
    rmSync(dir, { recursive: true, force: true });
    written.delete(dir);
  }
}

export function writeTopicAxisFixture(
  opts: { extraItems?: ItemRow[]; extraItemTopics?: ItemTopicRow[] } = {},
): string {
  const dir = mkdtempSync(join(tmpdir(), 'caail-topic-axis-'));
  written.add(dir);
  const write = (name: string, rows: object[]) =>
    writeFileSync(join(dir, `${name}.ndjson`), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

  write('topics', [
    { item_id: `topic:${FX.theme}`, slug: FX.theme, label: FX.themeLabel, tier: 'theme', theme_slug: null, area_key: null },
    { item_id: `topic:${FX.tag}`, slug: FX.tag, label: FX.tagLabel, tier: 'tag', theme_slug: FX.theme, area_key: null },
  ]);
  write('items', [
    { id: FX.paper, type: 'paper', slug: '1' },
    { id: FX.superseded, type: 'report', slug: FX.superseded.slice('report:'.length) },
    { id: FX.current, type: 'report', slug: FX.current.slice('report:'.length) },
    { id: `topic:${FX.theme}`, type: 'topic', slug: FX.theme },
    { id: `topic:${FX.tag}`, type: 'topic', slug: FX.tag },
    ...(opts.extraItems ?? []),
  ]);
  write('item_topics', [
    { item_id: FX.paper, topic_id: `topic:${FX.theme}` },
    { item_id: FX.superseded, topic_id: `topic:${FX.theme}` },
    { item_id: FX.current, topic_id: `topic:${FX.tag}` },
    ...(opts.extraItemTopics ?? []),
  ]);
  write('reports', [
    {
      item_id: FX.superseded, title: 'Fixture Survey 2024', url: 'https://example.org/survey-2024',
      series_slug: 'fx-survey', edition_label: '2024', edition_sort: '2024',
      heading_md: '', body_md: '', ordinal: 0,
    },
    {
      item_id: FX.current, title: 'Fixture Survey 2026', url: null,
      series_slug: 'fx-survey', edition_label: '2026', edition_sort: '2026',
      heading_md: '', body_md: '', ordinal: 1,
    },
  ]);
  return dir;
}
