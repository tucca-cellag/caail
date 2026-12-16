/**
 * ci-suite-paths.ts: the paths test.yml runs its suites on, read from the workflow itself.
 *
 * test.yml holds them twice. `on.push.paths` is what GitHub matches on a push to main. On a
 * pull request the workflow always starts, since its gate job is a required check on main,
 * and its changes job decides whether the suites run by matching the change against
 * `SUITE_PATHS`: the same patterns, one per line and nothing else. `check-ci-paths.py` (run
 * in guards.yml) fails when the two lists differ. A test asking whether an edit to some file
 * reaches the suites reads both, so a file dropped from either side fails there too.
 *
 * Each reader refuses a workflow it cannot read the way it expects, rather than returning an
 * empty list that every `toContain` would then fail for the wrong reason, or a list from a
 * pull_request filter that no longer decides anything.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface SuitePathLists {
  /** `on.push.paths`, matched by GitHub on a push to main. */
  push: string[];
  /** The changes job's `SUITE_PATHS`, matched by that job on a pull request. */
  pullRequest: string[];
}

interface Workflow {
  on?: Record<string, { paths?: unknown; 'paths-ignore'?: unknown } | null>;
  jobs?: Record<string, { steps?: Array<{ env?: Record<string, unknown> }> } | null>;
}

/** The two lists in a test.yml-shaped workflow's text. */
export function readSuitePathLists(text: string): SuitePathLists {
  const workflow = parseYaml(text) as Workflow;
  const push = workflow.on?.push?.paths;
  if (!Array.isArray(push) || push.length === 0) {
    throw new Error('ci-suite-paths: no on.push.paths list to read');
  }
  for (const key of ['paths', 'paths-ignore'] as const) {
    if (workflow.on?.pull_request?.[key] !== undefined) {
      throw new Error(
        `ci-suite-paths: the pull_request trigger filters on ${key}, so SUITE_PATHS no longer ` +
          'decides what a pull request runs',
      );
    }
  }
  const lists = Object.values(workflow.jobs ?? {})
    .flatMap((job) => job?.steps ?? [])
    .map((step) => step.env?.SUITE_PATHS)
    .filter((value) => value !== undefined);
  if (lists.length !== 1) {
    throw new Error(
      lists.length === 0
        ? 'ci-suite-paths: no step sets SUITE_PATHS'
        : `ci-suite-paths: ${lists.length} steps set SUITE_PATHS, so which one decides is unclear`,
    );
  }
  const [list] = lists;
  if (typeof list !== 'string') throw new Error('ci-suite-paths: SUITE_PATHS is not a block of text');
  return {
    push: push.map(String),
    pullRequest: list.split('\n').filter((line) => line !== ''),
  };
}

/** The two lists in the repository's own test.yml. */
export function testWorkflowSuitePaths(repoRoot: string): SuitePathLists {
  return readSuitePathLists(readFileSync(join(repoRoot, '.github', 'workflows', 'test.yml'), 'utf-8'));
}
