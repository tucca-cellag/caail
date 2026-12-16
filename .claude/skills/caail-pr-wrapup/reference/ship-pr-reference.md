# `ship-pr.sh` reference

| Subcommand | Effect | Mutates? |
| --- | --- | --- |
| `preflight` | branch/tree/auth checks + CI prediction + route hints | no |
| `push` | `git push -u origin <branch>`; **re-asserts branch, clean tree and auth first** | yes |
| `open-pr <title> <body-file>` | `gh pr create --base "$DEFAULT_BRANCH"` (resolved from `gh repo view`, not hardcoded, so a fork works); prints PR url | yes |
| `watch-checks <pr>` | watches the newest run of each workflow for the PR's head commit, read by its SHA and never from the PR's own check listing, which right after a push can be the previous commit's; 0 only when every check main requires completed with success on that commit and no workflow's newest run failed (a run that a newer run of its workflow replaced, such as a draft's red gate, does not count). With no run for the head yet (right after `open-pr` or a push) it waits one interval and looks once more, non-zero if nothing registers even then, since every PR starts `lint-papers.yml`. After the watches it looks once more for a run that registered later, and a required check not passed yet gets one more look at the head's runs still going before it fails, naming the check and the commit | no |
| `merge <pr>` | **when run from the PR's own branch**, refuses if local `HEAD` differs from the PR head, naming which way it diverged since the remedies are opposite. From any other branch that check cannot mean anything and is skipped, so an unpushed commit is **not** caught there. Then merges with `--merge` alone (no `--delete-branch`, see `gotchas.md`), verifies `MERGED`, deletes the remote branch through the API, and prints the merge SHA. Changes nothing local: the branch and any worktree holding it stay for step 8 | yes |
| `watch-deploy <merge-sha>` | finds + watches the `docs.yml` run; **0 when it finds no run, whether or not a deploy was due** (`SKILL.md` step 6 says how to tell) | no |
| `watch-run <run-id>` | watches one Actions run by id, at the helper's watch interval; non-zero if the run fails. What step 6 uses when it finds the deploy run by hand | no |
| `verify-live <route>...` | curls each live route; non-zero if any ≠ 200 | no |

**Step 1 has no subcommand, and nothing in CI enforces it.** The rounds are judgment, which is why they
live in this manual rather than in the helper, but that also means the only thing keeping them is someone
reading this file. That is a weaker guarantee than the path-filter check in `guards.yml`, and it is worth
knowing which of the two you are relying on: if a ship skipped the rounds, the PR body is the only place
it would show.

What *is* partly enforced in code is that the fixes reach the PR: `push` refuses a dirty tree (alongside
the branch and auth assertions it shares with `preflight`), and `merge` refuses when local `HEAD` is not
the commit the PR would merge. Between them they cover the uncommitted and unpushed halves of the same
failure, with one gap worth knowing: the `merge` check only runs when you are **on** that PR's branch,
because from anywhere else local `HEAD` says nothing about this PR. Merging PR #A while standing on branch
B is therefore unguarded against an unpushed commit on A. Nothing checks that the rounds happened at all.

**Neither guard's refusal has automated coverage.** `check-ci-paths.py` is what CI runs when this script
changes, and much of it reads text: the `*_PATHS` variables and their `matches_*` wrappers, the `gh_watch` wrapper and every watch in this script, every line for `--delete-branch` and its `gh` merge lines for a short flag with a `d` in it, the `REQUIRED_CHECKS` list against the required-checks table in `ci-paths.md`, and the code in this skill's Markdown, where naming a `gh` watch at all fails it. It runs three parts of this script: `path_matches` and `matches_any`, against the same cases as `test.yml`'s change detection; the whole of `watch-checks`, with `gh` and `sleep` stubbed, on cases that include a PR whose listing shows every check passed but the gate, one whose listing shows the previous commit's green checks while the head has no run, and a required check that failed, was skipped or has no run on the head, each held to a bound on its `gh` calls; and the whole of `preflight`, with `gh` and `git` stubbed. `preflight` calls
`assert_shippable`, so that runs too, but only on its happy path: a clean tree, a feature branch and `gh`
authenticated. No case gives it a dirty tree, the default branch or a failed auth check, and nothing runs
`push` or `merge`'s divergence block. So a refactor that turned `assert_shippable` or the divergence
block into a no-op would still pass every check, on the one script whose failure mode is shipping a PR
that is missing a fix.
Until there is a harness, treat both as things to re-demonstrate by hand (per the `tucca-cellag/caail-planning#189` rule in `review-phase.md`)
whenever you touch them, rather than as things CI is watching.
That is deliberate: a skipped round produces a thin PR body a reader can notice, whereas an uncommitted
fix produces a PR that *looks* right and is missing the fix, and nothing downstream can tell.

