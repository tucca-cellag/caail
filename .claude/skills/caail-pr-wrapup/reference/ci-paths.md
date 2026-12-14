# CI: what runs when

## Required checks on `main`

From cutover, a pull request merges into `main` only when these checks have passed. The maintainer sets
them in branch protection on GitHub, by the exact names below; nothing in this repository can read that
setting.

| Check name | Workflow | Job id |
| --- | --- | --- |
| `Catalog lint` | `lint-papers.yml` | `lint` |
| `Test gate` | `test.yml` | `gate` |

- `Catalog lint` runs the matrix and reference lint, `db:check`, `db:verify`, the DB and agent-API sync
  guards, the frozen-API check, and the new-item and stamp-order guards.
- `Test gate` passes when every suite the change needs passed (the Worker dry runs, vitest, and the
  Playwright and axe runs), or when the change needed none, and fails otherwise.

**Each of the two workflows must start on every pull request.** A required check whose workflow never
starts on a pull request stays pending, and the pull request cannot merge, which a path filter on
`pull_request` does to every pull request outside it. So `lint-papers.yml` carries no path filter at all,
and `test.yml` carries none on `pull_request`: its changes job decides whether the suites run, and the gate
reports one result either way.

**A required check must never be skippable.** GitHub counts a skipped job as passing a required check, so
a required job that its own `if:` could skip would pass a pull request nothing had checked. A required
job's `if:` is `always()` or nothing; whatever it should not pass on, it runs and fails on. The gate is
`always()`, so it reports however the jobs before it ended. On a draft, where the suites skip, it runs and
fails, saying the suites run once the pull request is ready for review: one short job, and a red mark that
blocks nothing a draft could do. Marking the draft ready starts `test.yml` again, and that run's gate
replaces the mark.

**The names are stable on purpose**, and each job carries a comment saying so: renaming one leaves the
required check waiting on a name nothing reports, which blocks every pull request until branch protection
changes to match. Neither job has a matrix, which would add its values to the name.

`check-ci-paths.py` (assertion 10) reads this table and fails when a listed job is missing or named
otherwise, has a matrix or an expression in its name, has an `if:` other than `always()`, has needs but
not every other job in its workflow among them, or sits in a workflow that does not start on every pull
request (no `pull_request` trigger, a `paths` or `paths-ignore` filter on it, or `types:` without opened,
synchronize and reopened). It also fails when another job anywhere reports the same name, when
`preflight` does not name the check, and when this table and the jobs whose comment calls their name a
required check do not name the same jobs. It cannot see branch protection: after a rename, the maintainer
changes the required check by hand.

## What runs when

**The workflows are the source of truth; the table below is a snapshot** (taken 2026-11-14) kept only
so step 4/6 expectations are legible without opening four YAML files. `preflight` computes its answer from the
`LINT_PAPERS_PATHS` / `TEST_PATHS` / `DOCS_PATHS` / `GUARDS_PATHS` lists in `ship-pr.sh`, which mirror the
YAML rather than being read from it. **Each is named for its workflow file** (`<stem uppercased, - to _>_PATHS`), and so is
its `matches_<stem>` wrapper — that coupling is what lets the check derive what to look for instead of
carrying its own list of workflows.

**Those lists are asserted against the YAML** by `check-ci-paths.py`, running in `guards.yml`. It also
checks that every pattern is a form `path_matches` can evaluate, that `pull_request` and `push` filters
agree **on the three workflows that have both** (`docs.yml` is push-only and exempt), and that canonical
content reaches both `test.yml` and `docs.yml`. So the predictors can no longer drift unnoticed, which
they did three times. Three more checks ride along that are not about paths. One is about watches: every
`gh` watch in `ship-pr.sh` goes through its `gh_watch` wrapper, held to a floor between refreshes, and
this skill's Markdown names no `gh` watch in its code at all, pointing at `ship-pr.sh watch-run` instead.
So a watch written into a reference page's code turns `guards.yml` red (the script's docstring says
why). The second keeps `--delete-branch` out of `ship-pr.sh` (`gotchas.md` says why). It parses nothing:
any line holding `--delete-branch` fails, and so does any line naming both `gh` and `merge` that holds a
short-flag word with a `d` in it, such as `-d` or `-md`. It errs red on purpose, so a false alarm is
fixed by putting the other command on its own line or rewording; a flag passed through an expansion such
as `"$@"`, or `gh` spelled through a variable, still gets past it.
The third fails if a workflow's `pull_request` trigger lists `types:`, since the gotchas row *Marking a
PR ready runs no CI* rests on none doing so.
**This prose table has no such guard** — if it disagrees with the YAML, the YAML
wins and the table is the bug.

| Workflow | Trigger | Paths (snapshot) |
| --- | --- | --- |
| `lint-papers.yml` (matrix ↔ ref lint + `db:check`/`db:verify` + sync guards) | **pull_request** + push to main | `Papers.md`, `Software.md`, `Databases.md`, `FieldReports.md`, `OtherResources.md`, `Datasets/**`, `CONTRIBUTING.md`, `CLAUDE.md`, `Taxonomy.md`, `site/scripts/parser/**`, `site/scripts/db/**`, `site/db/**`, `site/src/content/site-config.ts`, `site/public/api/**`, `site/public/setup.md`, `site/public/llms.txt`, `plugin/skills/**`, `skills/**`, `.claude/skills/matrix-classification-audit/**`, `.claude/skills/zotero-collection-scope/**`, `.claude/skills/papers-dataset-audit/**`, `plugin-contribute/**`, `.github/ISSUE_TEMPLATE/**`, `site/package.json` |
| `test.yml` (Worker config + vitest + Playwright/axe) | **pull_request** + push to main | `site/**`, `workers/**`, root `*.md`, `ResearchAreas/**`, `Methods/**`, `Datasets/**`, `Primers/**`, `.claude/hooks/**`, `.claude/settings.json`, the four `.claude/skills/matrix-classification-audit/` files in `TEST_PATHS` (`README.md`, `docling_sections.py`, `docling_sections.test.py`, `extract_matrix_corpus.py`), `.github/ISSUE_TEMPLATE/**`, `.github/workflows/test.yml`, `CITATION.cff`, `plugin-contribute/**`, `plugin/**`, `.claude-plugin/**`, `.gitignore`, `.worktreeinclude`, `.gitattributes`, `.env.example` |
| `guards.yml` (publish-provenance hook + CI-paths consistency) | **pull_request** + push to main | `.claude/hooks/**`, `.claude/scripts/lib/**`, `.claude/settings.json`, `.claude/skills/caail-pr-wrapup/**`, `.github/workflows/**` |
| `docs.yml` (build + Lighthouse + deploy) | **push to `main` only** | `site/**`, root `*.md`, `ResearchAreas/**`, `Methods/**`, `Datasets/**`, `Primers/**`, `.github/ISSUE_TEMPLATE/**` |

Consequences: `test.yml` runs on almost any `site/**` or root-`*.md` PR, so most PRs have at least the
`test` check. A change confined to `.claude/` **rules or agents** still has no PR checks, and that is
correct because there is nothing to run. **Skills split both ways**, so do not generalise
either direction: `skills/**`, `plugin/skills/**`, `.claude/skills/matrix-classification-audit/**`,
`.claude/skills/zotero-collection-scope/**` and `.claude/skills/papers-dataset-audit/**` are in
`lint-papers.yml` and `.claude/skills/caail-pr-wrapup/**` is in `guards.yml`, while the other two
`.claude/skills/*` directories (`caail-db-authoring`, `zotero-to-caail-sync`) are in no filter and
genuinely run nothing. `plugin-contribute/**` is in **both**
`lint-papers.yml` and `test.yml`, because `contribute-form.test.ts` reads its `SKILL.md` as input and
`pnpm parse` aborts when that skill and the issue templates disagree. `plugin/**` and `.claude-plugin/**`
are in `test.yml` too, because `plugin-counts.test.ts` and `site-config.test.ts` read the plugin
manifests and `plugin/skills/caail/SKILL.md`.

**The check-free list, which lives here and nowhere else** (`SKILL.md` step 4 points at it rather
than restating it, because the enumeration has already been wrong in both directions once each):
`.claude/` rules and agents, the two unfiltered `.claude/skills/*` directories named above, and
`.zenodo.json`. `LICENSE` is not check-free: `tufts-statements.test.ts` reads its copyright holder,
so it is in `test.yml`'s two path filters. None of the three plugin manifests is check-free: `plugin/**`,
`plugin-contribute/**` and `.claude-plugin/**` are filtered whole in `test.yml`, so everything under
them runs checks (`site-config.test.ts` reads all three manifests, and `plugin-counts.test.ts` reads
`plugin/.claude-plugin/plugin.json`).
**`.gitignore` is NOT check-free**, and was listed here as though it were. It and
`.worktreeinclude` (which this list never claimed) are both in `test.yml`'s two path filters and
in `ship-pr.sh`'s `TEST_PATHS`, so a `.gitignore`-only PR runs the full vitest and Playwright
suites. They earn that: `site/scripts/private-paths.test.ts` and `canonical-files.test.ts` both
assert against them and would otherwise be unreachable from CI on the one edit most likely to
break them. One entry is deliberately absent from that list rather than dormant in it: `docs/**` is still genuinely check-free, and is omitted only because the
directory no longer exists; recreate it and this list needs the entry back. On what `preflight` reads, see the lede above; on how current it
is, the paragraph after it, on `check-ci-paths.py`. Neither is restated here. When a check you expected is missing, open the workflow. `.claude/hooks/**` and
`.claude/settings.json` trigger **both** `test.yml` and `guards.yml`, because the two hooks are tested
in different places (`check-public-publish.test.py` in `guards.yml`, `block-generated-edits.py` via
`site/scripts/db/hook.test.ts` in the vitest suite). Editing this skill or **any** workflow triggers
`guards.yml` alone — deliberately, so a prose tweak here does not spend an Astro build, a Playwright
browser install and the axe suite.

**Two paths gaps were fixed on 2026-08-12 and the class is worth remembering**, since `'*.md'` is
ROOT-ONLY in GitHub Actions and every nested canonical directory has to be named: `Taxonomy.md` was in
neither `lint-papers.yml` filter, and `Primers/**` was missing from `docs.yml`, so a Primers-only change
linted, tested, merged and never reached a reader. Both failed silently and in the same direction: the
guard existed, the trigger did not.

`check-ci-paths.py`'s canonical-content assertion now covers that second class specifically, and it was
demonstrated catching it (removing `Primers/**` from `docs.yml` reproduces the original bug and fails
the check). What it does **not** know is when a *new* canonical directory is added: `CONTENT_PATHS` in
that script is the hand-maintained list of what counts as canonical content, so adding a directory means
adding it there too, or the guard will happily confirm that an incomplete set is complete.

