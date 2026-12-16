/** The old dataset routes the class pages replaced: see src/lib/dataset-redirects.ts. */
import type { APIRoute, GetStaticPaths } from 'astro';

import { SITE_BASE, SITE_ORIGIN } from '../../../content/site-config';
import { DATASET_REDIRECTS, redirectDocument } from '../../../lib/dataset-redirects';

export const getStaticPaths: GetStaticPaths = () => Object.keys(DATASET_REDIRECTS).map((old) => ({ params: { old } }));

export const GET: APIRoute = ({ params }) =>
  new Response(redirectDocument(DATASET_REDIRECTS[params.old!]!, SITE_BASE, SITE_ORIGIN), {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
