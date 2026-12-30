#!/usr/bin/env bash
#
# ship-pr.sh — deterministic gh/git/curl orchestration for the caail-pr-wrapup skill.
#
# This is the brittle, repeatable machinery of shipping a CAAIL branch: pushing,
# opening the PR, watching checks, merging (remote side only, no local cleanup
# here), watching the GitHub Pages deploy, and verifying the live site. It is
# intentionally NOT the whole skill — the operating manual (SKILL.md) keeps the
# judgment calls with Claude: the local test gate, composing the PR body, the
# confirm-before-merge pause, and worktree cleanup (ExitWorktree only works in
# the main session). Run one phase at a time so Claude can pause between them.
#
# Usage:
#   ship-pr.sh preflight                 # read-only: branch/tree/auth + CI prediction + route hints
#   ship-pr.sh push                      # push the current branch to origin
#   ship-pr.sh open-pr <title> <body-file>
#   ship-pr.sh watch-checks <pr>         # watches the head commit's newest runs; 0 only if they pass and every required check passed on that commit
#   ship-pr.sh merge <pr>               # merge + delete remote branch; local branch kept; prints SHA
#   ship-pr.sh watch-deploy <merge-sha> # finds + watches the docs.yml run for that SHA; 0 if no deploy fires
#   ship-pr.sh watch-run <run-id>       # watches one Actions run by id; non-zero if the run fails
#   ship-pr.sh verify-live <route>...   # curls https://caail.tufts.edu/<route>/; non-zero if any != 200
#
# Everything is read-only except `push`, `open-pr`, and `merge`.

set -euo pipefail

# --- repo facts (derived, not hardcoded, so a fork still works) ---------------
REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"          # e.g. tucca-cellag/caail
DEFAULT_BRANCH="$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name)"  # e.g. main
PAGES_BASE="https://caail.tufts.edu"                                     # CAAIL site root
DEPLOY_WORKFLOW="docs.yml"                                              # the Pages deploy workflow

die() { printf 'ship-pr: %s\n' "$*" >&2; exit 1; }
note() { printf '  %s\n' "$*"; }

# Every gh watch goes through here, so its interval, in seconds, is set once.
# Each refresh is an API call against the core limit every session and subagent
# on the account shares, and a watch run inside this script is invisible to any
# hook that checks the commands a session types. Read-only, so a later
# definition cannot replace it. check-ci-paths.py fails CI if the interval falls
# under its WATCH_FLOOR_SECONDS, or a watch does not go through here.
gh_watch() { gh "$@" --interval 60; }
readonly -f gh_watch

# How long watch-checks waits, once, for a new PR's runs to register: one watch
# interval. check-ci-paths.py runs watch-checks against a stub and fails if it
# waits under its WATCH_FLOOR_SECONDS, or more than once.
readonly REGISTER_WAIT_SECONDS=60

# The checks main requires, by name. The table in reference/ci-paths.md is the
# one list of them: check-ci-paths.py fails unless this holds exactly its names,
# and on a copy of one anywhere else in this script. preflight names them from
# here, and watch-checks reads each one on the PR's head commit.
readonly -a REQUIRED_CHECKS=("Catalog lint" "Test gate")

current_branch() { git rev-parse --abbrev-ref HEAD; }

# Changed paths on this branch vs the default branch (merge-base diff).
# --no-renames lists both sides of a rename, as test.yml's changes job does, so
# a file moved out of a suite path predicts the suites it will run.
changed_paths() {
  git fetch -q origin "$DEFAULT_BRANCH"
  git diff --name-only --no-renames "origin/${DEFAULT_BRANCH}...HEAD"
}

# The changed paths the head still has, for route hints only. --diff-filter=d
# drops deletions, and with --no-renames a renamed or moved file's old path is a
# deletion, so a page that will 404 once the branch merges is not suggested.
# Run after changed_paths, whose fetch it relies on.
present_paths() {
  git diff --name-only --no-renames --diff-filter=d "origin/${DEFAULT_BRANCH}...HEAD"
}

# --- CI path filters -------------------------------------------------------
#
# Each list below mirrors one workflow's paths list, written in GitHub Actions'
# own notation so the two can be compared MECHANICALLY instead of by eye. For
# docs.yml and guards.yml that is the `paths:` filter. test.yml starts on every
# pull request, and its changes job decides whether the suites run by matching
# the change against `SUITE_PATHS`, the same patterns as its push filter, so
# TEST_PATHS predicts the suites, not whether the workflow starts.
# `check-ci-paths.py` asserts they match, and runs in `guards.yml`, so editing a
# workflow without editing this file fails CI.
#
# **Each variable is named for its workflow file** (`<stem uppercased, - to _>`
# plus `_PATHS`, so `docs.yml` -> `DOCS_PATHS`). That naming is load-bearing
# rather than cosmetic: the check DERIVES which variable to expect by globbing
# `.github/workflows/`, so a new paths-bearing workflow with no matching
# variable here fails CI instead of leaving preflight blind to it. A workflow
# with no list starts on every change and has no variable here: lint-papers.yml
# is one, and preflight says so. The check fails on a variable or wrapper whose
# workflow carries no list, so one cannot outlive its workflow's filter.
#
# That check exists because this duplication drifted three times while carrying
# a comment warning that it drifts. Two of those drifts made preflight predict
# no job where one runs (`site/public/setup.md`, then `Taxonomy.md`), and one
# hid `workers/**` entirely. A comment saying "keep these in sync" documents a
# risk; it does not mitigate one.
#
# Fourth drift, 2026-08-12, and the first the check caught rather than recorded
# after the fact: `.claude/skills/matrix-classification-audit/**` was added to
# `lint-papers.yml` and not here, in the same branch that added the extraction
# tests it gates. It failed the PR instead of shipping, which is the whole
# point. Expect a fifth; the mitigation is the check, not this paragraph.
#
# `path_matches` implements exactly the three pattern forms these workflows use,
# and deliberately no more: a literal, a `prefix/**` subtree, and a bare `*.md`,
# which GitHub scopes to the ROOT level only. That last one is not a detail —
# it is why every nested canonical directory has to be named, and why both
# `Taxonomy.md` and `Primers/**` were silently missing. The check also refuses
# any pattern outside those three forms, since `path_matches` would silently
# match nothing rather than erroring.
TEST_PATHS='site/** workers/** *.md LICENSE ResearchAreas/** Datasets/** Primers/** Methods/** .claude/hooks/** .claude/settings.json .claude/skills/matrix-classification-audit/README.md .claude/skills/matrix-classification-audit/docling_sections.py .claude/skills/matrix-classification-audit/docling_sections.test.py .claude/skills/matrix-classification-audit/extract_matrix_corpus.py .claude/skills/caail-db-authoring/SKILL.md .claude/skills/zotero-to-caail-sync/SKILL.md .github/workflows/lint-papers.yml .github/workflows/test.yml CITATION.cff .zenodo.json .github/ISSUE_TEMPLATE/** plugin-contribute/** plugin/** .claude-plugin/** .gitignore .worktreeinclude .gitattributes .env.example'
DOCS_PATHS='site/** *.md ResearchAreas/** Datasets/** Primers/** Methods/** .github/ISSUE_TEMPLATE/**'
GUARDS_PATHS='.claude/hooks/** .claude/scripts/lib/** .claude/settings.json .claude/skills/caail-pr-wrapup/** .github/workflows/** CLAUDE.md site/CLAUDE.md'

# Does $1 (a repo-relative path) match $2 (one GitHub Actions paths pattern)?
path_matches() {
  local path="$1" pat="$2"
  case "$pat" in
    '*.md') [ "$path" = "${path##*/}" ] && [ "${path%.md}" != "$path" ] ;;
    */'**') [ "${path#"${pat%/**}"/}" != "$path" ] ;;
    *)      [ "$path" = "$pat" ] ;;
  esac
}

# Iterating the pattern list needs word splitting but NOT pathname expansion:
# unquoted, the shell would glob `site/**` against the working directory and the
# loop would compare paths to real filenames instead of to patterns. Measured
# before this guard was added: 18 of 43 corpus paths changed answer, and it
# under-reported (`site/package.json` matched, `site/scripts/parser/x.ts` did
# not), which is the direction that silently predicts "no job will run".
matches_any() {
  local _p="$1" _list="$2" _wasf _rc _pat
  case "$-" in *f*) _wasf=1 ;; *) _wasf=0 ;; esac
  set -f
  _rc=1
  for _pat in $_list; do
    if path_matches "$_p" "$_pat"; then _rc=0; break; fi
  done
  [ "$_wasf" = 1 ] || set +f
  return "$_rc"
}

# Named for the workflow stem, like the variables above, so `check-ci-paths.py`
# can assert that each discovered workflow has BOTH a pattern list and a wrapper
# that preflight actually calls. A variable with no wrapper, or a wrapper with no
# call site, leaves preflight blind while every set comparison still passes.
matches_test() { matches_any "$1" "$TEST_PATHS"; }
matches_docs() { matches_any "$1" "$DOCS_PATHS"; }
matches_guards() { matches_any "$1" "$GUARDS_PATHS"; }

# Best-effort: map a changed canonical file to the site route to spot-check.
route_for() {
  case "$1" in
    Papers.md) echo "papers/explorer" ;;
    Software.md) echo "software" ;;
    Databases.md) echo "databases" ;;
    AwesomeLists.md) echo "awesome-lists" ;;
    OtherResources.md) echo "other-resources" ;;
    Funding.md) echo "funding" ;;
    ReferenceWorks.md) echo "reference-works" ;;
    Taxonomy.md) echo "taxonomy" ;;
    AIAgentsFoundationModels.md) echo "ai-agents-foundation-models" ;;
    CONTRIBUTING.md) echo "contributing" ;;
    Talks.md) echo "talks" ;;
    README.md) echo "" ;;  # homepage
    Primers/CellAg.md) echo "primers/cell-ag" ;;
    Primers/AI.md) echo "primers/ai" ;;
    ResearchAreas/*.md) f="${1##*/}"; echo "research-areas/$(echo "${f%.md}" | tr '[:upper:]' '[:lower:]')" ;;
    Datasets/*.md) f="${1##*/}"; echo "datasets/$(echo "${f%.md}" | tr '[:upper:]' '[:lower:]')" ;;
    *) return 1 ;;
  esac
}

# The preconditions that must hold at BOTH step 0 and step 2, which is why they
# live here instead of inside cmd_preflight. Every one of them can go stale in
# between, because step 1's review rounds sit in the gap: they edit files (so a
# clean tree becomes dirty), they can be driven from another checkout after a
# `git checkout` (so the branch identity changes, and the primary checkout holds
# main), and they take long enough for a token to lapse.
#
# The dirty-tree case is the one worth spelling out. A fix a round produced and
# nobody committed does not ship, and it fails silently in both directions: the
# working tree the review was performed against still looks correct, and the PR
# body truthfully claims the finding was fixed. Pushing is the last moment the
# two can still be reconciled.
#
# Deliberately NOT here: the non-empty-diff assertion. It needs the fetch that
# cmd_preflight is already doing for its path prediction, so duplicating it here
# would buy a second network round trip for a case preflight already catches.
assert_shippable() {
  local br; br="$(current_branch)"
  [ "$br" != "$DEFAULT_BRANCH" ] || die "on the default branch ($DEFAULT_BRANCH) — ship from a feature branch."
  local dirty; dirty="$(git status --porcelain)"
  if [ -n "$dirty" ]; then
    printf 'ship-pr: working tree is not clean, refusing to proceed\n' >&2
    printf '%s\n' "$dirty" >&2
    # The two classes need opposite remedies, and this check reports untracked
    # DIRECTORIES (as `?? dir/`) that `git clean -n` alone would not list, so
    # someone arriving here from the guard-verification recipe may be looking at
    # leftovers they were told were already gone.
    printf 'ship-pr:   ?? lines are untracked. Leftovers from reproducing a defect: delete them (git clean -nd to preview).\n' >&2
    printf 'ship-pr:   Anything that is part of a review fix: COMMIT it. Stashing a fix clears this check without shipping the fix.\n' >&2
    die 'commit or remove the above, then re-run preflight.'
  fi
  gh auth status >/dev/null 2>&1 || die "gh not authenticated (run: gh auth login)."
}

cmd_preflight() {
  local br; br="$(current_branch)"
  printf 'Branch: %s   Repo: %s   Default: %s\n' "$br" "$REPO" "$DEFAULT_BRANCH"
  assert_shippable
  note "working tree clean ✓"
  note "gh authenticated ✓"

  local paths tests=no deploy=no guards=no
  local routes=()
  paths="$(changed_paths)"
  local present
  present="$(present_paths)"
  [ -n "$paths" ] || die "no changes vs origin/$DEFAULT_BRANCH — nothing to ship."
  # The list keeps both sides of a rename, which the suite prediction reads and
  # which is part of the diff's shape, so its count is of paths, not of files
  # changed. The header says so, so the count is not read as a file count.
  printf '\nChanged paths (%s; a renamed file is listed at its old and its new path):\n' \
    "$(echo "$paths" | wc -l | tr -d ' ')"
  while IFS= read -r p; do
    note "$p"
    matches_test "$p" && tests=yes
    matches_docs "$p" && deploy=yes
    matches_guards "$p" && guards=yes
    case $'\n'"$present"$'\n' in
      *$'\n'"$p"$'\n'*)
        if r="$(route_for "$p" 2>/dev/null)"; then routes+=("$r"); fi
        ;;
    esac
  done <<< "$paths"

  printf '\nCI prediction:\n'
  # The required checks, named from REQUIRED_CHECKS. Each one's workflow starts
  # on every PR (check-ci-paths.py's assertion 10 holds that).
  local check
  for check in "${REQUIRED_CHECKS[@]}"; do
    note "$(printf '%-34s%s' "$check (required) on PR:" 'yes (its workflow starts on every PR)')"
  done
  note "test.yml's gate on a draft PR:    red until the PR is marked ready"
  note "test.yml's suites on the PR:      $tests   (Worker dry runs, vitest, Playwright + axe)"
  note "guards (hook + CI paths) on PR:   $guards"
  note "docs.yml will deploy on merge:    $deploy   (if no, there is no deploy to watch)"
  # de-dup route hints (array → unique, blanks dropped)
  local uniq=""
  [ "${#routes[@]}" -gt 0 ] && uniq="$(printf '%s\n' "${routes[@]}" | awk 'NF' | sort -u | tr '\n' ' ')"
  printf '\nSuggested routes to verify live: %s\n' "${uniq:-(none derived — spot-check the homepage)}"

  # Destination visibility — the PR body and every commit message on this branch
  # are about to become as public as the repo is. Stated before the body is
  # composed, not after it is posted.
  local vis; vis="$(gh repo view "$REPO" --json visibility --jq .visibility 2>/dev/null || echo UNKNOWN)"
  printf '\nDestination: %s is %s\n' "$REPO" "$vis"
  if [ "$vis" = "PUBLIC" ]; then
    note "the PR body, commit messages and branch name will all be world-readable"
    note "PRs cannot be deleted (issues can) — assume anything posted is permanent"
    note "before composing the body, confirm every quoted path, code block and"
    note "architectural detail originates in THIS repo, and that nothing describes"
    note "an unpatched weakness in a live service (.claude/rules/publishing.md)"
  fi
}

cmd_push() {
  local br; br="$(current_branch)"
  # Re-assert everything, not just the tree. Copying one assertion out of
  # preflight is how this grew a hole: the first version of this guard checked
  # the tree and not the branch, so `push` would have pushed main straight to
  # origin: no PR, no checks, and docs.yml deploying an unreviewed commit.
  assert_shippable
  git push -u origin "$br"
}

cmd_open_pr() {
  local title="$1" body_file="$2" br; br="$(current_branch)"
  [ -f "$body_file" ] || die "body file not found: $body_file"
  gh pr create --base "$DEFAULT_BRANCH" --head "$br" --title "$title" --body-file "$body_file"
}

# The newest run of each workflow registered for a commit, one id per line;
# empty when there are none. Only the newest: a reopen, or marking a draft
# ready, starts a second run of a workflow for the same commit, and once it
# exists the first (a draft's red gate, or a run the second cancelled) says
# nothing about the commit.
runs_for() {
  gh run list --commit "$1" --json databaseId,workflowDatabaseId \
    -q 'group_by(.workflowDatabaseId) | .[] | max_by(.databaseId) | .databaseId'
}

# The same newest runs, only those that have not completed, one id per line.
runs_running() {
  gh run list --commit "$1" --json databaseId,workflowDatabaseId,status \
    -q 'group_by(.workflowDatabaseId) | .[] | max_by(.databaseId) | select(.status != "completed") | .databaseId'
}

# One check's state on a commit, read by its SHA from the check-runs endpoint,
# which returns the latest check run of each name: its status, then its
# conclusion once it has one ("completed success" when it passed), or "absent"
# when the commit has no check run of that name. Should it ever return more
# than one, the newest decides.
check_state() {
  gh api -X GET "repos/$REPO/commits/$1/check-runs" -f check_name="$2" \
    --jq '.check_runs | max_by(.id) | if . == null then "absent" else [.status, (.conclusion // empty)] | join(" ") end'
}

# Each required check that has not passed on commit $1, one line each, naming
# the check and its state; empty when every one passed.
#
# Only `completed success` passes. GitHub counts a skipped or neutral check as
# passing a required check, but neither required job can be skipped (its if:
# is always() or absent, which check-ci-paths.py's assertion 10 holds), so here
# anything else means the check did not pass. A read that fails counts as not
# passed too.
required_not_passed() {
  local check state
  for check in "${REQUIRED_CHECKS[@]}"; do
    state="$(check_state "$1" "$check")" || state=""
    if [ "$state" = "absent" ]; then
      printf "'%s' has no check run\n" "$check"
    elif [ "$state" != "completed success" ]; then
      printf "'%s' is %s\n" "$check" "${state:-unreadable}"
    fi
  done
}

# Watch each run whose id is in $1 and not yet in the caller's `watched`, once,
# adding its id to the caller's `failed` when its watch fails. Whether a failed
# run decides anything is the caller's question: one a newer run of its
# workflow has replaced does not.
watch_new_runs() {
  local id
  for id in $1; do
    case " $watched " in *" $id "*) continue ;; esac
    watched="$watched $id"
    gh_watch run watch "$id" --exit-status || failed="$failed $id"
  done
}

cmd_watch_checks() {
  local pr="$1" sha runs bad running latest id watched="" failed="" lost=""
  # Every answer here is about the PR's head commit, read by its SHA. Nothing
  # reads the PR's own check listing (`gh pr checks`): right after a push it
  # can still list the previous commit's finished checks, so a watch on it
  # returns at once, green, for a commit nobody tested. Its watch also ends
  # once nothing it lists is pending, which can be before test.yml's gate is
  # even queued, since the gate waits on the jobs it needs.
  sha="$(gh pr view "$pr" --json headRefOid -q .headRefOid)"
  [ -n "$sha" ] || die "could not read the head commit of PR #$pr."
  # Right after `open-pr` or a push, GitHub may have registered no run for the
  # head yet. Every PR starts lint-papers.yml, so it looks a bounded number of
  # times rather than polling, since each gh call counts against the account's
  # shared API rate limit: list the head's runs once, and if there are none,
  # wait one watch interval and look once more. Only if still nothing is
  # registered does it stop, and the wait bounds how long it looked rather than
  # settling why: GitHub may simply not have registered the head's runs yet,
  # which is the likeliest cause right after `open-pr`, or it may have started
  # none, as it does for a PR that conflicts with its base or whose head
  # commit's message carries a skip marker such as [skip ci] or [skip actions].
  # So the error names the lag first, whose remedy is another watch-checks
  # rather than a push.
  runs="$(runs_for "$sha")"
  if [ -z "$runs" ]; then
    note "no runs registered for $sha yet; looking once more in ${REGISTER_WAIT_SECONDS}s."
    sleep "$REGISTER_WAIT_SECONDS"
    runs="$(runs_for "$sha")"
  fi
  if [ -z "$runs" ]; then
    gh pr view "$pr" --json mergeStateStatus -q '"  mergeStateStatus: " + .mergeStateStatus'
    die "no runs registered for PR #$pr at $sha, even after waiting ${REGISTER_WAIT_SECONDS}s. Every PR starts lint-papers.yml, so either GitHub has not registered its run yet or it started none, and that wait bounds how long this looked rather than how long GitHub takes. Right after open-pr the registration lag is the likeliest of the three, and its remedy is to run watch-checks again, not to push. GitHub starts none for a PR that conflicts with its base, or whose head commit's message carries a skip marker ([skip ci], [ci skip], [no ci], [skip actions] or [actions skip]): open the PR and look, and push a commit without the marker only if the marker is the cause."
  fi
  watch_new_runs "$runs"
  # A workflow whose run registered after that list (test.yml beside
  # lint-papers.yml, say) has not been watched. One more look, not a loop.
  watch_new_runs "$(runs_for "$sha")"
  # The verdict on the checks main requires is read from the head by SHA, not
  # inferred from the watches. One not passed yet may still be coming, from a
  # run registered after the look above. So one bounded step, not a loop: watch
  # the head's newest runs still going, if any, and read once more.
  bad="$(required_not_passed "$sha")"
  if [ -n "$bad" ]; then
    running="$(runs_running "$sha")"
    if [ -n "$running" ]; then
      watch_new_runs "$running"
      bad="$(required_not_passed "$sha")"
    fi
  fi
  if [ -n "$bad" ]; then
    # Which remedy is right turns on whether the PR is still a draft. test.yml's
    # gate fails on a draft by design (cmd_preflight prints that too), and the
    # house rule is to open every PR as a draft, so an ordinary draft reaches
    # this die and its operator must be told to mark the PR ready rather than to
    # go looking for a defect in the branch. isDraft is read here and not beside
    # the head SHA above: on the one path that has already failed it is a single
    # extra gh call rather than one per run of the helper, and it leaves that
    # read, whose exact flags check-ci-paths.py's stub answers, alone.
    if [ "$(gh pr view "$pr" --json isDraft -q .isDraft)" = true ]; then
      die "a required check has not passed on $sha, the head of PR #$pr: ${bad//$'\n'/; }. PR #$pr is still a draft, and test.yml's gate fails on a draft by design, saying its suites run once the PR is ready for review. So the remedy is to mark the PR ready, not to change the branch: mark it ready, then run watch-checks again once the run that starts has registered. Read a check's run and fix the branch only if it failed for a reason of its own."
    fi
    die "a required check has not passed on $sha, the head of PR #$pr: ${bad//$'\n'/; }. Only a check that completed with success on the head counts. Right after a PR is marked ready or reopened, the newest run GitHub lists can still be the earlier one (a draft's red gate, or a run the newer one cancelled): if that is what happened, run watch-checks again once the newer run has registered. Otherwise, if the check failed, read its run and fix the branch; if it has not run yet, run watch-checks again once it has."
  fi
  note "every required check completed with success on $sha."
  # The verdict on the other runs comes from the newest run of each workflow,
  # listed once more now, not from every run watched: a run that a newer run of
  # its workflow has replaced (a draft's red gate, say) was watched and must not
  # decide it. A newest run not watched yet is watched now, once.
  latest="$(runs_for "$sha")"
  [ -n "$latest" ] || die "could not list the runs for $sha once more, so there is no verdict on them."
  watch_new_runs "$latest"
  for id in $latest; do
    case " $failed " in *" $id "*) lost="$lost $id" ;; esac
  done
  if [ -n "$lost" ]; then
    note "the newest run of a workflow failed on $sha (run$lost, output above): do not merge red."
    return 1
  fi
}

cmd_merge() {
  local pr="$1" br
  # Delete the branch THIS PR merged, not whatever is checked out locally. When
  # several PRs are open at once you may well be standing on a different branch;
  # using current_branch() here deletes that other PR's head ref, which GitHub
  # treats as abandoning it and auto-CLOSES the PR.
  br="$(gh pr view "$pr" --json headRefName -q .headRefName)"
  [ -n "$br" ] || die "could not resolve head branch for PR #$pr."

  # Refuse to merge while the local checkout and the PR are on different commits.
  # This is the other half of the failure `push` guards: a fix can be committed
  # and never pushed, and then the merge takes whatever the remote happens to
  # hold. It is silent in both directions, because the local tree is clean, the
  # log shows the fix, and the PR body truthfully claims it.
  #
  # Compare against the PR's OWN head SHA, not a remote-tracking ref. That is the
  # exact commit GitHub will merge, it needs no fetch to read, and it cannot go
  # stale the way `origin/<br>` can when a fetch quietly fails.
  #
  # Then say WHICH WAY they diverged, because the two remedies are opposite and
  # one of them is destructive. "Push" is right when local is ahead. When the
  # REMOTE is ahead (someone pressed GitHub's "Update branch", or a fix went up
  # from another worktree), pushing is rejected non-fast-forward, and the move
  # that error invites next is a --force that would throw away the very commits
  # the PR is built on. A guard that names the wrong remedy is worse than none.
  #
  # Only when this checkout is on the PR's branch: several PRs are usually open
  # at once, and from another branch local HEAD says nothing about this one.
  local pr_head local_head
  pr_head="$(gh pr view "$pr" --json headRefOid -q .headRefOid)"
  local_head="$(git rev-parse HEAD)"
  if [ "$(current_branch)" = "$br" ] && [ -n "$pr_head" ] && [ "$local_head" != "$pr_head" ]; then
    printf 'ship-pr: local %s and the PR head are different commits, refusing to merge\n' "$br" >&2
    printf '  local HEAD    %s\n' "$local_head" >&2
    printf '  PR #%s head   %s\n' "$pr" "$pr_head" >&2
    # Need the PR's head object locally to say which way it went, and it has to
    # be ASSERTED present rather than assumed: `merge-base --is-ancestor` exits
    # 128 (not 1) on a missing commit, so both tests below would be false and
    # control would fall through to "DIVERGED, do not force-push" — a confident
    # wrong answer, which is the one outcome this block is designed to avoid.
    # Reachable when the PR head is on a fork, or when the ref moved between the
    # headRefOid read above and now.
    if ! git rev-parse --verify --quiet "${pr_head}^{commit}" >/dev/null; then
      git fetch origin "$br" >&2 ||
        die "cannot fetch origin/$br to tell which way these diverged; reconcile by hand, do not force."
      git rev-parse --verify --quiet "${pr_head}^{commit}" >/dev/null ||
        die "the PR's head commit is not in this repo even after fetching origin/$br (a fork PR, or the ref moved); reconcile by hand, do not force."
    fi
    if git merge-base --is-ancestor "$pr_head" "$local_head"; then
      die "local is AHEAD of the PR: push, then merge. A committed but unpushed fix is not in the PR."
    elif git merge-base --is-ancestor "$local_head" "$pr_head"; then
      die "local is BEHIND the PR: fast-forward this checkout. Do NOT push or force, the PR holds commits you do not."
    else
      die "local and the PR have DIVERGED: reconcile by hand before merging. Do not force-push."
    fi
  fi

  # The merge itself, deliberately WITHOUT --delete-branch. In gh 2.106.0 that
  # flag adds a local step after the remote merge: when the head branch is
  # checked out in another linked worktree, gh runs `git worktree remove` on that
  # worktree (no --force) and then deletes the branch. A non-forced remove still
  # succeeds when the only extra files are gitignored, so node_modules, built
  # data, internal-docs/ and *.local.md copies are deleted with it. The remote
  # branch is deleted through the API below instead. The local branch, and any
  # worktree holding it, are left for SKILL.md step 8, which removes nothing and
  # prints a cleanup list for the maintainer to run (reference/gotchas.md,
  # tucca-cellag/caail-planning#932).
  #
  # gh's output goes to stderr so whatever it says is seen: sent to /dev/null,
  # it would also hide gh's report of any local action it took, such as its
  # "Removed worktree" line. Its exit code is still not trusted: the MERGED
  # check below is. GH_PROMPT_DISABLED keeps it non-interactive now that stdout
  # can be a terminal: given one, gh can ask whether to delete the branch
  # locally when the PR was already merged.
  GH_PROMPT_DISABLED=1 gh pr merge "$pr" --merge >&2 || true

  local state sha
  state="$(gh pr view "$pr" --json state -q .state)"
  [ "$state" = "MERGED" ] || die "PR #$pr did not merge (state=$state) — investigate, do not retry blindly."
  sha="$(gh pr view "$pr" --json mergeCommit -q .mergeCommit.oid)"

  # gh was asked to delete nothing, so this block is the only thing that deletes
  # the remote branch: it goes through the API, which touches no local branch
  # or worktree. Match the ref exactly: a substring grep would see `fix/foo`
  # inside `fix/foo-bar`.
  remote_has_branch() { git ls-remote --heads origin "$br" | grep -qx "[0-9a-f]*	refs/heads/${br}"; }
  if remote_has_branch; then
    gh api -X DELETE "repos/${REPO}/git/refs/heads/${br}" >/dev/null 2>&1 || true
  fi
  if remote_has_branch; then
    note "warning: remote branch '$br' still present — delete it manually."
  else
    note "remote branch '$br' deleted ✓"
  fi

  printf 'MERGED  pr=#%s  merge_commit=%s\n' "$pr" "$sha"
}

cmd_watch_deploy() {
  local sha="$1" id=""
  # The deploy run can take a few seconds to register after the push to default.
  for _ in $(seq 1 12); do
    id="$(gh run list --workflow="$DEPLOY_WORKFLOW" --branch "$DEFAULT_BRANCH" --limit 5 \
            --json databaseId,headSha -q ".[] | select(.headSha==\"$sha\") | .databaseId" | head -1)"
    [ -n "$id" ] && break
    sleep 5
  done
  if [ -z "$id" ]; then
    note "no $DEPLOY_WORKFLOW run found for $sha — the merge likely touched no deploy paths (nothing to watch)."
    return 0
  fi
  note "watching deploy run $id …"
  cmd_watch_run "$id"
}

cmd_watch_run() {
  local id="${1:-}"
  [ -n "$id" ] || die "usage: watch-run <run-id>"
  # --exit-status makes a failed run (e.g. the Lighthouse gate) propagate non-zero.
  gh_watch run watch "$id" --exit-status
}

cmd_verify_live() {
  [ "$#" -ge 1 ] || die "verify-live needs at least one route (use '' for the homepage)."
  local rc=0 route url code
  # Give the CDN a moment to pick up the fresh deploy.
  sleep 15
  for route in "$@"; do
    url="${PAGES_BASE}/${route:+$route/}"
    code="$(curl -s -o /dev/null -w '%{http_code}' "$url")"
    if [ "$code" = "200" ]; then note "200  $url"; else note "$code  $url   <-- FAILED"; rc=1; fi
  done
  return "$rc"
}

# --- dispatch -----------------------------------------------------------------
sub="${1:-}"; shift || true
case "$sub" in
  preflight)     cmd_preflight "$@" ;;
  push)          cmd_push "$@" ;;
  open-pr)       cmd_open_pr "$@" ;;
  watch-checks)  cmd_watch_checks "$@" ;;
  merge)         cmd_merge "$@" ;;
  watch-deploy)  cmd_watch_deploy "$@" ;;
  watch-run)     cmd_watch_run "$@" ;;
  verify-live)   cmd_verify_live "$@" ;;
  ""|-h|--help)
    sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) die "unknown subcommand: $sub (try --help)" ;;
esac
