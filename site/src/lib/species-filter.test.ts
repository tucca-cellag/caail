/** species-filter.test.ts: what the species control offers, shows, and reads from and writes to the address. */
import { describe, expect, it } from 'vitest';

import { parseSpecies, searchWithSpecies, showsSpecies, speciesFromSearch, speciesLabel, speciesOptions, SPECIES_SEPARATOR } from './species-filter';

const MAMMALS = [['cow'], ['pig'], ['cow'], ['goat']];
const FISH = [['fish', 'atlantic salmon'], ['fish'], ['fish', 'zebrafish'], ['fish', 'atlantic salmon']];

describe('speciesOptions', () => {
  it('offers each species with its row count, alphabetically', () => {
    expect(speciesOptions(MAMMALS)).toEqual([
      { value: 'cow', label: 'Cow', count: 2 },
      { value: 'goat', label: 'Goat', count: 1 },
      { value: 'pig', label: 'Pig', count: 1 },
    ]);
  });
  it('leaves out the group every row names, which would filter nothing', () => {
    expect(speciesOptions(FISH).map((o) => [o.value, o.count])).toEqual([['atlantic salmon', 2], ['zebrafish', 1]]);
  });
  it('counts a row once when it names a species twice', () => {
    expect(speciesOptions([['cow', 'cow'], ['pig']])[0]).toEqual({ value: 'cow', label: 'Cow', count: 1 });
  });
  it('offers nothing where every value is on every row', () => {
    expect(speciesOptions([['cow'], ['cow']])).toEqual([]);
    expect(speciesOptions([[], []])).toEqual([]);
    expect(speciesOptions([])).toEqual([]);
  });
  // Round 10 of the review: one value left was dropped as "the same choice as none", which is true only of a value on
  // every row, and those were already left out; a page with one other species lost the filter its links name.
  it('offers the one value left when it is not on every row', () => {
    expect(speciesOptions([['fish'], ['fish', 'zebrafish']])).toEqual([{ value: 'zebrafish', label: 'Zebrafish', count: 1 }]);
  });
});

describe('the address', () => {
  const options = speciesOptions(MAMMALS);
  it('picks the species it names', () => {
    expect(speciesFromSearch('?species=pig', options)).toBe('pig');
    expect(speciesFromSearch('?item=ds%3Agse1&species=cow', options)).toBe('cow');
    expect(speciesFromSearch('?species=%20Cow', options)).toBe('cow');
    expect(speciesFromSearch('?species=atlantic+salmon', speciesOptions(FISH))).toBe('atlantic salmon');
  });
  it('shows every row when it names none, or one the page does not hold', () => {
    for (const search of ['', '?item=x', '?species=', '?species=chicken', '?species=fish', '?species=__proto__']) {
      expect(speciesFromSearch(search, options), search).toBe('');
    }
    expect(speciesFromSearch('?species=fish', speciesOptions(FISH))).toBe('');
  });
  it('takes the chosen species, or drops it for all, keeping every other parameter', () => {
    expect(searchWithSpecies('', 'cow')).toBe('?species=cow');
    expect(searchWithSpecies('?item=x&species=pig', 'cow')).toBe('?item=x&species=cow');
    expect(searchWithSpecies('?item=x&species=pig', '')).toBe('?item=x');
    expect(searchWithSpecies('?species=pig', '')).toBe('');
    expect(speciesFromSearch(searchWithSpecies('', 'atlantic salmon'), speciesOptions(FISH))).toBe('atlantic salmon');
  });
});

describe('a row', () => {
  it('shows for its own species and for all, and not for another', () => {
    expect(showsSpecies(['fish', 'zebrafish'], 'zebrafish')).toBe(true);
    expect(showsSpecies(['fish', 'zebrafish'], '')).toBe(true);
    expect(showsSpecies(['fish', 'zebrafish'], 'atlantic salmon')).toBe(false);
    expect(showsSpecies([], 'cow')).toBe(false);
  });
  it('carries its species through the attribute', () => {
    const species = ['fish', 'atlantic salmon', 'orange-spotted grouper'];
    expect(parseSpecies(species.join(SPECIES_SEPARATOR))).toEqual(species);
    for (const none of ['', null, undefined]) expect(parseSpecies(none)).toEqual([]);
  });
});

it('labels a key as a reader sees it', () => {
  expect(speciesLabel('atlantic salmon')).toBe('Atlantic salmon');
});
