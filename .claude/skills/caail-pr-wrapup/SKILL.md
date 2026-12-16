---
name: caail-pr-wrapup
description: Use when a finished, locally-green CAAIL feature branch is ready to ship. It runs the code review a risky PR gets, pushes, opens a PR to main, watches CI, merges (after confirming), watches the GitHub Pages deploy to green, verifies the live site, prints the worktree/branch cleanup for the maintainer to run, and closes the planning ticket and any public issue the work resolves. Invoke whenever the user says to ship / wrap up / finish / "open a PR and merge" / "merge and deploy" a branch, asks to watch the deploy, asks to clean up a worktree after merge, or asks to close the ticket for shipped work, even if they don't name the skill. The CAAIL realization of the "Finish & Ship" stage.
---

# CAAIL PR wrap-up

## Overview

This is the **Ship stage** for CAAIL: it takes a feature branch whose work is done, committed, and
locally green, and lands it on `main` and the live site: review rounds → push → PR → checks → merge →
GitHub Pages deploy → verify → clean up → close the trackers. CAAIL
deploys only on push to `main` (via `.github/workflows/docs.yml`, which gates on Lighthouse), so
"shipped" means *merged **and** the deploy is green*, not just merged.

**Review here is a phase, not a step, and only a risky PR gets it.** Which PRs are risky is named when
the batch of work is chosen, by the owner session (the session that chose the batch and ships its PRs),
which is also the reviewer of record. A PR not named risky ships on the local gate plus CI with no
code-review round, and its body says so in one line. A risky PR gets **one** `/code-review high` round,
and a further round only where the last one's fixes changed code. `reference/review-phase.md` sets all
of that out, including what such a round covers, how a finding is verified, and what happens to a PR
still unresolved after three. What this paragraph and step 1's bullets are for is that a further round
is **earned rather than scheduled**, so that a ship which skips the reference file is visibly wrong
rather than merely undocumented. **Neither is an inventory of what is duplicated**, and do not read
either as one: the round rules are restated here, in step 1, and in `reference/gotchas.md`'s rows, and
a change to one of them has to be swept for rather than fixed where it was found
(`tucca-cellag/caail-planning#252`).

**Nothing in step 1 is put to the maintainer round by round.** Each round is recorded on the work's
planning ticket as it finishes, with how long it took, and once the batch's risky PRs have been reviewed the
maintainer gets one findings list for the whole batch. A risky PR whose rounds could not finish is
**held**: it does not merge until the maintainer has answered that list. All of this is prose in a phase
with no mechanism, so it is worth exactly the reading of it; `reference/ship-pr-reference.md`'s note that
step 1 has no subcommand and nothing in CI enforces it says why that matters.

The brittle, repeatable machinery lives in **`ship-pr.sh`** (in this skill's directory): pushing,
opening the PR, watching checks, merging on GitHub without touching any local branch or worktree,
finding + watching the deploy run, and curling the live routes. This manual keeps the judgment with
you: re-running the local gate, **the review rounds and when they stop**, composing the PR body,
**pausing to confirm before the merge** (it triggers a public deploy), the cleanup list it prints for
the maintainer instead of removing anything, and closing the trackers once the deploy is actually green.

This is a **skill, not an agent**, on purpose: it *acts* (push/merge/deploy), and the cleanup uses
`ExitWorktree`, which only works in the main session — a subagent can't switch the parent session's
directory. Run the phases below in order, in the main session, pausing where noted.

Run the helper from the repo (worktree) root: `bash .claude/skills/caail-pr-wrapup/ship-pr.sh <sub>`.

## Preconditions (stop if any fail)

- **On a feature branch, never `main`.** Ideally a worktree created by `EnterWorktree` this session.
- **Working tree clean.** Commit first. Stashing is fine for unrelated work in progress, but never for a
  review fix: it clears the check while leaving the fix out of the diff (`reference/review-phase.md`, and
  the matching row in `reference/gotchas.md`).
- **The local gate is green.** Re-verify it now — don't ship on faith. With Node 22 (`source
  ~/.nvm/nvm.sh && nvm use 22`, or in an isolated session with Node 22 first on `PATH`, as `CLAUDE.md`'s
  Node bullet says): `pnpm --dir site test`, and when the change touches `site/**` also
  `pnpm --dir site build` and `pnpm --dir site test:e2e` for the affected specs. A red gate means the
  branch isn't ready; fix it before shipping.
- **`gh` is authenticated** (`gh auth status`).
- **If the branch touches `workers/**` at all, deploy each Worker it changes by hand before step 2**:
  `pnpm --dir workers/events run deploy` for the events Worker, `pnpm --dir workers/ask run deploy` for
  the ask Worker. No workflow deploys either, so shipping the code does not ship the change, and a push
  publishes a commit message describing behaviour that is not live yet. The ask Worker's index is built
  by hand too, after a corpus change: `pnpm --dir workers/ask run index:plan` prints the most requests a
  build sends into an index with no leftover vectors and sends nothing, so it can be read and approved, then
  `pnpm --dir workers/ask run index:build` sends it (the header of `workers/ask/scripts/build-index.ts`
  covers the first run, the credentials, and `--list-requests <n>` for a run that stops, including how
  to choose n when the stop names only a minimum). A change to the embedding settings (the model or the
  prompts) has one safe order, **deploy the Worker first, then rebuild**, which `settingsChangeNotice()`
  in `workers/ask/src/index-build.ts` explains and the build prints when it sees the settings change. Check this
  against the whole branch, not just what the review rounds edited: the re-gate table in `reference/review-phase.md` only covers
  files a *round* touched, so a branch whose original commits changed the Worker and whose rounds did not
  would otherwise never be reminded.
- **The PR body is publishable.** `caail` is a **public** repo, so the body, every commit message,
  and the branch name become world-readable, and unlike issues a **PR cannot be deleted**. Before
  composing the body, confirm every quoted path, code block and architectural detail originates in
  *this* repo — anything read from a private repo or a third party's source is not publishable, and
  paraphrase discloses as much as a quote. Nothing may describe an unpatched weakness in a live
  service; that goes to its owner privately. Full rule: **`.claude/rules/publishing.md`** (in this repo).
  **Do not expect the hook to catch it on this path.** `.claude/hooks/check-public-publish.sh` is
  registered in the committed `.claude/settings.json` and does protect anyone who clones this repo, but it
  is a PreToolUse *Bash* hook whose tripwire is anchored to `gh pr create` at command position, and step 3
  opens the PR from **inside** `ship-pr.sh`. It therefore sees nothing here: no deny, and not even the
  visibility announce. On this path you are the only check, which is why `preflight` prints the
  destination's visibility by hand.

## Procedure

### 0. Pre-flight
```bash
bash .claude/skills/caail-pr-wrapup/ship-pr.sh preflight
```
This confirms the branch/tree/auth, lists the changed paths, and predicts (from `ship-pr.sh`'s mirrored
lists, not the YAML: see step 4) **whether `test.yml`'s suites and `guards` will run on the PR** (the
checks main requires, listed in `reference/ci-paths.md`, run on every PR) and **whether `docs.yml` will
deploy on merge**, plus the routes worth verifying live (only for pages the branch keeps: a renamed or deleted
page's old route 404s once it merges). It tells you what to expect in steps 4
and 6. Then re-run the local gate (above) if you haven't this session.

### 1. Review rounds

**Read [`reference/review-phase.md`](reference/review-phase.md) now and follow it.** It is the whole phase
and it is not optional; what follows here is orientation, not a substitute for it.

Four things that are true whatever the diff, so that skipping the file is visibly wrong rather than merely
undocumented:

- **Only a PR named risky when the batch was chosen gets review rounds.** Any other PR ships on the local
  gate plus CI, and its PR body says so in one line.
- **The level is always `high`.** `/code-review high origin/main...HEAD`, level first, range named, one PR
  at a time. Neither the level nor the round count moves with the diff's shape.
- **One round, and a second only if that round's fixes changed code**, covering only those fix commits.
  There is no minimum round count, and a PR unresolved after three rounds goes to the maintainer.
- **No question goes to the maintainer per round.** A finding counts only once it has been reproduced in a
  fresh worktree. Each round's findings and duration go on the planning ticket as it finishes, the
  maintainer gets one findings list per batch, and a held PR waits for the answer. Severity is shown on
  that list and never decides anything.

### 2. Push
**Read every commit message on the branch first**, the review rounds' commits included:
`git log origin/main..HEAD`. GitHub closes an issue when a commit that reaches `main`, or the PR body, puts
a closing keyword in front of its reference. The keywords are `close`, `fix` and `resolve` in any form, and
a colon may follow one, so this repo's own `fix:` commit type is a closing keyword whenever a reference
comes straight after it. That close fires at merge, before the deploy is known to be green, which is what
step 9 exists to prevent. The rule also binds the PR title, which the merge commit carries onto `main`,
and every commit pushed after this one. **If a message breaks it, stop and tell the maintainer which
one.** The repair rewrites a commit, and for anything but the unpushed tip that is a history rewrite,
which is theirs to choose.
```bash
bash .claude/skills/caail-pr-wrapup/ship-pr.sh push
```

### 3. Open the PR
Compose the title and body yourself, then write the body to a temp file and open the PR:
```bash
bash .claude/skills/caail-pr-wrapup/ship-pr.sh open-pr "<title>" /tmp/pr-body.md
```
- **A draft PR's red gate is by design.** `open-pr` opens a ready PR. One opened as a draft instead (a
  common way to save Actions minutes) shows `test.yml`'s gate failed until it is marked ready, and that
  red is not a broken branch. The gate is a required check, and a skipped required check counts as
  passing, so on a draft it runs and fails on purpose, saying the suites run once the PR is ready for
  review. Marking it ready starts a run whose gate replaces the mark. `reference/ci-paths.md` says why;
  `reference/gotchas.md` has the row.
- **Title:** Conventional Commits, Angular flavor — `<type>(<scope>): <subject>`. CAAIL scopes:
  `papers`, `software`, `data`/`datasets`, `databases`, `resources`, `research-areas`, `site`, `docs`,
  `chore`, `fix`. Reuse the lead commit's subject when it already fits. Step 2's keyword rule binds the
  title too.
- **Body:** what changed and *why*; the research area(s)/AI method(s) or routes it touches; and the
  verification you already ran (tests/build/e2e, reviewer agents). Say **how the review went**. A PR not
  named risky says so in one line: no code-review round, the local gate it ran, and CI. A risky PR gives
  the level, **the rounds run and the range each covered** (step 5 has no other source for it), and
  whether its rounds were **done** or **held**. Say done by naming both of its conditions, never as
  "a quiet round". A held PR reaches this step only after the maintainer's answer on the batch's
  findings list, so say what was outstanding and what the answer decided, and **if the last round changed
  the diff, say that those fixes were never reviewed and why they shipped**: a body that omits that ships
  code no round has read without saying so. Write all of this here, because the body is composed here and
  step 5 checks for it: `ship-pr.sh` has no `edit` subcommand, and by step 5 the PR is already open.
  **Name every finding ticketed, declined, or still awaiting the maintainer's answer**, the last with its
  proposed disposition and each ticket by its reference in the form the next bullet gives, since a reader
  cannot tell a triaged finding from an unnoticed one and the rounds it came from are invisible to them.
  **The exception is the publishing carve-out**, defined once in the Definitions in
  `reference/review-phase.md`, which governs its own scope: this body is world-readable and permanent, and
  publishing what that carve-out withholds would breach `.claude/rules/publishing.md`.
  **Nothing will stop you**, so decide before you write it: `check-public-publish.sh` is a PreToolUse
  *Bash* hook that matches `gh pr create` at command position, and step 3 runs `gh pr create` **inside**
  `ship-pr.sh`, where the hook cannot see it. On this path there is no deny and not even the visibility
  announce. The judgment is entirely yours. If the change added a guard, state that it was seen failing on
  the defect first (step 1). **No AI attribution**: CAAIL commits and PRs never carry
  "Co-Authored-By: Claude" or "Generated with" lines.
- **Name the trackers, and close neither.** Name the planning ticket as
  `tucca-cellag/caail-planning#<ticket>`, and an issue filed on this repo that the PR resolves as
  `#<issue>`. Write each as a plain reference with no closing keyword in front (step 2 has the rule and
  the reason), since step 9 is where both are closed. Write the planning repo out in full
  every time, because a bare `#<ticket>` is this repo's own issue or PR of that number. **The reference
  only, never the ticket's contents.** The planning repo is private, so the body is written from this
  repo's own diff, and the "Publishing is irreversible" bullet in `CLAUDE.md` says what a
  `disclosure-private` label adds to that. If the work has no planning ticket, that is a process miss
  worth saying out loud rather than inventing a reference.

### 4. Watch the checks
```bash
bash .claude/skills/caail-pr-wrapup/ship-pr.sh watch-checks <pr>
```
Per `reference/ci-paths.md`, every PR runs the checks main requires, which its table lists.
`test.yml`'s suites and `guards.yml` run only when the diff touches their paths, and the deploy is
**post-merge**, so not every PR has every check. On a draft `test.yml`'s gate is red until the PR is
marked ready, and `ship-pr.sh open-pr` opens a ready one. **The paths that run the two required checks and
nothing else are enumerated once, in `reference/ci-paths.md`, and deliberately not repeated here.** That
list has already been wrong in both directions once each, so a second copy in this file is the exact
hand-typed-fact-beside-another defect the enumeration keeps causing. `preflight` computes its answer from
the `*_PATHS` lists in `ship-pr.sh`, **not from the YAML**, and `check-ci-paths.py` is the only thing that
pins those lists to the YAML. It runs in `guards.yml`, and both files that can desync the lists,
`ship-pr.sh` and the workflows, are inside that trigger set on `pull_request` and `push`. **That is
narrower than it sounds and is not a guarantee.** `guards.yml` is not a required check, so a PR can merge
with it red. A workflow that stops carrying a list fails the check while its `*_PATHS` list or wrapper
stays behind, and the check fails when `guards.yml`'s own filter misses a file it reads, both sides
included. So drift can
also predate the guard or land through a red or bypassed merge, and `preflight` states its consequence
just as confidently either way. When a check you expected is missing, open the workflow rather than
trusting either the list above or `preflight`.

The helper reads everything for the PR's **head commit, by its SHA**, and never the PR's own check
listing, which right after a push can still show the previous commit's finished checks. It lists the
head's runs once; if there are none, as right after `open-pr` or a push, it waits one interval and looks
once more. It stops with an error only if nothing is registered even then, which bounds how long it
looked rather than settling why: every PR starts `lint-papers.yml`, so either GitHub has not registered
its run yet or it started none, which it does for a PR that conflicts with its base, or whose head
commit's message carries a skip marker such as `[skip ci]` or `[skip actions]`. The error names all
three, and says that right after `open-pr` the registration lag is likeliest and its remedy is another
`watch-checks` rather than a push. It watches the newest run of each workflow, then looks once more, so a
workflow whose run registered a moment later is watched too. Then it reads each check main requires on the
head, and returns 0 only when every one completed with success. A check not passed yet gets one more look
at the head's runs still going; if it has still not passed, the helper fails, naming the check and the
commit. Right after a PR is marked ready or reopened, that can be the earlier run's check while the newer
run has not registered, and the error says to run `watch-checks` again once it has. **On a draft it says
something else.** `test.yml`'s gate fails on a draft by design, so `watch-checks` on a draft always
reaches this error: the helper reads `isDraft` there and tells the operator to mark the PR ready, not to
go looking for a defect in the branch. Last, it lists each workflow's newest run once more, and fails if
one of them failed, required check or not; a run that a newer run of its workflow replaced, such as a
draft's red gate, does not count. **If you expected the suites or a guard to run and they did not, and the
diff is not in that list, treat it as a paths gap rather than expected quiet**: that is the exact failure
`reference/ci-paths.md` documents twice over.

If a check **fails**, stop — surface it and fix the branch; do not merge red.

### 5. Confirm, then merge
**First ask GitHub what the merge will close**, since the title and the commits can have changed since
step 2: `gh pr view <pr> --json closingIssuesReferences,title,commits`. `closingIssuesReferences` is
GitHub's own list of the issues this PR closes at merge, and it must be empty. Read the title and the
commit messages against step 2's rule as well, and do not rely on that list to show a keyword in either.
If the list is not empty or a keyword turns up, do not merge: say what you found and wait for the
maintainer, as in step 2.

**Pause here.** Merging triggers the public deploy, so confirm with the user before proceeding (unless
they've already said to merge autonomously this run). Weigh **two** inputs, in this order of weight:
step 1 must have been followed for what this PR is, and "it ended" is not evidence, since every run ends
somehow.

- **Not named risky:** the body says so in one line, with the local gate it ran.
- **Risky:** the rounds ended **done** unless the PR was held, and the body names the range each round
  covered. A body claiming done needs both stop conditions, including that the last round changed
  nothing in the diff: a fix made after the last round is code no round has read, whatever the round
  count. A **held** PR needs the maintainer's answer on the batch's findings list and ships only
  as that answer says; if its last round changed the diff, the body says those fixes went unreviewed.
- **Either way**, the body names every finding ticketed, declined or awaiting an answer, since a reader
  cannot tell an unmentioned finding from an unnoticed one. **The exception is the publishing carve-out in
  the Definitions in `reference/review-phase.md`**, so a finding it withholds satisfies this check by
  being disclosed as a `disclosure-private` triage without the weakness or the endpoint named, rather than
  by being absent. An outstanding finding that appears nowhere at all fails this check like any other;
  the carve-out withholds the details, never the fact that something was triaged. Do not "fix" a failing
  check here by naming it; that publishes the weakness in a PR that cannot be deleted.

CI must be green (step 4). **An answer on the findings list is not a merge confirmation**: it settled the
findings, not merging unasked, so it never substitutes for the confirmation above, though a waiver the
user granted separately still stands. For a risky PR, a green CI is **not** a substitute for the first
input: it does not read the diff the way step 1's rounds do. **Test the tree that will land before merging**: CI has
not run on it if the base moved since the PR's last run or was switched, and marking ready starts only
`test.yml` here, so test it locally or get a run on it (`reference/gotchas.md`, row *Marking a PR ready
runs only `test.yml`*, says how, and how to tell when GitHub's merge ref is stale). Then:
```bash
bash .claude/skills/caail-pr-wrapup/ship-pr.sh merge <pr>
```
This merges with a merge commit, verifies the PR is actually `MERGED`, deletes the remote branch through
the API, and prints the **merge commit SHA** that steps 6 and 9 need. It leaves the local branch and any
worktree holding it in place for step 8 (`reference/gotchas.md` says why it passes no `--delete-branch`).

### 6. Watch the deploy
```bash
bash .claude/skills/caail-pr-wrapup/ship-pr.sh watch-deploy <merge-sha>
```
This finds the `docs.yml` run for that SHA and blocks until it finishes. Green = build + Lighthouse gate +
Deploy to Pages all passed, and *that* is a successful ship.

**When the helper reports no run, look for one yourself before going on**:
`gh run list --workflow docs.yml --commit <merge-sha>`. The helper stops looking after a short wait and
exits 0 either way, so its "no run" has two meanings. A run in that list is the deploy: watch it with
`bash .claude/skills/caail-pr-wrapup/ship-pr.sh watch-run <id>`, which watches at the helper's own
interval. An empty list means the diff deployed nothing only when `preflight`, run on the branch as it
merged, also predicted no deploy. Then there is no live site to verify in step 7,
and step 9 says so in its comment. An empty list against a predicted deploy may be a run that has not
registered yet: wait a minute or two and look once more. If it is still empty, stop and tell the
maintainer, because the prediction and the list disagree and step 7's `200` would be the old site
answering.

**Which Lighthouse categories block is deliberately not written here.** `CLAUDE.md` carries that sentence,
`site/scripts/lighthouse-gate.ts` generates it from `site/lighthouserc.json`, and a test asserts it
verbatim, so it cannot drift; a second hand-typed copy can, and this one did, calling performance blocking
when it has been warn-level since `e627e97` and scoping it to the landing page when the assertion matches
every collected URL. Read `CLAUDE.md`'s sentence, or run the generator. **If a *blocking* category fails,
stop**: read the lhci report and fix the regression rather than re-running and hoping.

### 7. Verify live
```bash
bash .claude/skills/caail-pr-wrapup/ship-pr.sh verify-live <route> [<route> ...]   # '' = homepage
```
Use the routes preflight suggested. Beyond the 200 check the helper does, add a content assertion for
what you changed — e.g. `curl -s <url> | grep` for a new heading, the corrected link target, or the
absence of a stale `./X.md` link — so you confirm the *content* shipped, not just that the page exists.

### 8. Clean up
**Check where you are first: `git branch --show-current`.** Step 5 changed nothing local: you are still
on the branch you ran it from, and the shipped branch and any worktree holding it are still here.
**This step removes nothing.** It stops this work's preview servers, leaves the managed worktree in
place, gathers evidence while changing nothing, and prints a cleanup list for the maintainer. The list
covers only what this session provably made, plus the shipped branch, and carries a command only where
the evidence for it is clean. The session runs none of the list's commands; each is the maintainer's to
run or skip. A removal takes files git cannot see, and whether git refuses one depends on state that is
easy to misread, so the commands go to the person who can see the whole machine.

- **Stop this work's preview servers.** Stopping a process is not a removal. Naming one port is not
  enough: `pnpm preview` is given a free port per run, so real leaks sit on 4370, 4399, 4402-4406 and
  anywhere else, and one worktree was found holding five at once, days old, one per e2e attempt.
  `pgrep -f 'astro.mjs (preview|dev)'` finds them regardless of port. Match `dev` as well as `preview`:
  a leaked `astro dev` is what the bogus lhci score in `reference/gotchas.md` is usually blamed on, and
  a pattern that only says `preview` reports a clean machine while one is still holding the port. `ps`
  the PIDs to see which worktree each belongs to before killing anything, since a peer session may have
  one mid-run.
- **Leave this session's managed worktree with `ExitWorktree` and `action: "keep"`**, never `remove`,
  so the session is back in the primary checkout and nothing is deleted. A worktree-isolated session,
  or one with no managed worktree, skips this.
- **Gather evidence, changing nothing.** Run `git fetch origin main` first. Find the worktrees from git
  rather than from memory, so a compacted session cannot lose one: `git worktree list --porcelain`
  prints every worktree's path. This PR's scratch worktrees are the entries whose path ends in
  `caail-pr-<n>-combined` or `caail-pr-<n>-stale`, with `<n>` this PR's number, the names the
  combined-tree test gives them (`reference/gotchas.md`), and step 1's verification worktrees, whose path
  ends in `caail-verify-<slug>-<k>`, with `<slug>` this branch's name with each `/` as `-`
  (`reference/review-phase.md`). Any other `detached` entry was not made by
  this session: name it in the report as "not made by this session", with no command. An entry marked
  `prunable` has lost its directory, wholly or in part (a purged temporary directory, say): give it no
  `cd` or status evidence, and list it on its own with `git worktree prune` as its command, which prunes
  every such entry, not only this one. The items are this session's managed worktree, this PR's scratch
  worktrees, any worktree made by hand that holds the shipped branch, any stale or superseded
  predecessor worktree or branch of this work, and the shipped local branch.

  For each worktree, run `git status --porcelain` and `git status --porcelain --ignored=matching` in it.
  The first shows tracked changes and untracked files; on a scratch worktree, tracked changes usually
  mean a gate run rewrote generated outputs. The second lists the ignored entries, but a directory that
  matches an ignore pattern comes back as one line (`!! internal-docs/`), not its contents. So for each
  such directory other than `node_modules/` and build output, list its files with
  `git ls-files --others --ignored --exclude-standard -- <dir>`, so a spec under `internal-docs/` shows
  up by name; a `*.local.md` copy already does.

  For each checkout that holds the shipped branch, the primary one included, run
  `git status --porcelain --untracked-files=no` in it.

  For each branch, run `git log --oneline origin/main..<branch>`, and
  `git cherry -v origin/main <branch>` when that lists anything. In `git cherry` output a `-` line is a
  commit whose change is already in `main`, and a `+` line is one with no equivalent there; a squash of
  several commits shows every one of them as `+`, since no single commit in `main` matches any of them.
  For the branch just shipped, a `+` line means work the PR did not carry, unless the PR was
  squash-merged, so check the PR's merge method with the maintainer. Never print `-D` for it.
- **Print the cleanup list for the maintainer**, each item named by its path or branch with its
  evidence beside it. An item gets a command only when its evidence is clean; any other item is named
  with its evidence and no command. In an order that works:
  1. Fast-forward `main` in the checkout that `git worktree list` shows on `[main]`:
     `cd <that checkout> && git merge --ff-only origin/main`. When no checkout holds `main`,
     `git fetch origin main:main` instead.
  2. For each checkout that still holds the shipped branch, when that branch's `-d` is printed (item 4),
     since `git branch -d` refuses a branch that is checked out: when its
     `git status --porcelain --untracked-files=no` printed nothing,
     `cd <that checkout> && git switch main`, or `git switch --detach origin/main` when another worktree
     holds `main`. When it printed anything, drop that checkout's switch, its worktree removal and its
     branch's `-d`, and show the status as the reason.
  3. `git worktree remove <path>`, without `--force`, for each worktree item whose
     `git status --porcelain` printed nothing, beside the ignored files by name from the evidence, which
     the removal deletes. A worktree with tracked changes or untracked files is named with its status and
     no command.
  4. `git branch -d <branch>` for each branch item whose `git log --oneline origin/main..<branch>`
     printed nothing, run in the checkout holding the updated `main`. A branch whose log lists commits is
     named with its `git log` and `git cherry -v` output and no command: while a stale `origin/<branch>`
     ref exists, `-d` compares the branch with that ref and may not stop the deletion. When item 1 used
     `git fetch origin main:main` and no checkout ends up on `main`, give `-d` its own line instead: run
     it from any checkout after the fetch. `-d` then checks the branch against its upstream while that
     remote-tracking ref exists, and otherwise against that checkout's `HEAD`, so a refusal from a
     checkout on an unrelated branch says nothing about the shipped branch.
  5. `git worktree prune`, on its own, when any entry was `prunable`.

  Beside these, name with no command every detached worktree not made by this session.
  **Mark "run only after this session has exited"** on any item that removes or switches a worktree the
  session still occupies: a worktree-isolated session's own worktree, an inherited worktree it cannot
  exit, or the primary checkout it returned to. Put those items last, each switch or removal still
  before its branch's `-d`. With the list, say plainly that the session runs none of these commands and
  that each is the maintainer's to run or skip. If `-d` or `git worktree remove` refuses, compare the
  refusal with the evidence above before reaching for `-D` or `--force`, which the session never prints
  as a default and never runs.
- **A worktree-isolated session** is refused commands aimed outside its own worktree, so it gathers
  evidence only inside that worktree. For every other item it prints the evidence commands themselves
  beside the item, marked "not yet checked", for the maintainer to run before acting on that item:
  `cd <path> && git status --porcelain` and `cd <path> && git status --porcelain --ignored=matching`
  (then the `git ls-files` listing above for a matched directory) for a worktree,
  `cd <path> && git status --porcelain --untracked-files=no` for a checkout holding the shipped branch,
  and `git log --oneline origin/main..<branch>` with `git cherry -v origin/main <branch>` for a branch.
  After them it prints the item's command with the rule above that decides it (the status printed
  nothing, or the log printed nothing), for the maintainer to run only when that rule holds. Its own
  worktree and its branch are items like any other, marked to run only after this session has exited.

### 9. Close the trackers
Do this **last**, not at merge. CAAIL only counts as shipped once the deploy is green, so a ticket closed
at merge reads as done whenever Lighthouse fails afterwards. Nothing in this procedure closes either
tracker before this step (step 2 keeps closing keywords out), so a run that stops before it leaves
finished work open on the board.

**First settle which case this ship is.** It decides whether to write anything, and what the comment
says:

- **The deploy went green and step 7 verified the live site.** The comment is "Shipped in <merge-sha>,
  live at <url>".
- **The diff deployed nothing**, which step 6 established. The comment is "Merged in <merge-sha>; the diff
  touched no deploy paths".
- **Anything else: write nothing.** A deploy that failed or was cancelled, a step 7 that did not verify,
  or a run still unaccounted for is not a finished ship. The ticket stays open until a green deploy that
  includes this merge has been verified in step 7, and this step is run then.

Then write to each tracker as a **separate command**. `check-public-publish.sh` reads one destination from
a whole command, so chaining them has the public one judged as going to the private repo, and its comment
is published unscanned.

**Every command in this step names its repo**, the ones for this repo's own issues included. `gh` otherwise
acts on the checkout's repo, which is this public one, so a planning write with no `-R` lands in public, and
a number alone does not say which repo's issue it means.

- **The planning ticket.** Read it first: `gh issue view <ticket> -R tucca-cellag/caail-planning`. Its title
  confirms the number, and what it asks for decides which form to use. When this PR met everything the
  ticket asks for, close it:
  ```bash
  gh issue close <ticket> -R tucca-cellag/caail-planning --comment "<comment>"
  ```
  When work remains on it, or you cannot tell, leave it open and record this part:
  ```bash
  gh issue comment <ticket> -R tucca-cellag/caail-planning --body "<comment>"
  ```
- **An issue filed on this repo**, when the PR resolved one:
  ```bash
  gh issue close <issue> -R tucca-cellag/caail --comment "<comment>"
  ```
  That comment is public and permanent, so it says where the work landed and nothing else.

Then read back each write, since one that landed on the wrong repo can report success too. For the
planning ticket:
```bash
gh issue view <ticket> -R tucca-cellag/caail-planning --json number,title,state,comments --jq '{number, title, state, last: .comments[-1].body}'
```
For an issue you closed on this repo:
```bash
gh issue view <issue> -R tucca-cellag/caail --json number,title,state,comments --jq '{number, title, state, last: .comments[-1].body}'
```
Each should show your comment as its last one, under the title of the work you shipped, and `CLOSED` if you
closed it. If one does not, say which and stop. For the planning ticket the write may have landed on this
public repo's issue or pull request of the same number, so look at that one too
(`gh issue view <ticket> -R tucca-cellag/caail`) and report what you found. The repair is the maintainer's.

A failure in this step is bookkeeping, not a broken deploy, because it comes **after** the irreversible
part of the ship: report exactly which tracker is out of date and let the user fix it, rather than
retrying in a loop or unwinding anything. If the branch had no planning ticket, say so plainly here. That
is `CLAUDE.md`'s "Ticket first, always" rule having been missed at the *start* of the work, and it is worth
naming so the next piece of work doesn't repeat it.

## Reference files

One level deep, read when the step that names them says to:

- [`reference/review-phase.md`](reference/review-phase.md): step 1 in full: which PRs get a round, what
  a second round covers, verifying a finding, the definitions, the round record and the batch's findings
  list, the stop rule, the re-gate matrix, and what the retired repeat rounds found while they ran.
- [`reference/ci-paths.md`](reference/ci-paths.md): the checks `main` requires, and which workflow runs on which paths, for steps 4 and 6.
- [`reference/gotchas.md`](reference/gotchas.md): symptom to meaning, read when something looks wrong.
- [`reference/ship-pr-reference.md`](reference/ship-pr-reference.md): the subcommand table and what is
  actually enforced in code.
