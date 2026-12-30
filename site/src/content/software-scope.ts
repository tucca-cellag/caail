/**
 * What the Software list holds, in the words every description of it uses.
 *
 * Site code imports this. A Markdown file that states it cannot, so
 * `software-scope.test.ts` holds those lines to it, and sweeps the repository
 * outside the curated prose for text calling the list open-source only. Pure: no
 * imports, safe for the parser and `astro.config.mjs`.
 */
export const SOFTWARE_LICENSING = 'open-source and proprietary';
