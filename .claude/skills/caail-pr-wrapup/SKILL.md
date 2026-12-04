---
name: caail-pr-wrapup
description: Use when a finished, locally-green CAAIL feature branch is ready to ship. It runs the multi-round code review, pushes, opens a PR to main, watches CI, merges (after confirming), watches the GitHub Pages deploy to green, verifies the live site, cleans up the worktree/branch, and closes the planning ticket and any public issue the work resolves. Invoke whenever the user says to ship / wrap up / finish / "open a PR and merge" / "merge and deploy" a branch, asks to watch the deploy, asks to clean up a worktree after merge, or asks to close the ticket for shipped work, even if they don't name the skill. The CAAIL realization of the "Finish & Ship" stage.
---

# CAAIL PR wrap-up

## Overview

This is the **Ship stage** for CAAIL: it takes a feature branch whose work is done, committed, and
locally green, and lands it on `main` and the live site: review rounds → push → PR → checks → merge →
GitHub Pages deploy → verify → clean up → close the trackers. CAAIL
deploys only on push to `main` (via `.github/workflows/docs.yml`, which gates on Lighthouse), so
"shipped" means *merged **and** the deploy is green*, not just merged.

**Review here is a phase, not a step.** Step 1 runs `/code-review high`, applies or triages the findings,
and then **reviews again on the updated diff**, repeating until **one of** the stop rule's two endings is
reached. The level is fixed; the depth comes from the number of rounds, and `reference/review-phase.md`
is where that floor is set out in full. The one part
restated below is its default, that a diff matching no row is a 2, and it is restated because an agent that
reads only this file still has to get that right; every other part of the rule lives there alone. The reasoning,
what the rounds do not cover, and what would change the floor are there too.

**Step 1 usually does not run unattended.** It carries two *kinds* of `AskUserQuestion` pause, not two pauses, and
a run whose floor rounds come back quiet, surface no pre-existing findings *and* change nothing in the
diff fires neither and finishes without asking anything. All three matter, because **"quiet" is condition
2 alone**: a round that found a defect and fixed it is quiet while condition 3 is unmet, and a quiet round
that surfaced a pre-existing finding still fires the scope gate. Either gate can fire more than once and
neither is a budget of one, and each fires only on its own condition rather than on every round, so read
the gates rather than this sentence for when. They are the only two decisions
in the phase that belong to the maintainer rather than to the agent: whether to keep reviewing once the
floor is met (the **stop gate**) and whether a finding this diff did not cause belongs in the PR at all
(the **scope gate**). Both are prose in a phase with no mechanism, so they are worth exactly the reading
of them and no more; `reference/ship-pr-reference.md`'s opening note, that step 1 has no subcommand and
nothing in CI enforces it, says why that matters.

**The two fire at different moments, and collapsing them defeats one of them.** The **scope gate** runs at
every round's triage, *including rounds below the floor*, because a finding's disposition is decided the
moment the finding exists. The **stop gate** runs only once the floor is met, and never below it. So
"rounds 1..floor run unprompted" is true of the stop gate alone, and reading it as covering both hands the
agent back the scope decision the scope gate exists to take away from it.

The brittle, repeatable machinery lives in **`ship-pr.sh`** (in this skill's directory): pushing,
opening the PR, watching checks, merging on GitHub without touching any local branch or worktree,
finding + watching the deploy run, and curling the live routes. This manual keeps the judgment with
you: re-running the local gate, **the review rounds and when they stop**, composing the PR body,
**pausing to confirm before the merge** (it triggers a public deploy) and before removing any worktree
or branch, the worktree cleanup itself, and closing the trackers once the deploy is actually green.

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
lists, not the YAML: see step 4) **which of `lint-papers`, `test` and `guards` will run on the PR** and **whether `docs.yml`
will deploy on merge**, plus the routes worth verifying live. It tells you what to expect in steps 4
and 6. The changed-path list it prints is also what step 1 reads to pick its floor on rounds. Then re-run
the local gate (above) if you haven't this session.

### 1. Review rounds

**Read [`reference/review-phase.md`](reference/review-phase.md) now and follow it.** It is the whole phase
and it is not optional; what follows here is orientation, not a substitute for it.

Four things that are true whatever the diff, so that skipping the file is visibly wrong rather than merely
undocumented:

- **The level is always `high`.** `/code-review high origin/main...HEAD`, level first, range named. Depth
  comes from the number of rounds, never from reaching for a deeper level.
- **There is a floor on rounds, set by blast radius**, and a diff matching no row is a 2, never a 1.
- **Two `AskUserQuestion` gates live in this phase**, so it may not run unattended: a **scope gate** each
  round for findings this diff did not cause, and a **stop gate** once the floor is met for whether to keep
  reviewing. Neither is an agent's decision to take.
- **Severity is the maintainer's to weigh, never yours to act on.** Findings are graded and shown at the stop
  gate; nothing in the phase withholds an option or forces a round on the strength of a grade.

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
- **Title:** Conventional Commits, Angular flavor — `<type>(<scope>): <subject>`. CAAIL scopes:
  `papers`, `software`, `data`/`datasets`, `databases`, `resources`, `research-areas`, `site`, `docs`,
  `chore`, `fix`. Reuse the lead commit's subject when it already fits. Step 2's keyword rule binds the
  title too.
- **Body:** what changed and *why*; the research area(s)/AI method(s) or routes it touches; and the
  verification you already ran (tests/build/e2e, reviewer agents). Say **how the review went**: the
  level and how many rounds, and then **which of the stop rule's two endings this run reached**. For
  **ending 1**, say so by naming its three conditions, never as "a quiet round". **Either way give the
  rounds run against the floor for the diff's final shape**, since step 5 checks condition 1 for both
  endings and has no other source for it. For **ending 2**, say that
  the maintainer answered **"ship now"** at the stop gate, name everything left outstanding, and **if the last round changed the diff, say that those
  fixes were never reviewed and give the reason they gave**. That is the one ending that ships code no
  round has read, so a body that omits it is not merely thin, it is wrong. Write this here, because the
  body is composed here and step 5 checks for it: `ship-pr.sh` has no `edit` subcommand, and by step 5 the
  PR is already open. Findings routed to a ticket by
  the scope gate are named here too, each by its reference in the form the next bullet gives. **The publishing carve-out binds here**, where the body is
  actually written, and it is defined once in the Definitions in `reference/review-phase.md`; for it alone,
  treat "declined" and "routed to a ticket" as one category. **Any** finding declined rather than fixed,
  in any round, gets named with its reason, since a reader cannot tell a triaged finding from an
  unnoticed one and the rounds it came from are invisible to them. **The exception is the publishing
  carve-out in the Definitions in `reference/review-phase.md`**, which governs its own scope; this body is world-readable and
  permanent, and publishing what that carve-out withholds would breach `.claude/rules/publishing.md`.
  **Nothing will stop you**, so decide before you write it: `check-public-publish.sh` is a PreToolUse
  *Bash* hook that matches `gh pr create` at command position, and step 3 runs `gh pr create` **inside**
  `ship-pr.sh`, where the hook cannot see it. On this path there is no deny and not even the visibility
  announce. The judgment is entirely yours. If
  the change added a guard, state that it was seen failing on the defect first (step 1). **No AI
  attribution** — CAAIL commits and PRs never carry "Co-Authored-By: Claude" or "Generated with" lines.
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
Per `reference/ci-paths.md`, `lint-papers` runs only when the diff touches content/parser paths, and the
deploy is **post-merge**, so not every PR has every check. A PR with **no checks at all** is now a
narrow case: `guards.yml` fires on `.claude/hooks/**`, `.claude/settings.json`, this skill, and **any**
`.github/workflows/**` edit. **The check-free paths are enumerated once, in `reference/ci-paths.md`, and deliberately not repeated
here.** That list has already been wrong in both directions once each, so a second copy in this file is
the exact hand-typed-fact-beside-another defect the enumeration keeps causing. `preflight` computes its answer from the
`*_PATHS` lists in `ship-pr.sh`, **not from the YAML**, and `check-ci-paths.py` is the only thing that
pins those lists to the YAML. It runs in `guards.yml`, and both files that can desync the
lists, `ship-pr.sh` and the workflows, are inside that trigger set on `pull_request` and `push`. **That is
narrower than it sounds and is not a guarantee.** `check-ci-paths.py` builds its workflow set from the
files that *have* a `paths:` block, so a PR deleting one drops that workflow out of the comparison, prints
ALL PASS, leaves its `*_PATHS` list untouched, and merges green while `preflight` goes on predicting "no
job" for a job that now runs on everything. Nothing asserts the reverse direction, and nothing asserts that
`guards.yml`'s own filter still covers both sides. So drift can also predate the guard or land through a
red or bypassed merge, and `preflight` states its consequence just as confidently either way.
When a check you expected is missing, open the workflow rather than trusting either the list above or
`preflight`.

The helper reports "no checks reported" and proceeds when that is genuinely the case. **If you expected
a guard to run and it did not, and the diff is not in that list, treat it as a paths-filter gap rather
than expected quiet**: that is the exact failure `reference/ci-paths.md` documents twice over.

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
step 1's review rounds must have genuinely reached an ending rather than merely stopped, and "it ended" is
not evidence, since every run ends somehow. **For either ending, condition 1 must have been met**: the stop
gate never fires below the floor, so a sub-floor ship is invalid however the body labels it. **If the body
claims ending 1, additionally check conditions 2 and 3**. Condition 1 is the floor for the diff **as it
stands now**, so re-derive the shape from the final diff rather than reusing step 0's prediction, which
predates every fix. Do not use conditions 2 and 3 as a label check on an
ending 2: the gate fires when condition 2 **or** condition 3 is unmet (see the gate itself
rather than this line), so an ending 2 needs only one of them to fail and the other may well hold. Treating both as failing by construction would have you call a
correctly labelled body mislabelled, and refuse the merge over it.
**For either ending**, the body names every finding that was ticketed or declined along the way, since the
Definitions say both endings disclose all of it and a reader cannot tell an unmentioned finding from an
unnoticed one. **For ending 2** additionally, the findings left outstanding are exactly the ones the body
names and no others, and if the last round changed the diff the body also says those fixes went
unreviewed. **The exception is the publishing
carve-out in the Definitions in `reference/review-phase.md`**, so a finding it withholds satisfies this check by being
disclosed as a `disclosure-private` triage without the weakness or the endpoint named, rather than by
being absent. An outstanding finding that appears nowhere at all fails this check like any other; the
carve-out withholds the details, never the fact that something was triaged. Do not "fix" a failing check here by naming it; that publishes the weakness in a PR that
cannot be deleted. CI must be green (step 4). **A "ship now" answer is not itself an autonomous-merge waiver**: it authorised ending
the review, not merging unasked, so it alone never substitutes for the confirmation above, though a waiver
the user granted separately still stands. A green CI is **not** a substitute for the first of those:
it does not read the diff the way step 1 does. **Test the tree that will land before merging**: CI has
not run on it if the base moved since the PR's last run or was switched, and marking ready starts no
run here, so test it locally or get a run on it (`reference/gotchas.md`, row *Marking a PR ready runs
no CI*, says how, and how to tell when GitHub's merge ref is stale). Then:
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
on the branch you ran it from, and the shipped branch and any worktree holding it are still here. This
step removes them, and **nothing in it removes anything unasked.** Before any removal (a worktree by
`git worktree remove` or by `ExitWorktree` with `action: "remove"`, or a local branch by `git branch -d`
or `-D`), ask the maintainer with `AskUserQuestion`, at the moment of acting. An approval of cleanup
given earlier in the session does not stand in for it: unlike the merge in step 5, this step has no
waiver. The question names each item by its path or branch and says everything acting on it would take
with it; the bullets below say what to gather for each kind. It also names, by path, every checkout this
step would switch, and any checkout this session did not create in which it would fast-forward `main`.
One question may cover several items listed together, and whatever the maintainer does not agree to
stays. The tool offers at most four options, so with more than four items, list every one in the
session's text first, then ask with options such as "remove all" and "keep all", leaving a partial
choice to the tool's Other field.

**The order is fixed:** stop the preview servers, fetch, gather what each item would take, ask, then act:
the fast-forward, any switch, the worktree removals, and the branch deletions last, since `-d` reads the
updated `main`. A worktree-isolated session follows its own bullet at the end.

- **Stop every background preview server this work started, on whatever port it took, before anything
  is removed**, while the worktree each one runs from still exists for `ps` to show; `ExitWorktree` also
  refuses to remove a worktree a task may still be running in. Naming one port is not enough:
  `pnpm preview` is given a free port per run, so real leaks sit on 4370, 4399, 4402-4406 and anywhere
  else, and one worktree was found holding five at once, days old, one per e2e attempt.
  `pgrep -f 'astro.mjs (preview|dev)'` finds them regardless of port. Match `dev` as well as `preview`:
  a leaked `astro dev` is what the bogus lhci score in `reference/gotchas.md` is usually blamed on, and
  a pattern that only says `preview` reports a clean machine while one is still holding the port. `ps`
  the PIDs to see which worktree each belongs to before killing anything, since a peer session may have
  one mid-run.
- **Update `main`** so it matches the deploy. First `git fetch origin main`, which changes no checkout.
  `git worktree list` shows which checkout holds `main`. When none does, `git fetch origin main:main`
  updates the ref without one and needs no question. When a checkout this session created holds it, run
  `git merge --ff-only origin/main` there. When it is a checkout this session did not create, such as
  the primary checkout, the fast-forward changes files under whoever works there, so run
  `git status --porcelain --untracked-files=no` there first. If that prints nothing, put the
  fast-forward in the question with the checkout's path; if it prints anything, or the maintainer says
  no, print `cd <path> && git merge --ff-only origin/main` for them to run instead. Then check that
  `git rev-parse main` prints the same as `git rev-parse origin/main`. `git fetch origin main:main` and
  `git merge --ff-only` both refuse a non-fast-forward, so a difference means local `main` has diverged,
  or its fast-forward has not run yet. Tell the maintainer, and run every `git branch -d` below from a
  checkout detached at `origin/main` instead, which is a switch under the next bullet's rules. Never
  call the third cause of a `-d` refusal (the refusal bullet) ruled out against a stale `main`.
- **Switch a checkout only to free the branch just shipped, or to detach one at `origin/main` for `-d`
  while `main` is stale.** `git branch -d` refuses a branch that is checked out, so when the maintainer
  agreed to delete the branch just shipped and a checkout you are keeping holds it, that checkout has to
  move off it first; a worktree being removed frees its branch by going. A switch is in the question,
  with the checkout's path, because it pulls the branch out from under any other session working in that
  checkout, and one found necessary only after the question gets a question of its own. Run
  `git status --porcelain --untracked-files=no` in that checkout first. Untracked files are left out on
  purpose: a switch leaves them where they are, and git refuses the switch outright if one would be
  overwritten, so only edits to tracked files are at risk. If it prints anything, stop and tell the
  maintainer, since a switch would carry those edits onto the branch it lands on. If it prints nothing,
  run `git switch main` when no other worktree holds `main` and it matches `origin/main`, and otherwise
  `git switch --detach origin/main`. A detached checkout stays detached until the next
  `git switch <branch>`. A checkout on any other branch stays where it is.
- **A kept worktree keeps its branch.** A worktree the maintainer keeps still holds whatever branch it
  has checked out, and `git branch -d` refuses that branch ("checked out at"), so a branch is an item in
  the question only when its worktree is being removed or it has none.
- **This session's managed worktree** (made by `EnterWorktree`). `ExitWorktree` with `remove` and
  `discard_changes: true` can delete more than the gitignored files (`node_modules`, built data,
  `internal-docs/`, `*.local.md` copies): uncommitted edits, untracked files, and commits not on `main`
  can go too. So before asking, run `git status --porcelain` and `git log --oneline origin/main..HEAD`
  in the worktree, and when the log lists anything, `git cherry -v origin/main HEAD` as well (the
  refusal bullet says how to read it), and put what they print in the question. Do not gather this by
  calling `ExitWorktree` with `remove` and no `discard_changes`: with nothing to discard it does not
  refuse, it removes the worktree there and then, unasked. After a yes that saw that list, call
  `ExitWorktree` with `action: "remove"` and no `discard_changes`. If it refuses and lists what it would
  discard, compare that with what the maintainer saw, ask again about anything new, and only then call
  it with `discard_changes: true`. It returns the session to the primary checkout. While the branch
  still has its auto-name `worktree-<name>`, the remove deletes it along with the worktree, so the two
  are **one decision**: ask them as one item. If the maintainer wants that branch kept, call
  `ExitWorktree` with `action: "keep"`, which leaves both. `keep` is preferred over renaming the branch
  first so the remove skips it, because `keep` deletes nothing and does not depend on how the tool picks
  the branch it deletes. A branch already renamed to `<type>/<slug>` is not removed with the worktree,
  so it is a separate item, asked only when the worktree goes: once it is gone, delete the branch with
  `git branch -d <branch>` if the maintainer agreed, or it stays behind as a local branch whose remote
  is gone.
- **A plain branch** (no worktree): once the maintainer agrees, `git branch -d <branch>`. If it refuses,
  the refusal bullet below applies, and `-D` is never run unasked.
- **Any worktree someone made by hand**, whether it holds the branch just shipped (step 5 leaves it in
  place) or a stale or superseded predecessor of this work. The question names its path and the
  gitignored files `git worktree remove` deletes with it. Nothing else in it is at risk from that
  command: without `--force`, git refuses to remove a worktree holding modified or untracked files, so
  if it refuses, stop and tell the maintainer, and never add `--force` unasked. Once the maintainer
  agrees, `git worktree remove <path>`, then `git branch -d <branch>` for the branch it held, if the
  question covered that too. If `-d` refuses, the refusal bullet below applies here too, for a stale
  branch as much as for the one just shipped.
- **Where to run `git branch -d`, and what a refusal means.** `-d` checks the branch against its
  upstream while that remote-tracking ref exists, and against `HEAD` when the branch has none or the
  ref has been pruned. So run it in the checkout holding the updated `main`, or one detached at
  `origin/main`, and not simply wherever the session happens to be. A "not fully merged" refusal has
  three causes, and git's message does not say which. One is a commit on the branch that the PR never
  carried, which `merge` does not catch when it runs from another checkout. Another is a PR merged by
  squash or by rebase, which GitHub's merge button can do and `ship-pr.sh merge` never does, though it
  accepts a PR that is already `MERGED` however it got there; both give every commit a new SHA, so the
  work is in `main` while the branch's own commits are not. The third is a `HEAD` that lacks the merge,
  which running `-d` where this bullet says rules out, unless `main` is stale (the update bullet).
  **The last two need a branch with no live upstream.** `ship-pr.sh push` sets one with `-u`, and its
  API delete of the remote branch leaves the remote-tracking ref in place, so while that ref is still
  here `-d` compares against it and only an unpushed local commit makes it refuse. Causes two and three
  arise once the branch has no upstream (one pushed as `git push origin a:b`, say) or its
  remote-tracking ref has been pruned. Whichever the cause, do not take git's hint to use `-D`. Stop and
  ask the maintainer, who decides whether `-D` is right, and put the evidence in the question: what
  `git log --oneline origin/main..<branch>` and `git cherry -v origin/main <branch>` print. A `-` line
  in `git cherry` is a commit whose change is already in `main`, as a rebase or a one-commit squash
  leaves it; a `+` line has no equivalent there and may be a commit the PR never carried. A squash of
  several commits shows every one as `+`, since no single commit in `main` matches any of them, so on a
  squashed PR a `+` line alone does not prove a commit was lost. **`-D` is never run unasked**, on the
  branch just shipped or on a stale one.
- **From a worktree-isolated session**, the order changes. While the session sits in its worktree it
  may not act outside it, so it may not run the fast-forward, and the same line typed with `!` into
  that session is refused too. So stop the preview servers, gather and ask while still in the worktree,
  then call `ExitWorktree` (`remove` only if the maintainer agreed, `keep` otherwise). Then run the
  fast-forward, and a renamed branch's `git branch -d` if the maintainer agreed to it, where the bullets
  above say: `-d` in the checkout holding the updated `main` or one detached at `origin/main`. That is
  not necessarily the primary checkout, which may sit on an unrelated branch, since this step switches
  a checkout only for the reasons in the switch bullet. If the session still refuses them there, print
  them, in that order, for the maintainer's own terminal, each starting with a `cd` into the checkout
  holding `main` (written `<main checkout>` here):
  `cd <main checkout> && git fetch origin main && git merge --ff-only origin/main`, then
  `cd <main checkout> && git branch -d <branch>`. When no checkout holds `main`, print
  `git fetch origin main:main` as the fast-forward instead, and `cd` into any checkout of this
  repository for the rest. A worktree inherited from an earlier session is different: `ExitWorktree`
  acts only on one `EnterWorktree` made in this session, so the inherited one stays, held by the
  session until it exits. Print, for the maintainer to run in this order after the session ends, the
  fast-forward as above, then `cd <main checkout> && git worktree remove <path>`, then
  `cd <main checkout> && git branch -d <branch>`. **Whenever these commands are printed rather than
  run, print the warnings with them**, since the maintainer runs them. The remove deletes the
  worktree's gitignored files too (`node_modules`, built data, `internal-docs/`, `*.local.md` copies),
  and refuses rather than deletes modified or untracked files. If `git rev-parse main origin/main` then
  prints two different SHAs, `main` has diverged, and `-d` belongs in a checkout detached at
  `origin/main`. A "not fully merged" refusal from `-d` has the three causes in the refusal bullet, the
  last two only when the branch has no remote-tracking ref left, so before choosing `-D` they run
  `git log --oneline origin/main..<branch>` and `git cherry -v origin/main <branch>`: a `-` line's change
  is already in `main`, a `+` line has none there, and a squash of several commits shows every one as
  `+`.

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

- [`reference/review-phase.md`](reference/review-phase.md): step 1 in full: the definitions, the floor,
  the stop rule, both gates, the re-gate matrix, and the evidence for multiple rounds.
- [`reference/ci-paths.md`](reference/ci-paths.md): which workflow fires on which paths, for steps 4 and 6.
- [`reference/gotchas.md`](reference/gotchas.md): symptom to meaning, read when something looks wrong.
- [`reference/ship-pr-reference.md`](reference/ship-pr-reference.md): the subcommand table and what is
  actually enforced in code.
