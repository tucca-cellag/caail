/**
 * species-filter.ts: the species filter on a class page's data inventory
 * (tucca-cellag/caail-planning#907).
 *
 * A class page (Mammals) holds several species, so its inventory table gets a "Species" control.
 * The remark transform `inventory-species.ts` puts each row's recorded `species` on its `<tr>`, and
 * `DataTableViews.astro` reads those to build the control and hide rows and their cloned cards. This
 * module holds the parts of that with no DOM in them, so they are tested directly, and the one name
 * of the query parameter, which the redirects from the old species pages and the dashboard also use.
 */

/** The query parameter holding the chosen species' key: `/datasets/mammals/?species=cow`. */
export const SPECIES_PARAM = 'species';

/** The `<tr>` attribute carrying a row's species keys, joined by `SPECIES_SEPARATOR`. */
export const SPECIES_ATTRIBUTE = 'data-species';

/** A key is lowercase words, spaces and hyphens, so this never appears in one. */
export const SPECIES_SEPARATOR = '|';

/** A vocabulary key as a reader sees it: "atlantic salmon" is "Atlantic salmon". */
export const speciesLabel = (key: string): string => key.charAt(0).toUpperCase() + key.slice(1);

/** The species keys an attribute's value holds; none for a missing or empty one. */
export const parseSpecies = (value: string | null | undefined): string[] =>
  (value ?? '').split(SPECIES_SEPARATOR).filter((k) => k !== '');

export interface SpeciesOption {
  value: string;
  label: string;
  /** how many rows name it */
  count: number;
}

/**
 * The species a table can be filtered by, alphabetically. A value every row names (the group on Fish)
 * is left out, since choosing it would change nothing, and the whole control with it when no value is
 * left. One value left is still a choice: it is on some rows only.
 */
export function speciesOptions(rows: readonly (readonly string[])[]): SpeciesOption[] {
  const count = new Map<string, number>();
  for (const row of rows) for (const key of new Set(row)) count.set(key, (count.get(key) ?? 0) + 1);
  const options = [...count]
    .filter(([, n]) => n < rows.length)
    .map(([value, n]) => ({ value, label: speciesLabel(value), count: n }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en'));
  return options;
}

/**
 * The species a page's address asks for, or `''` for all of them: none named, or one this page has no
 * row for, so a stale or mistyped link shows every row rather than an empty table.
 */
export function speciesFromSearch(search: string, options: readonly SpeciesOption[]): string {
  const asked = (new URLSearchParams(search).get(SPECIES_PARAM) ?? '').trim().toLowerCase();
  return options.some((o) => o.value === asked) ? asked : '';
}

/** A page's address query with the species set, or removed for `''`, and every other parameter kept. */
export function searchWithSpecies(search: string, species: string): string {
  const params = new URLSearchParams(search);
  if (species) params.set(SPECIES_PARAM, species);
  else params.delete(SPECIES_PARAM);
  const text = params.toString();
  return text ? `?${text}` : '';
}

/** Whether a row shows while `chosen` is picked (`''` is all). */
export const showsSpecies = (row: readonly string[], chosen: string): boolean => chosen === '' || row.includes(chosen);
