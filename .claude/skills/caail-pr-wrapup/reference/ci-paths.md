# CI: what runs when

## Required checks on `main`

From cutover, a pull request merges into `main` only when these checks have passed. The maintainer sets
them in branch protection on GitHub, by the exact names below; nothing in this repository can read that
setting.

| Check name | Workflow | Job id | What it is |
| --- | --- | --- | --- |
| `Catalog lint` | `lint-papers.yml` | `lint` | the matrix and reference lint, `db:check`, `db:verify`, the DB and agent-API sync guards, the frozen-API check, and the new-item and stamp-order guards |
| `Test gate` | `test.yml` | `gate` | passes when every suite the change needs passed (the Worker dry runs, vitest, and the Playwright and axe runs), or when the change needed none, and fails otherwise |

**This table is the one list of these names.** Everything else that mentions them, in this skill or in
either `CLAUDE.md`, points here instead; `check-ci-paths.py` fails on a copy, except `ship-pr.sh`'s
`REQUIRED_CHECKS`, the one list `preflight` prints and `watch-checks` reads on the pull request's head
commit, which it holds to this table.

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

**A red gate from a cancelled run is read the same way.** A run cancelled by a newer run of the same
workflow still runs its gate, which is `always()`, and the gate fails, saying a job was cancelled. That
failure lands on the head commit when the two runs are for the same commit: when a pull request is
reopened, or marked ready, while a run is still going (a newer run cancels only a run still going, so a
reopen or a mark-ready after the last run ended cancels nothing). It shows there until the newer run's
gate reports. The newer run's gate is the one that counts: wait for it rather than rerunning the cancelled
one. It is deliberate that a cancelled run's gate fails rather than passes, since a run someone cancelled
by hand would otherwise pass a required check with no suite run.

**No draft gate or path filter on a required check.** The usual ways to save Actions minutes are a
job `if:` that skips a heavy job while its pull request is a draft, and a `paths-ignore` filter that keeps
a heavy workflow off docs-only changes. Anyone trimming this repository's CI that way will find
`lint-papers.yml` starting on every pull request, drafts and docs-only ones included, with neither. That is
deliberate, for both jobs in the table above, and they should stay so. A skipped job counts as passing a
required check, so a draft `if:` on the lint job would pass a pull request nothing had linted; a
`paths-ignore` (or `paths`) filter keeps the workflow from starting at all, and its required check then
waits forever. Both checks are cheap, and this repository is public, so its Actions minutes are unbilled.
The savings are taken where they leave the required checks alone: `test.yml`'s suites skip on a draft and
on a change outside their paths, and only the gate always runs. `check-ci-paths.py` refuses a draft `if:`
or a path filter on a required check, and its message points here.

**The names are stable on purpose**, and each job carries a comment saying so: renaming one leaves the
required check waiting on a name nothing reports, which blocks every pull request until branch protection
changes to match. Neither job has a matrix, which would add its values to the name.

`check-ci-paths.py` (assertion 10) reads this table and fails when a listed job is missing or named
otherwise, has a matrix or an expression in its name, has an `if:` other than `always()`, does not need
every other job in its workflow (whether or not it has needs of its own), or sits in a workflow that
does not start on every pull request: no `pull_request` trigger, a `paths` or `paths-ignore` filter on
it, a `branches` filter that leaves out `main` or a `branches-ignore` that matches it (read with GitHub's
globs), or `types:` without opened, synchronize and reopened. It also fails when another job anywhere reports the same name, when
`ship-pr.sh`'s `REQUIRED_CHECKS` does not hold exactly this table's names, and when this table and the
jobs whose comment calls their name a required check do not name the same jobs. It cannot see branch protection: after a rename, the maintainer
changes the required check by hand.

## What runs when

**The workflows are the source of truth; the table below is a snapshot** (taken 2026-12-30) kept only
so step 4/6 expectations are legible without opening four YAML files. `preflight` computes its answer from the
`TEST_PATHS` / `DOCS_PATHS` / `GUARDS_PATHS` lists in `ship-pr.sh`, which mirror the YAML rather than
being read from it, and states outright that the two required checks run on every pull request. **Each
list is named for its workflow file** (`<stem uppercased, - to _>_PATHS`), and so is its `matches_<stem>`
wrapper: that coupling is what lets the check derive what to look for instead of carrying its own list of
workflows. `lint-papers.yml` starts on every change and carries no list, so it has neither.
`TEST_PATHS` mirrors `test.yml`'s `SUITE_PATHS`, which decides whether the suites run on a pull request,
so it predicts the suites, not whether `test.yml` starts.

**Those lists are asserted against the YAML** by `check-ci-paths.py`, running in `guards.yml`, and the
other way too: a list or wrapper in `ship-pr.sh` whose workflow carries no list fails, so one cannot
outlive its workflow's filter. It also checks that every pattern is a form `path_matches` can evaluate,
that every list a workflow carries agrees (`guards.yml`'s `pull_request` and `push` filters, and
`test.yml`'s push filter and `SUITE_PATHS`; `docs.yml` has one), and that canonical content reaches both
`test.yml` and `docs.yml`. So the predictors can no longer drift unnoticed, which they did three times.
It runs `test.yml`'s change-detection and gate scripts under bash against fixtures, with `ship-pr.sh`'s
`matches_any` on the same cases, and it checks the required-checks table at the top of this page against
the workflows. Three more checks ride along that are not about paths. One is about watches: every `gh`
watch in `ship-pr.sh` goes through its `gh_watch` wrapper, held to a floor between refreshes, and this
skill's Markdown names no `gh` watch in its code at all, pointing at `ship-pr.sh watch-run` instead. So a
watch written into a reference page's code turns `guards.yml` red (the script's docstring says why). The
second keeps `--delete-branch` out of `ship-pr.sh` (`gotchas.md` says why). It parses nothing: any line
holding `--delete-branch` fails, and so does any line naming both `gh` and `merge` that holds a
short-flag word with a `d` in it, such as `-d` or `-md`. It errs red on purpose, so a false alarm is
fixed by putting the other command on its own line or rewording; a flag passed through an expansion such
as `"$@"`, or `gh` spelled through a variable, still gets past it. The third fails unless `test.yml`, and
only `test.yml`, lists `types:` under a pull request trigger, with GitHub's three defaults and
`ready_for_review`, since the gotchas row *Marking a PR ready runs only `test.yml`* rests on that.
**This prose table has no such guard**: if it disagrees with the YAML, the YAML wins and the table is the
bug.

| Workflow | Trigger | Paths (snapshot) |
| --- | --- | --- |
| `lint-papers.yml` (matrix ↔ ref lint + `db:check`/`db:verify` + sync guards; its one job is a required check in the table above) | **every pull_request** + every push to main | none: it starts on every change |
| `test.yml` (a changes job, then Worker config + vitest + Playwright/axe, then the gate, a required check in the table above) | **every pull_request** (opened, synchronize, reopened, ready_for_review) + push to main | On a pull request the suites run only when the change touches one of these, and on a push to main they are its `paths:` filter: `site/**`, `workers/**`, root `*.md`, `LICENSE`, `ResearchAreas/**`, `Datasets/**`, `Primers/**`, `Methods/**`, `.claude/hooks/**`, `.claude/settings.json`, four `.claude/skills/matrix-classification-audit/` files (`README.md`, `docling_sections.py`, `docling_sections.test.py`, `extract_matrix_corpus.py`), `.claude/skills/caail-db-authoring/SKILL.md`, `.claude/skills/zotero-to-caail-sync/SKILL.md`, `.github/workflows/lint-papers.yml`, `.github/workflows/test.yml`, `CITATION.cff`, `.zenodo.json`, `.github/ISSUE_TEMPLATE/**`, `plugin-contribute/**`, `plugin/**`, `.claude-plugin/**`, `.gitignore`, `.worktreeinclude`, `.gitattributes`, `.env.example`. On a draft the suites skip and the gate fails until the draft is marked ready |
| `guards.yml` (publish-provenance hook + CI-paths consistency) | **pull_request** + push to main | `.claude/hooks/**`, `.claude/scripts/lib/**`, `.claude/settings.json`, `.claude/skills/caail-pr-wrapup/**`, `.github/workflows/**`, `CLAUDE.md`, `site/CLAUDE.md` (the two `CLAUDE.md` files because `check-ci-paths.py` reads them for copies of the required checks' names, and it fails when a file it reads is missing from this list) |
| `docs.yml` (build + Lighthouse + deploy) | **push to `main` only** | `site/**`, root `*.md`, `ResearchAreas/**`, `Methods/**`, `Datasets/**`, `Primers/**`, `.github/ISSUE_TEMPLATE/**` |

Consequences: **every pull request runs at least the two required checks** in the table above. What
varies is whether `test.yml`'s suites run, whether `guards.yml` runs, and whether `docs.yml`
deploys after the merge. Most `site/**` and root-`*.md` pull requests run the suites. **Skills split
several ways**, so do not generalise in any direction. Every skill runs `lint-papers.yml`'s required check, which runs the
Python tests that read `.claude/skills/matrix-classification-audit/`,
`.claude/skills/zotero-collection-scope/` and `.claude/skills/papers-dataset-audit/`, and whose sync
guard regenerates `site/public/setup.md` from `skills/**`. The suites also run for `plugin/**` and `plugin-contribute/**` whole, for the `SKILL.md` of
`caail-db-authoring` and of `zotero-to-caail-sync`, and for the four `matrix-classification-audit` files
in `TEST_PATHS`, because vitest tests read them: `contribute-form.test.ts` reads the contribute skill's
`SKILL.md`, `plugin-counts.test.ts` and `site-config.test.ts` read the plugin manifests and
`plugin/skills/caail/SKILL.md`, and `add-item.test.ts` reads both of those `SKILL.md` files
(`hook.test.ts` the first).
`.claude/skills/caail-pr-wrapup/**` runs `guards.yml`.

**The list of paths that run the two required checks and nothing else lives here and nowhere else**
(`SKILL.md` step 4 points at it rather than restating it, because the enumeration has already been wrong
in both directions once each): `.claude/` rules and agents; under `.claude/skills/`, everything in
`matrix-classification-audit`, `papers-dataset-audit`, `zotero-collection-scope` and
`zotero-to-caail-sync` but the files named above; and `skills/**`. `.zenodo.json` is not on it:
`project-name.test.ts` holds its title and organisation to `CITATION.cff`, so both files are in
`test.yml`'s suite list. `LICENSE` is not on it: `tufts-statements.test.ts` reads its copyright
holder, so it is in that suite list too. None of the three plugin manifests is on it: `plugin/**`,
`plugin-contribute/**` and `.claude-plugin/**` are in the suite list whole, so everything under them runs
the suites (`site-config.test.ts` reads all three manifests, and `plugin-counts.test.ts` reads `plugin/.claude-plugin/plugin.json`). **`.gitignore` is not
on it either**, and was once listed as though it were. It and `.worktreeinclude` are both in `test.yml`'s
suite list and in `ship-pr.sh`'s `TEST_PATHS`, so a `.gitignore`-only PR runs the full vitest and
Playwright suites. They earn that: `site/scripts/private-paths.test.ts` and `canonical-files.test.ts` both
assert against them and would otherwise be unreachable from CI on the one edit most likely to break
them. One entry is deliberately absent from the list rather than dormant in it: `docs/**` would run only
the two required checks, and is omitted only because the directory no longer exists; recreate it and this
list needs the entry back. On what `preflight` reads, see the lede above; on how current it is, the
paragraph after it, on `check-ci-paths.py`. Neither is restated here. When a check you expected is
missing, open the workflow. `.claude/hooks/**` and `.claude/settings.json` run **both** `test.yml`'s suites
and `guards.yml`, because the two hooks are tested in different places (`check-public-publish.test.py`
in `guards.yml`, `block-generated-edits.py` via `site/scripts/db/hook.test.ts` in the vitest suite).
Editing this skill, or a workflow other than `test.yml` and `lint-papers.yml`, runs `guards.yml` and the
two required checks and not the suites, deliberately, so a prose tweak here does not spend an Astro
build, a Playwright browser install and the axe suite. `test.yml` and `lint-papers.yml` are in the suite
list because vitest tests read them.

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

