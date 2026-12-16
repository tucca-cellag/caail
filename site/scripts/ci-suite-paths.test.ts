/**
 * ci-suite-paths.test.ts: reading the two lists test.yml runs its suites on.
 *
 * Every fixture workflow is built here as text. The last case reads the real test.yml, so a
 * move of either list fails here, and in the two tests that ask whether a file reaches the
 * suites, rather than leaving them reading nothing.
 */

import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';

import { readSuitePathLists, testWorkflowSuitePaths } from './ci-suite-paths.js';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const PUSH = `on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  push:
    branches: [main]
    paths:
      # a note on site
      - site/**
      - '*.md'
`;
const CHANGES_JOB = `jobs:
  changes:
    runs-on: ubuntu-latest
    steps:
      - name: Match
        env:
          EVENT: pull_request
          SUITE_PATHS: |
            site/**
            *.md
        run: 'true'
`;
const OTHER_JOB = `  test:
    runs-on: ubuntu-latest
    steps:
      - run: 'true'
`;
// A job key with nothing under it. YAML parses the body to null, not to an empty mapping.
const EMPTY_JOB = `  prepare:
`;

describe('readSuitePathLists', () => {
  it('reads on.push.paths and the changes job list, one pattern per line', () => {
    expect(readSuitePathLists(PUSH + CHANGES_JOB + OTHER_JOB)).toEqual({
      push: ['site/**', '*.md'],
      pullRequest: ['site/**', '*.md'],
    });
  });

  it('reads past a job key with no body, which YAML parses to null', () => {
    expect(readSuitePathLists(PUSH + CHANGES_JOB + EMPTY_JOB + OTHER_JOB)).toEqual({
      push: ['site/**', '*.md'],
      pullRequest: ['site/**', '*.md'],
    });
  });

  it('refuses a workflow with no changes job list', () => {
    expect(() => readSuitePathLists(PUSH + 'jobs:\n' + OTHER_JOB)).toThrow(/no step sets SUITE_PATHS/);
  });

  it('refuses a workflow with two changes job lists', () => {
    const second = `  again:
    runs-on: ubuntu-latest
    steps:
      - env:
          SUITE_PATHS: |
            site/**
        run: 'true'
`;
    expect(() => readSuitePathLists(PUSH + CHANGES_JOB + second)).toThrow(/2 steps set SUITE_PATHS/);
  });

  it('refuses a pull_request trigger that filters on paths itself', () => {
    const filtered = PUSH.replace(
      '    types: [opened, synchronize, reopened, ready_for_review]\n',
      '    paths:\n      - site/**\n',
    );
    expect(() => readSuitePathLists(filtered + CHANGES_JOB)).toThrow(/pull_request trigger filters on paths/);
  });

  it('refuses a pull_request trigger that ignores paths itself', () => {
    const ignoring = PUSH.replace(
      '    types: [opened, synchronize, reopened, ready_for_review]\n',
      '    paths-ignore:\n      - docs/**\n',
    );
    expect(() => readSuitePathLists(ignoring + CHANGES_JOB)).toThrow(/pull_request trigger filters on paths-ignore/);
  });

  it('refuses a workflow with no on.push.paths', () => {
    const unfiltered = PUSH.replace(/    paths:\n(?: {6}.*\n)+/, '');
    expect(() => readSuitePathLists(unfiltered + CHANGES_JOB)).toThrow(/no on\.push\.paths/);
  });
});

describe('testWorkflowSuitePaths', () => {
  it("reads test.yml's two lists, neither of them empty", () => {
    const lists = testWorkflowSuitePaths(REPO_ROOT);
    expect(lists.push.length).toBeGreaterThan(0);
    expect(lists.pullRequest.length).toBeGreaterThan(0);
  });
});
