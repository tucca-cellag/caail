# Step 1: the review phase

> Read this in full when you reach **step 1** of `SKILL.md`. It is the whole review phase.

**One round, and a second only over what the first round's fixes changed.** That is the maintainer's
ruling of 2026-12-15, and it replaced a floor of two to three rounds each re-reading the whole diff.
**The floor is retired**, and so is "an empty round does not shorten the floor". What the repeat rounds
found while they ran is kept at the end of this file as history: the ruling supersedes the floor without
making the measurements false.

## Contents

- Which PRs get a review round, and what the rest ship on
- The level
- What each round has to do, and what a second round covers
- Verifying a finding in a fresh worktree
- **Definitions** (risky, diff-caused and pre-existing, not reproduced, the dispositions, blocking, a
  re-raise, done and held, the publishing carve-out): the single source for every load-bearing term
- Recording each round on the planning ticket
- The batch's findings list, the one place the maintainer sees the review
- Severity: classified by you, shown on the list, never acted on by the agent
- When to stop
- Closing the phase: re-running the local gate for whatever a round touched
- How to review, each rule bought with a real defect
- What the repeat rounds found while they ran, and what the rounds do not cover

## Which PRs get a review round

**Only a PR named risky gets a review round.** Which PRs are risky is named when a batch of work is
chosen, by the **owner session**: the session that chose the batch and ships its PRs. A piece of work
shipped on its own is a batch of one. The owner session is also the reviewer of record; there is no
separate review session.

**This holds for every kind of PR the repo ships**: code, docs, process tooling and the hooks alike.
The kind of change does not decide how much review it gets; whether it was named risky does.

**A PR not named risky gets no code-review round.** It ships on the local gate plus CI: the gate in
`SKILL.md`'s preconditions, matched to the paths the branch changed (tests, `parse`, `build` as
relevant; the table under "Closing the phase" below says which command covers which path). Its PR body
says so in one line, such as `Review: not named risky, so no code-review round; verified by the local
gate (pnpm --dir site test, parse) and CI.` The rest of this file is about risky PRs.

## The level

**The level is always `high`.** Every round, every diff shape:

```
/code-review high origin/main...HEAD
```

(`main` here is this repo's default branch. `ship-pr.sh` derives that name rather than assuming it, so a
fork keeps working; if `preflight` printed a different `Default:`, use that name instead of copying this
line literally.)

Run it before the push, so fixes land as ordinary commits instead of churn on an open PR. **Reviews run
one PR at a time**: a round for one PR never runs while a round for another is in progress.

**The level does not move with the diff, and neither does the round count.** A presentational change and
a parser change get the same level and the same one round. **Do not reach for a deeper level**: `ultra`
runs only when the maintainer starts it, since it is user-triggered and billed, and if you think a diff
needs something other than `high`, say so and let the maintainer decide rather than changing it quietly.
This file makes no claim about how the deeper levels behave: the review tool moves independently of this
repo, and a claim about its internals rots silently and is believed anyway.

## What each round has to do

- **Take the start time first.** Run `date -u` and `git rev-parse HEAD` immediately before the review
  command. The commit goes in the round's record as what it reviewed; the time is for working out the
  round's duration at the end and **does not go in the record itself** (see "Recording each round").
- **Round 1 over the whole branch diff.** Name the range explicitly, and put the level **first**:
  `/code-review high origin/main...HEAD`. The level is read from the first argument only, so
  `/code-review origin/main...HEAD` silently reuses whatever level was last typed in any session, and the
  PR body then claims a level that never ran. The range matters too: nothing is pushed yet, so a default
  that resolves against an upstream has none, and the fallbacks land on either `main...HEAD` or a single
  commit, which reviews one commit of a multi-commit branch.
- **Verify every finding before it counts** (the next section), then give it a disposition (see
  Definitions). Only a reproduced diff-caused finding is fixed here.
- **Commit the fixes before the next round starts.** Not at the end of the phase: both ranges below are
  commit-to-commit and **neither includes the working tree**. Don't rely on the reviewer noticing
  uncommitted work and folding it in; whether it does is its business, and the range you handed it is the
  one thing you control. Leaving a fix uncommitted matters more now that the next round reads only the
  fix commits: with none committed there are **no fix commits**, so the range you name holds nothing of
  the fix and the round's record names a range that does not contain what it was supposed to review.
  What the review tool does with such a range is its business, and this file predicts nothing about it;
  the answer is to commit first rather than to find out. The defects the fixes *introduced* are the one
  thing the next round exists to find, and an uncommitted fix keeps them out of its reach.
- **Record the round** on the planning ticket as it finishes, with `date -u` again to close its
  duration (see "Recording each round").
- **A second round runs only if the first round's fixes changed code, and it covers only those fix
  commits.** Name that range explicitly too, from the commit round 1 reviewed to the branch head:
  `/code-review high <reviewed-commit>...HEAD`. Its subject is the defects the *fixes* introduced, which
  is the one thing round 1 could not see, because it reviewed a diff that did not yet contain them. If
  round 1 changed nothing in the diff, there is no second round.
- **A third round follows the same rule over round 2's fix commits.** A PR still unresolved after three
  rounds goes to the maintainer on the batch's findings list rather than into a fourth.

## Verifying a finding

**A finding counts only once it has been run.** Verify each one in a **fresh worktree** of its own,
detached at the commit the round reviewed, so nothing in your own checkout (uncommitted work, built output,
a half-applied fix) decides the result:

```bash
git worktree add --detach "${TMPDIR:-/tmp}/caail-verify-<slug>-<k>" <reviewed-commit>
```

`<slug>` is the branch name with each `/` as `-`, and `<k>` numbers the PR's findings in the order they
were raised, so step 8 of `SKILL.md` can tell these worktrees from any other session's by name. A fresh
worktree has no `node_modules` and no generated data, so run `pnpm --dir site install --offline
--frozen-lockfile` and `pnpm --dir site parse` in it before a site test (the fresh-worktree gotcha in
`CLAUDE.md`). Leave each worktree in place when you are done with it: step 8 lists it for the maintainer.

1. **Reproduce it.** Write the smallest test or command that shows the defect (a failing test, a build or
   `parse` error, a search that finds the contradicting sentence) and run it there. It must fail at the
   reviewed commit. If it does not, the finding is **not reproduced**: record what you ran, and it does
   not count.
2. **Fix it on the branch, if it is a finding you fix** (see Definitions), and commit the fix together
   with the reproduction when the reproduction is a test, since it then ships as the guard.
3. **See the fix pass.** In the verification worktree, delete any file you wrote there for the
   reproduction (the commit now carries it), run `git -C <worktree> switch --detach <fix-commit>`, and run
   the reproduction again. It must pass. The record names the fix commit.

The quickest evidence of causation is the same reproduction run at the merge base
(`git merge-base origin/main <reviewed-commit>`): one that fails there too shows a defect that predates
this diff.

## Definitions

The terms below are load-bearing, and this is the **only** place any of them is defined. Everywhere else
in this file points here rather than restating them, because a rule written in two places gets fixed in
one of them. If you change a definition, change it here and nowhere else.

- **Risky.** A PR the owner session named risky when the batch was chosen. Only a risky PR gets review
  rounds.
- **Diff-caused and pre-existing.** The boundary is causation, not file identity. A finding this diff
  *caused* is diff-caused; one it merely *revealed* is pre-existing. "The files this session edited" is
  the wrong test in both directions: a fix in one file that breaks another **without editing it** was
  caused by this diff, while a pre-existing bug you happened to read in a file you did edit was not.
  Causation is also what keeps this consistent with "check the surfaces the diff did not touch" below:
  a contradiction this change *introduced* one click away is diff-caused, one that was already there
  is not. **No later round's range contains that first case.** Every round after the first is given the
  previous round's fix commits, so only the files those fixes edited; none of them is the wide one.
  Re-run it yourself: commit a one-file fix over a two-file base where the second file imports the
  first, and `git diff <reviewed>...<head> --name-only` names the edited file alone (run 2026-12-15).
  That is a fact about the range and **not** about what a round does with one, which is the review
  tool's business and not this file's to predict. The classification is unchanged; what reaches the
  case is the reviewer, under "check the surfaces the diff did not touch" below, and not the range.
- **Not reproduced.** A finding whose reproduction did not fail at the reviewed commit. It is recorded with
  what was run, it does not count, and it blocks nothing.
- **The dispositions.** **Fixed**, in a named commit, with the reproduction seen passing after it.
  **Ticketed**, filed as a planning ticket. **Declined**, left alone, with the reason. **Outstanding**,
  waiting on the maintainer's answer on the batch's findings list. A reproduced diff-caused finding is
  fixed here or it is outstanding: ticketing or declining one is the maintainer's call, made on the list.
  A pre-existing finding is not fixed here by default; it goes on the list as outstanding with a proposed
  disposition, usually a ticket, and the answer decides. Every ticket is filed in the private planning
  repo and never on this public one, routed as the "Issue tracker" section of `CLAUDE.md` says.
- **Blocking.** A reproduced diff-caused finding that is not fixed. The nothing-is-blocking condition
  of "When to stop" tests it, and a PR carrying one is held rather than done. **Named, not
  numbered, on purpose**: that list has been renumbered once already and this pointer was the one
  site the renumbering swept past, leaving it aimed at the condition about changes to the diff.
- **A re-raise.** A finding that reports the same defect an earlier round already recorded, wherever the
  reviewer now locates it; when you cannot tell whether it is the same defect, treat it as new. It keeps
  its earlier record and is not verified or triaged again. **There are two exceptions**, and either one
  makes it a new finding. The first is your judgement that it brings something the earlier record did not
  consider, such as an edit that bears on it; say what was new. The reviewer restating its original case
  does not count, since a round that holds no earlier findings always restates it. The second is that
  **a re-raise of a fixed finding is always verified again**, because a round that still sees the defect
  means the fix did not land or did not work.
- **Done and held**, the two ways a risky PR's rounds end. **Done**: both conditions of "When to stop"
  hold at once. **Held**: a reproduced diff-caused finding cannot be fixed here, or three rounds have run
  without the rounds being done; the PR goes on the batch's findings list as outstanding and does not
  merge until the maintainer has answered it. **Never write "a quiet round" as shorthand for done**:
  quiet carries the nothing-blocking condition alone, and a round whose fixes changed code satisfies the
  shorthand while owing the next round.
- **The publishing carve-out.** A finding describing an unpatched weakness in a live service **is filed in
  the planning repo with `disclosure-private`**, whatever else is proposed for it and before any PR body
  mentions it, and the body says only that a finding was triaged there, naming neither the weakness nor
  the endpoint. It is never merely declined, because declining leaves the weakness recorded nowhere while
  the body claims a triage that did not happen. A PR cannot be deleted, so this binds wherever the body is
  actually written, which is step 3.

## Recording each round

As each round finishes, write its record on the work's planning ticket, so the record survives a
compacted session and the batch's findings list is assembled from it rather than from memory:

```bash
gh issue comment <ticket> -R tucca-cellag/caail-planning --body-file <record-file>
```

The record holds:

- the round's number, the range it covered (the whole branch diff for round 1, the previous round's fix
  commits after that), and the commit it reviewed;
- **how long it took**, as a duration and not as two clock times: `date -u` before the review command
  and again once the findings have dispositions and the fixes are committed, with the difference going
  in the record. **No hand-typed clock time goes on a comment**, which is the rule of 2026-12-15 and is
  why this asks for a duration; GitHub stamps the comment itself, and the commit the round reviewed is
  already above, so a clock reading adds nothing a reader can use;
- every finding, with its severity, whether it is diff-caused or pre-existing, how it was verified (what
  ran, failing at which commit and passing at which) or that it was not reproduced, and its disposition,
  proposed where the maintainer has yet to answer.

From round 2 on, match each round's findings against the earlier records before verifying anything: see
**a re-raise** in Definitions.

## The batch's findings list

**Nothing in this phase is put to the maintainer round by round.** Once every risky PR in the batch has
finished its rounds, done or held, the owner session gives the maintainer **one findings list for the
batch**, assembled from the round records. For each risky PR it gives:

- the rounds run, with the range each covered, and whether its rounds were done or held, with the reason
  for a hold;
- how long each round took, as a duration;
- every finding with its severity, how it was verified, and its disposition: fixed in a named commit,
  ticketed, declined with a reason, or outstanding with the disposition proposed for it. A finding that
  was not reproduced is listed with what was run.

If the last round of a held PR changed the diff, the list says so: those fixes are code no round has read.

The maintainer's answer decides every outstanding finding, and what happens to a held PR, including
whether its rounds resume. The owner session carries the answer out: it files the tickets the answer
approves, and makes the fixes it calls for, each of which is code no round has read and goes back through
the rounds unless the answer says otherwise. **A held PR stays at step 1 until the answer arrives**,
because the answer can change its diff and decides what its body says, and a push to an open PR starts
its checks again. An answer on the list is not a merge confirmation: step 5's pause still applies.

## Severity

**Classify it, then show it.** Grade every finding yourself, as the reviewer of record, and treat the
review tool's own label as evidence rather than as the answer, because across the rounds run on earlier
versions of this phase it emitted three vocabularies (Major/Minor, High/Medium/Low, lowercase variants),
hybrids like `MEDIUM-HIGH`, and **no labels at all on two rounds**. A rule reading a field that is
sometimes absent is a rule that is sometimes undefined. State severity as a consequence ("would publish a
`disclosure-private` finding", "would merge a fix no round has read", "would cause wrong behaviour if
merged") rather than as a grade, since a consequence is checkable and a grade is an opinion.

**Severity is shown on the batch's findings list and never acted on by the agent.** Nothing in this phase
ends the rounds, forces a round or holds a PR on the strength of it. An earlier version made severity
decide outcomes and deadlocked repeatedly; do not reintroduce it.

## When to stop

**There is no minimum round count.** A risky PR's rounds are **done** when both of these hold at once:

1. **Nothing is blocking** (see Definitions), judged against every round's records and not one round's
   fresh output. A pre-existing finding does not block, and that is load-bearing: rounds keep re-finding
   the same pre-existing problems, so if each one kept the sequence alive it would never end.
2. **Nothing in the diff was changed in response to the last round.** Filing a ticket, recording a round
   and proposing a disposition are not changes to the diff; only an edit to the code under review is.
   This condition is what makes a second round necessary and what makes the last one final: a fix written
   in response to a round is code no round has read, and this is the only thing standing between that and
   a merge. It is not redundant with the nothing-is-blocking condition: a round whose findings were
   *all* pre-existing satisfies that one by construction.

So round 1 ends the rounds when it changed nothing in the diff, whatever shape the diff is and whether or
not the round was empty; a round whose fixes changed code owes the next one.

**The PR is held instead** when a reproduced diff-caused finding cannot be fixed here, or when three
rounds have run without the rounds being done. Stop reviewing it at that point and put it on the batch's
findings list as outstanding. It does not merge until the maintainer has answered the list.

**An empty round on a wide diff is a fact about the review, not about the diff.** There is no level to
raise and no further round it earns on its own, so say plainly in the body that a round came back empty
on a diff that shape rather than reporting it as assurance. An extra pass narrowed to a hot spot is a
judgement you may make on top of the round, never instead of one.

## Closing the phase

**Then close the phase properly**, because moving review before the push removed the only clean-tree
checkpoint that used to sit between editing and shipping:

- **Re-run the local gate for whatever a round touched.** Every fix made here is ungated code: the
  precondition gate was evaluated *before* step 1. Match the gate to what changed, because the mapping is
  not uniform and two of these are easy to get wrong:

  | A round touched | Re-run |
  | --- | --- |
  | `site/**` | `pnpm --dir site test`. If any e2e spec is in scope, `build` **then** `test:e2e`, in that order and never one without the other: `test:e2e` is bare `playwright test`, so `webServer` serves whatever already sits in `site/dist` and a stale build passes green against code your fix never reached. For `site/scripts/parser/**`, `site/scripts/db/**` or `site/src/content/site-config.ts`, add `parse` and commit the `site/public/api/` and `site/public/llms.txt` result, as in the NDJSON row: those paths feed the same CI sync guard (parse writes `site-config.ts`'s `SITE_URL` into both) |
  | `workers/**` | `pnpm --dir site test` (both Workers' suites run inside it). Then **deploy each changed Worker by hand before step 2**, `pnpm --dir workers/events run deploy` or `pnpm --dir workers/ask run deploy`: no workflow deploys either, so shipping the code does not ship the change, and pushing publishes a commit message describing behaviour that is not live yet. A round that changes the ask Worker's embedding settings also rebuilds its index, **after** that deploy and never before: `pnpm --dir workers/ask run index:plan` (prints the most requests a build sends into an index with no leftover vectors, and sends nothing), then `pnpm --dir workers/ask run index:build`, adding `--list-requests <n>` when a run stops: the n the stop names, or, where it names only a minimum, the vector count `wrangler vectorize info caail-ask` reports (itself a request) put through `listRequestsFor` in `workers/ask/src/index-build.ts` |
  | the committed NDJSON | `db:emit` first: it re-stamps `site/db/corpus-stamp.json` whenever the NDJSON's hash moved, and the stamp is part of the fix (a hand edit made with no emit after it needs `db:stamp` instead). Then `db:check` **and** `db:verify`, then `db:emit` again and confirm it **introduces nothing new** (the fix itself is still uncommitted, so `git diff` is non-empty by construction; what you are checking is that re-emitting adds no further Markdown change). Then `pnpm --dir site parse` and commit whatever changes under `site/public/api/`, `site/public/setup.md` and `site/public/llms.txt` (its corpus-date line), with the stamp: those are NDJSON-derived, `pnpm test` does not regenerate them, and `lint-papers.yml`'s API sync guard re-derives them in CI, so skipping this goes red at step 4 after the push. Parsing before the commit is right: the date comes from the stamp in the working tree, not from git, so the commit that lands carries the same date CI derives, and a rebase or amend that brings in no other corpus change cannot move it (one that does conflicts on the stamp: resolve it with `db:stamp --redate`, which dates it the day of the rebase, then re-parse) |
  | the curated DOI / license / related-DOI / entry-accession / entry-data-link / species / subseries inputs (`dois-manual.json`, `licenses-manual.json`, `dois-related.json`, `dataset-accessions.json`, `dataset-data-links.json`, `dataset-species.json`, `subseries.json`) | **`db:reseed-axes` first**, then the NDJSON row above. Those files are inputs that get folded into the NDJSON; until the reseed runs, the intended change is not in the DB at all, so `db:emit` produces nothing while nothing you meant to change has happened, and `db:check` passes for any of them it does not compare with its column |
  | `check-public-publish.sh` | `python3 .claude/hooks/check-public-publish.test.py` |
  | `block-generated-edits.py` | `pnpm --dir site test`. Its only coverage is `site/scripts/db/hook.test.ts`, so the publish-hook suite above does **not** exercise it. The two hooks are tested in different places; `ci-paths.md` says so too |
  | the plugin manifests (`plugin/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`) | `pnpm --dir site test`. `plugin-counts.test.ts` and `site-config.test.ts` read them; the parser does not, so `parse` has nothing to add |
  | `ship-pr.sh`, `check-ci-paths.py`, `.github/workflows/**` | `python3 .claude/skills/caail-pr-wrapup/check-ci-paths.py` |
  | canonical Markdown (`Datasets/**`, `Primers/**`, root `*.md`, `Taxonomy.md`), `skills/**`, `plugin/skills/**`, `.claude/settings.json` | `pnpm --dir site test`, **and** `pnpm --dir site parse` followed by `git diff --exit-code -- site/public/api site/public/setup.md site/public/llms.txt`. The second is not optional and `test` does not cover it: `test` never regenerates those artifacts, so the committed API JSON, `setup.md` and `llms.txt` can disagree with the model and only `lint-papers.yml`'s sync guard notices, at step 4, after the push |
  | anything not listed above | run `pnpm --dir site test` and think about which guard in `lint-papers.yml` and `test.yml` covers the path. A shape nobody listed is not a shape nothing checks |

  Note `pnpm --dir site build` rewrites tracked files under `site/public/api/` and `site/public/llms.txt`
  (its corpus-date line), so running it can dirty the tree. **Do not reflexively discard that.** Those
  files are real output: if your fix changed anything the parser reads, the new API JSON and `llms.txt` line *are* part
  of the fix and must be committed with it. Discarding them ships a stale endpoint, and nothing catches that,
  because `lint-papers.yml`'s API sync guard does not fire on `site/src/**` (bar
  `site/src/content/site-config.ts`), yet `site/src/lib/**` is imported by the parser, so a fix there can
  change the served output while leaving the guard silent. The test: re-run `build` from a clean tree at the commit before
  your fix. Whatever still differs is output your change caused; commit it. Only churn that reproduces
  identically either way is safe to discard.
- **Commit the fixes, then re-run `preflight`.** A fix left uncommitted does not ship, and the failure is
  silent in both directions: the tree you reviewed still looks correct, and the PR body truthfully says
  the finding was fixed. `preflight` is the dirty-tree check and it ran at step 0, before these edits
  existed, so it has to run again. `push` re-asserts the same three preconditions itself, but a guard you
  rely on rather than a step you take is a worse place to discover this.

## How to review, each rule bought with a real defect

- **Measure the rendered result; never trust a comment that asserts it.** A source comment claiming a
  value is not evidence about the built page, and when the two disagree the comment is the older of the
  two facts.
- **Check the surfaces the diff did not touch.** A change that states a fact on one page can contradict
  what another page one click away already says. Nothing in the diff shows you that. **From round 2 on
  this is the only thing that reaches a fix which broke a file it did not edit**, because the range
  holds only the files the fixes edited (see Diff-caused in the Definitions). So when a fix could break
  something it does not touch, open that thing and look: what you find there is an ordinary finding
  with an ordinary disposition, and what you do not look at is recorded nowhere.
- **Coverage is not absence.** axe reports zero violations *on the routes a spec visits*. A new or
  changed route that no spec visits has not been checked, and "no violations" from a suite that never
  loaded it is not a result.
- **A guard added while fixing a finding is not trusted until it has been seen failing on that defect**
  (`tucca-cellag/caail-planning#189`). A test written only against fixed code proves the code passes the
  test, which is not the claim you need. Verifying the finding is how you see it fail: the test runs in
  the verification worktree at the reviewed commit, where the defect still is, and must fail **with a
  message naming the real problem**, then passes at the fix commit. Say in the PR body that the guard was
  seen failing.
- **`db:check` / `db:verify` output belongs *in* the review of a catalog change, not instead of it.**
  Those assert referential integrity and round-tripping, which is a different question from whether the
  entry is right.

## What the repeat rounds found while they ran

**This is history, not the procedure.** The floor of two to three whole-diff rounds was retired on
2026-12-15 (the note at the top of this file). What it found while it ran is kept here because the ruling
supersedes the floor without making the measurements false, and because the one condition that survived
it, that a fix written in response to a round is code no round has read, is what these measurements are
about.

**PR #185** (one session, 2026-08-12: six files at the first pass, ten by merge). Three `/code-review
high` passes found **14 defects** on that small a diff:

- **Pass 1** found three Starlight style leaks, measured on the built page, **each contradicting a
  comment in the same file that asserted otherwise**.
- **Pass 2** found a hub surface contradicting the homepage band's central claim one click away.
- **Pass 3** found a link-in-text-block contrast failure at **2.99:1** on a route no axe spec visited,
  plus a unit test that checked presence rather than pairing and so passed while crediting one curator
  with another's ORCID.

**Two of the fourteen were introduced while fixing earlier findings**, including an accessibility
regression created by the fix for a different accessibility finding. That is the case a single pass
cannot catch by construction: it reviews a diff that does not yet contain the defect. It is why a second
round over the fix commits exists at all.

**A second measurement, 2026-12-15, while the floor still stood.** One risky PR ran five rounds against a
floor of three, and **every one of them found a real defect in the previous round's fixes**: a fix that
removed a guard; then two guards added by the next round's fixes that were themselves defective, one of
them passing in the exact failure mode it existed to detect; then, twice over, a claim left standing in
an always-loaded file that the earlier rounds had corrected in every other file carrying it. **Twice the
defect was a guard that did not guard**, which is the failure the `tucca-cellag/caail-planning#189` rule
above exists for. That PR is not open yet, so its round records are on its planning ticket rather than
here.

**What the rounds do not cover.** Every round is Claude reviewing Claude's work, and this phase has no
second model. More rounds find more of what a single pass misses. They find none of what Claude does not
see at all, so rounds that end done are not evidence about that class of error.

**What would change the rule.** The round structure is a maintainer decision, and measurements of the
kind above are what move it, in either direction. A diff that feels small is not a reason to do less than
the rule asks, and neither is a round that came back empty.
