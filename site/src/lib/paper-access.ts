/**
 * paper-access.ts: whether a reference's text is free to read, and whether its license
 * lets you reuse it.
 *
 * These are different rights, and the gap between them is why this exists: many works are
 * free to read under no license at all. `isOa` and `license` come from OpenAlex and are
 * folded onto every reference at parse. This puts the pair into one group, for the
 * By the Numbers panel (counted in metrics.ts) and the Licenses hub.
 *
 * A coarse signal about the best open copy OpenAlex knows of, not verified terms.
 */
import { licenseTier } from './licenses.ts';

export type PaperAccess = 'reusable' | 'limited' | 'unclear' | 'closed' | 'unrecorded';

/** Every group, in display order: the three that are free to read come first. */
export const PAPER_ACCESS: readonly PaperAccess[] = ['reusable', 'limited', 'unclear', 'closed', 'unrecorded'];

export interface PaperAccessMeta {
  label: string;
  /** One line for a tooltip. */
  blurb: string;
  freeToRead: boolean;
}

export const PAPER_ACCESS_META: Record<PaperAccess, PaperAccessMeta> = {
  reusable: {
    label: 'License allows reuse',
    blurb: 'Free to read, under a permissive or share-alike license such as CC BY or CC BY-SA.',
    freeToRead: true,
  },
  limited: {
    label: 'License limits reuse',
    blurb: 'Free to read, under a license that rules out commercial use, adaptations or both.',
    freeToRead: true,
  },
  unclear: {
    label: 'No clear license',
    blurb: 'Free to read, but with no license recorded, or one that does not say what it allows.',
    freeToRead: true,
  },
  closed: {
    label: 'Not free to read',
    blurb: 'OpenAlex knows of no open copy.',
    freeToRead: false,
  },
  unrecorded: {
    label: 'No OpenAlex record',
    blurb: 'OpenAlex has no record of it here, so whether it is free to read is not known.',
    freeToRead: false,
  },
};

/** The one group a reference falls in. */
export function paperAccess(ref: { license: string | null; isOa: boolean | null }): PaperAccess {
  if (ref.isOa === null) return 'unrecorded';
  if (!ref.isOa) return 'closed';
  const tier = licenseTier(ref.license);
  if (tier === 'unknown') return 'unclear';
  return tier === 'restricted' ? 'limited' : 'reusable';
}
