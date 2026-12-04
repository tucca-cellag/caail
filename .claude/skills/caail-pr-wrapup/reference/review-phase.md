# Step 1: the review phase

> Read this in full when you reach **step 1** of `SKILL.md`. It is the whole review phase.

## Contents

- The level, and why depth comes from rounds rather than from it
- The floor on rounds, by blast radius
- What each round has to do
- **Definitions** (blocking, disposed of, outstanding, the four dispositions, a re-raise, review-added code, the two endings, the publishing carve-out): the single source for every load-bearing term
- The **scope gate** (per-round, out-of-scope findings), inside "What each round has to do" above
- Severity: classified by you, shown at the gates, never acted on by the agent
- When to stop: the three conditions
- The **stop gate** (post-floor, whether to keep reviewing)
- Closing the phase: re-running the local gate for whatever a round touched
- How to review, each rule bought with a real defect
- Why this is more than one pass, what the rounds do not cover, and what would change the floor


**The level is always `high`.** Every round, every diff shape:

```
/code-review high origin/main...HEAD
```

(`main` here is this repo's default branch. `ship-pr.sh` derives that name rather than assuming it, so a
fork keeps working; if `preflight` printed a different `Default:`, use that name instead of copying this
line literally.)

Then apply or triage every finding and **run it again on the updated diff**, until the stop rule below
says you are done. It has two endings, and "the findings die out" is only one of them.
Do this before the push, so fixes land as ordinary commits instead of churn on an open PR.

**Depth comes from the number of rounds, not from the level.** That is a maintainer decision, and it is
what "scale with the diff" means in this skill: a presentational change and a parser change get the same
level and a different number of passes. **Do not reach for a deeper level; add a round instead.** `ultra`
is not an option from here in any case, being user-triggered and billed, so an agent cannot run it.

(This file names no level but `high`, and makes no claim about how the deeper ones behave. That is
deliberate: the review tool moves independently of this repo, and three rounds of review on this very
change gave three different accounts of one of those levels, including whether it exists. An unverifiable
claim about another tool's internals is the kind of fact that rots silently and is believed anyway. The
rule above rests on a maintainer decision, which needs no mechanism to be true.)

**The floor on rounds comes from blast radius.** When a diff spans shapes, the widest one wins, and CAAIL
PRs span shapes routinely. **A diff that matches no row is a 2, never a 1.** Two rounds is the floor for
anything, and a shape nobody thought to list is not evidence that a change is safe.

| Diff shape | Rounds floor |
| --- | --- |
| Prose only: `.claude/` rules, agents and skill manuals (including this file), `GLOSSARY.md`, editorial prose in a canonical page | 2 |
| Structured catalog: the committed NDJSON, the curated `dois-*.json` / `licenses-manual.json` inputs, and the Markdown `db:emit` regenerates from them | 2 |
| Site code: anything under `site/src/**`, `site/e2e/**`, the parser, or `site/astro.config.mjs` (which carries the analytics beacon and its origin gate, and whose other half, the Worker, is a 3 in the row below) | 3 |
| Everything that regenerates published content or mints public ids: the DB tooling under `site/scripts/db/**` | 3 |
| Trust boundaries and guards: the Worker, the hooks, this skill's own scripts, the workflows | 3 |

**These globs are hand-typed and nothing checks them, so read them as a guide and not as an authority.**
`preflight` prints the changed-path list, which is the input you want, but it does **not** compute these
shapes: it answers which of four workflows fire, and a `site/src/**`-only diff and an editorial-prose-only
diff produce the identical `test: yes / docs: yes / lint-papers: no`. Nothing in its output separates the
3-round row from the 2-round row, so that mapping is yours to make. The machine-checked lists in
`ship-pr.sh` govern *which workflows run*, which is a different question from how much review a change
deserves; where the two disagree about a path, neither is wrong, they are answering different things. When
a diff sits on a boundary, take the deeper row.

`db:check` / `db:verify` output belongs *in* the review of a catalog change, not instead of it: those
assert referential integrity and round-tripping, which is a different question from whether the entry is
right.

**What each round has to do:**

- **Round 1 over the whole branch diff.** Name the range explicitly, and put the level **first**:
  `/code-review high origin/main...HEAD`. The level is read from the first argument only, so
  `/code-review origin/main...HEAD` silently reuses whatever level was last typed in any session, and the
  PR body then claims a level that never ran. The range matters too: nothing is pushed yet, so a default
  that resolves against an upstream has none, and the fallbacks land on either `main...HEAD` or a single
  commit, which reviews one commit of a multi-commit branch.
- **Apply or triage every finding, and default an out-of-scope one to a ticket.** Fixed, or declined with
  a stated reason. "Not acted on" and "not a defect" are different outcomes; only one is free.

  **The scope boundary is causation, not file identity.** A finding this diff *caused* is fixed here; a
  pre-existing one it merely *revealed* gets a ticket, and that is the default rather than the exception.
  Do not use "the files this session edited" as the test, because it is wrong in both directions: a fix in
  one file that breaks another **without editing it** was caused by this diff and belongs here (that is
  what round 2 is for, and the rationale block at the end of this file records an a11y fix creating a different a11y
  regression on PR #185; whether that one crossed files is not recorded, so do not cite it as though it
  were),
  while a pre-existing bug you happened to read in a file you did edit does not. Causation is also what
  keeps this consistent with "check the surfaces the diff did not touch" below: a contradiction this
  change *introduced* one click away is in scope, one that was already there is not.

  **Scope gate.** When a round produces findings you have classified as pre-existing, do not act on that
  classification alone. **Write the triage first, then ask once.** List every pre-existing finding in the
  round's triage with the disposition you propose for it, then put that whole triage to the user as a
  single `AskUserQuestion` whose two options are both answers you can act on: **accept this triage**, or
  **fix all of them here instead**. The second is deliberately the opposite of the default rather than a
  restatement of it: filing is what the bullet above already makes the default, so an option offering it
  again would give the maintainer two labels for one outcome and record nothing. Their answer is the stated reason, recorded rather than assumed. Anything
  finer grained arrives through the **Other** field, which the tool offers beside the options on every
  question, so do not spend an option on "adjust it": an option carries only its own label, and a
  maintainer selecting it would hand you a rejection with no content. Restate whatever comes back as the
  corrected triage and proceed. Do not re-prompt: a second question
  is how the option-per-finding machinery gets rebuilt, one question at a time. The one exception is an adjustment you genuinely cannot resolve, such as "ticket the first
  two" against a list with no stated order: that is a *different* question, so the guard does not reach it,
  and acting on a guessed reading is worse, because a misread disposition is silent. Ask once, narrowly.
  (Whether the prompt offers a free-text field at all is a property of the tool, **observed 2026-08-18**;
  check it rather than trusting this line, as with every other external-tool claim here.)

  Proposing before asking is what keeps this both cheap and honest. The maintainer sees every finding and
  its proposed fate together, instead of approving a label whose contents are disclosed afterwards, and
  the prompt stays two options wide however many findings a round produces. An earlier draft of this gate
  put one option per finding and needed a cap, a bundling rule, a meaning for the unselected ones and a
  resolution for contradictory submissions; four review rounds found defects in that machinery and none in
  the idea underneath it. Do not reintroduce it.

  **All four dispositions are available, and they are yours to propose** (see Definitions; a pre-existing
  finding that is simply not a defect is **refuted**, not ticketed). The bullet above insists "not
  acted on" and "not a defect" are different outcomes, so a finding may be ticketed, declined with a
  reason, or fixed here. Declining is a disposition you write into the triage, not an extra button on a
  prompt.

  **Skip the prompt when it has nothing new to ask.** No out-of-scope finding this round, no prompt. A
  **re-raise** is not re-proposed either, unless its definition's exceptions have it triaged again as a
  new finding (see Definitions). In the carried triage list, ticketed findings carry their reference
  (`tucca-cellag/caail-planning#<ticket>`) and declined ones carry the reason. Without that, every later
  round re-finds the same pre-existing problem and re-asks the identical question, which is the fatigue `tucca-cellag/caail-planning#237`'s eight-round
  run illustrates.

  Every ticket is filed in the private planning repo and never on this public one. The "Issue tracker"
  and "Triage labels" sections of `CLAUDE.md` give the routing: the `-R` flag every command needs, the
  labels every planning ticket carries, and the rule that both trackers are listed in full first. What
  they leave out is maintainer-local, as they say. A finding that names an unpatched weakness in a live
  service also gets `disclosure-private`, which the "Publishing is irreversible" bullet there defines. **Budget for what
  filing costs, and check rather than assume.** On this maintainer's machine the duplicate guard denies
  each create once and re-enumerates the tracker first, injecting that listing before it lets
  the create through, so four findings is four of those rather than one check covering the batch. Do not
  read that as a property of this repo. Unlike `check-public-publish.sh`, which *does* ship here through
  the committed `.claude/settings.json`, **that guard is
  user-global and not in this repo**, so a fresh clone has none of it, and it has been observed changing
  under a running session without any signal. The instruction is to know which of those you are on before
  a round produces several tickets, not to trust this sentence.

  This codifies what already happens rather than inventing a rule. `tucca-cellag/caail-planning#68` and `tucca-cellag/caail-planning#71` were filed
  from a review of `feat/homepage-agent-sections` instead of being fixed in it, and `tucca-cellag/caail-planning#239` and
  `tucca-cellag/caail-planning#240` were recorded as residuals from a `/code-review high` over PR #204 and deliberately left
  out of it.
- **Commit the fixes before the next round starts.** Not at the end of the phase: `origin/main...HEAD` is
  a merge-base-to-commit range and **does not include the working tree**. Don't rely on the reviewer
  noticing uncommitted work and folding it in; whether it does is its business, and the range you handed it
  is the one thing you control. So an uncommitted fix risks leaving the next round reading the pre-fix
  code, where it either re-reports what you just fixed or calls the diff sound.
  Either way the defects the fixes *introduced* are invisible to it, which is the one thing the next round
  exists to find.
- **Round 2 over the whole diff again.** Not narrowed to the files round 1 touched: the point of round 2
  is the defects the *fixes* introduced, and a bad fix does not confine its damage to its own file.
- **Carry the triage list yourself, starting with round 1's findings.** Each round is handed a range and
  a level and nothing else, so it re-derives its findings from scratch and re-raises what an earlier round
  already settled. Keep every finding with the round that raised it, its disposition and its label. From
  round 2 on, match each round's findings against the list before triaging them: see **a re-raise** and
  **review-added code** in Definitions. Where the list should live so that it survives a compacted session
  is an open question (`tucca-cellag/caail-planning#615`); until it is settled, if the list was lost and
  rebuilt from memory, say so at the stop gate. Without this, the maintainer is shown the same settled
  finding at every stop gate as though it were new; `tucca-cellag/caail-planning#605` records how that
  went over PR #261's 17 rounds against a floor of 3.
- **Round 3 and beyond, each over the whole diff as round 2 is**, until the stop rule ends it either way.

#### Definitions

The terms below are load-bearing, and this is the **only** place any of them is defined. Everywhere else
in this file points here rather than restating them. That is not tidiness. Three consecutive review rounds
on the change that introduced these gates each found a Major, and every one was the same defect: a rule
written in two places, with the fix applied to one of them. If you change a definition, change it here and
nowhere else.

- **Blocking.** A defect this diff *caused* that has been neither fixed nor refuted, **including one
  deferred to a ticket and one declined**. Only fixing or refuting clears it. Blocking items are what
  condition 2 tests; conditions 1 and 3 are separate and equally binding, so "nothing is blocking" is never
  on its own a reason to stop.
- **Disposed of.** A *pre-existing* finding, ticketed or declined. Shown at the gates for context, never
  blocking.
- **Outstanding.** Blocking items **and** disposed-of items together, which is everything a round surfaced
  and did not refute or fix. The gates display all of it; only the blocking part governs whether the
  sequence may end. **Both endings' bodies name all of it**, blocking and disposed of alike, because a
  reader cannot tell an unmentioned finding from an unnoticed one. Ending 2 additionally has to say the
  findings were shipped outstanding; ending 1 is not thereby excused from naming what it ticketed or
  declined along the way.
- **The four dispositions.** **Fixed**, changed in the diff. **Refuted**, shown not to be a defect, with
  the reason stated. **Deferred**, agreed real and filed as a planning ticket. **Declined**, agreed real and left alone.
  Only the first two clear a blocking finding. The last two leave it blocking, which is exactly why
  shipping with either is ending 2 and never ending 1.
- **A re-raise.** A finding that reports the same defect an earlier round already gave a disposition to,
  wherever the reviewer now locates it; when you cannot tell whether it is the same defect, treat it as
  new. It keeps that disposition and its blocking status, the number of rounds that have raised it goes
  up by one, and it is not triaged again. **There are two exceptions**, and either one makes it a new
  finding that replaces the earlier entry in the list. The first is your judgement that it brings
  something the earlier disposition did not consider, such as an edit that bears on it or a consequence it
  did not weigh; say what was new. The reviewer restating its original case does not count, since a round
  that holds no earlier findings always restates it. The second is that **a re-raise of a Fixed finding
  is always triaged again**, because a round that still sees the defect in the current diff means the fix
  did not land or did not work.
- **Review-added code.** Code that a review round's fix wrote. The branch's original work, including new
  work committed after round 1 started, is **in the change**. A diff-caused finding is labelled **in
  review-added code** or **in the change** when it is triaged, by your judgement of where the defect is
  (in what a fix wrote, or in what was there before), with a one-line reason. A defect a fix introduced is
  in review-added code even where it meets original code. A pre-existing finding takes no label. A label
  is given once and never recomputed, and a re-raise triaged again is a new finding, classified and
  labelled like any other. **A round's count** is the diff-caused findings it triaged that the triage
  does not refute; it is counted against the proposed triage and again if the maintainer's answer changes
  that triage. Review-added code is reviewed like the rest of the diff, and a fix can still widen the
  diff's shape as condition 1 says. It deliberately has **no row of its own
  in the floor table**: a row only sets a minimum, so it cannot end a run the maintainer keeps choosing to
  continue. The label and the count are shown at the stop gate and do nothing else.
- **The two endings.** **Ending 1**: conditions 1, 2 and 3 hold at once, so the floor is met, nothing is
  blocking, and the last round changed nothing. **Ending 2**: the maintainer answered "ship now" at the
  stop gate. There is no third. **Never write "a quiet round" as shorthand for ending 1**: it carries
  condition 2 alone, and a 3-round diff whose round 1 came back quiet satisfies the shorthand while failing
  the ending.
- **The publishing carve-out.** An outstanding finding describing an unpatched weakness in a live service
  **is filed in the planning repo with `disclosure-private`** and the body says only that a finding was triaged there,
  naming neither the weakness nor the endpoint. It reaches that finding however it was disposed of, and it
  **forces the filing**: such a finding is never merely declined, because declining leaves the weakness
  recorded nowhere while the body claims a triage that did not happen. A PR cannot be
  deleted, so this binds wherever the body is actually written, which is step 3.

**Severity: classify it, then show it.** Grade every finding yourself and treat the reviewer's own label
as evidence rather than as the answer, because across the rounds run on the change that added this section
(**at least ten by 2026-08-19**, a floor rather than a count, because nothing in the repo counts review
rounds and the number only has to be large enough to carry the point)
it emitted three vocabularies (Major/Minor, High/Medium/Low, lowercase variants), hybrids like
`MEDIUM-HIGH`, and **no labels at all on two rounds**. A rule reading a field that is sometimes absent is a
rule that is sometimes undefined.

**Severity is shown at the gates, never acted on by the agent.** It goes in the stop gate's payload beside
each finding so the maintainer can weigh it, and that is the whole of its role: nothing in this phase
withholds an option, ends a run, or forces a round on the strength of it. State severity as a consequence
("would publish a `disclosure-private` finding", "would merge below the floor", "would cause wrong
behaviour if merged") rather than as a grade, since a consequence is checkable and a grade is an opinion.

An earlier draft made severity load-bearing: three outcomes were Major by definition and a Major being
outstanding withheld the "ship now" option. It deadlocked three times, each deadlock introduced by the
repair of the last, because "a Major is outstanding" is a condition that never clears once a pre-existing
finding is ticketed. **Do not reintroduce it.** The maintainer deciding at the gate does the same work
without a rule that can contradict itself.

**When to stop.** All three conditions, not any one of them:

1. The **floor for the widest shape in the diff** has been reached, judged against the diff **as it stands
   now**, not as preflight found it at step 0. A fix can widen the shape and raise its own floor: a
   prose-only PR whose round-1 fix edits `site/src/**` is a 3-round diff from that moment on. Re-check the
   shape after each round's fixes land, since the mandated `preflight` re-run happens after the rounds have
   already stopped and is therefore too late to tell you.
2. **Nothing is blocking** (see Definitions), which is the carried set and not one round's fresh output.
   Deferring a blocking finding to
   a ticket does not satisfy this: "not acted on" and "not a defect" are different outcomes, and a round that
   surfaces three genuine defects and tickets all three has not gone quiet, it has gone unaddressed. A
   **pre-existing** defect, properly ticketed under the scope gate above, does **not** block a quiet
   round. That distinction is load-bearing rather than a nicety. Without it the scope gate makes this
   loop non-terminating, because rounds keep re-finding the same pre-existing problems and each ticketing
   keeps the sequence alive, and the symptom reads as a thorough reviewer rather than as a broken
   procedure. So do not "simplify" condition 2 back to "no defect in this diff" while the scope gate
   exists; the two were written together.
   **A diff-caused defect that was deferred rather than refuted stays outstanding**, and condition 2 is
   judged against that carried set rather than against one round's fresh output. Without that the set the
   stop gate reasons about and the set condition 2 tests are different things: a defect deferred in round
   3 and not re-derived in round 4 would make round 4 "quiet", end the run with no gate firing at all, and
   have the PR body report a quiet ending while known defects shipped unmentioned. Deferring is not
   refuting, and only refuting or fixing clears the set.
3. **Nothing in the diff was changed in response to that round.** Filing a ticket, declining a finding and
   updating the triage list are not changes to the diff and do not re-open the sequence; only an edit to
   the code under review does. Read any other way this condition never clears, since every round produces
   *some* response, which would reinstate the non-termination condition 2 was rewritten to rule out. A
   pre-existing finding the maintainer elects to fix
   here is still a fix no round has seen, so an adjustment at the scope gate electing that fix re-opens the
   sequence exactly as a diff-caused defect would. This condition is not redundant with 2, and dropping it recreates the
   failure the whole phase exists to prevent: a round whose findings were *all* pre-existing satisfies
   condition 2 by construction, so without this the run stops and ships fixes written in response to the
   last round, which is precisely what the "a finding's fix is itself unreviewed code" row in `gotchas.md` forbids.
   **This changes what termination rests on, so do not try to re-derive it later.** Before condition 3 the
   sequence ended when the *diff* went quiet. It now ends when the *maintainer* stops electing fixes,
   which still terminates, because a person choosing to keep fixing is work rather than a loop. It is a
   different argument though, and this rule cannot be proved terminating from the diff alone. It is not
   meant to be.

An empty round does not shorten the floor; it only ends the sequence once the floor is already met **and
nothing is blocking**, since condition 2 is judged against the carried set and not against one round's
fresh output. So a prose diff whose round 1 is empty still gets round 2, and a site-code or guards diff
still gets three.

**Stop gate.** Once the floor is met, ask before every further round. **One question, always the same
shape.** Propose one of the four dispositions (see Definitions) for every **blocking** finding first, the
same way the scope gate does. Disposed-of findings are shown for context and **not re-proposed**, matching
the scope gate's skip rule (including its exception for a re-raise that is triaged again), because
re-proposing them puts the same question to the maintainer every round.

**Declining or deferring a blocking finding does not clear it**, so a triage full of those is an ending 2
and must be offered as one rather than dressed up as a plan.

Then offer **two options: accept this triage and run another round, or ship now, leaving everything
outstanding unfixed and named in the body.** A finding with no ticket ends up **declined**,
agreed real and left alone; one already **deferred** keeps its reference and stays deferred, so the body names
that reference rather than reporting a filed finding as unfiled. **The publishing carve-out overrides that
default**: a finding describing an unpatched weakness in a live service is filed in the planning repo with
`disclosure-private` before the run ends, never declined, because declining would leave the weakness
recorded nowhere while the body reports a triage that did not happen. Do not report them as
**refuted**: that word is reserved for a finding shown not to be a defect, and using it here would undo the
disclosure this ending exists to force. Anything finer grained arrives through **Other**. Since condition 3 is absolute, a
triage that proposes **newly** any fix *is* another round; there is no third option where a fix proposed
here lands and the run still ends. Fixes that landed in earlier rounds are a different matter entirely:
they are why condition 3 is unmet and the gate fired at all, and "ship now" ends the run with them in the
diff, which is the ending's whole point. It fires whenever the floor is met and the run would
otherwise continue, which is any state where condition 2 or condition 3 is unmet. It never fires below the
floor.

The question carries six things, and they are what make the answer mean anything:

- **Rounds run so far, against the floor for the diff's shape re-checked now.** Re-check rather than
  reuse: a fix can widen the shape and raise its own floor, and the state right after a fix landed is
  where that happens. If the re-checked floor is no longer met, do not ask at all, and run the remaining
  floor rounds.
- **Everything outstanding, labelled blocking or disposed of** as Definitions sets those out. Get the
  labels right rather than restating them here: a diff-caused defect that was deferred *or declined* is
  blocking, and showing it as settled at the moment someone chooses whether to ship is the worst possible
  place to lose it.
- **What has changed since you last asked**, including "nothing". Someone being asked a third time should
  be able to see that it is the same question.
- **Each finding's severity**, stated as a consequence rather than a grade. This is the only place
  severity does anything, so a gate built without it has silently dropped the whole of its role.
- **Where each finding lives, the count for every round so far, and the re-raises.** Mark each
  diff-caused finding **in the change** or **in review-added code**, and give one line per round run, from
  `Round 1: 8 in the change, 0 in review-added code` to the latest, each counted as Definitions says. Then
  list each re-raise from the rounds since you last asked, once, with its disposition and the number of
  rounds that have raised it, so a refuted finding that keeps coming back stays in front of the maintainer
  without the list growing every round. Like severity, the labels, the counts and this list are shown and
  never acted on: nothing in this phase ends a run, forces a round or withholds an option because of them
  (the re-raise rule itself, in Definitions, still decides what is triaged). The labels and counts are
  here because findings moving into review-added code is the maintainer's clearest sign that further
  rounds are reviewing the review's own fixes, and nothing else in the payload shows it.
- **Whether the last round changed the diff.** If it did, say that shipping now merges code no round has
  read, and that this file's own rationale block records **two of fourteen defects as introduced by fixes
  to earlier findings**, one an accessibility regression created by the fix for a different accessibility
  finding. Give the number rather than a caution about risk; the point of asking is that they are deciding
  against it.

**Only an unambiguous "ship now" is one.** A hedged or conditional reply, "ship it once the a11y thing is
fixed", is not a ship: it is an instruction to do the condition and ask again. Read it that way even when
it plainly means "stop bothering me", because the alternative is an agent deciding a qualified yes was
close enough and merging code no round has read.

**Otherwise "ship now" is always offerable, and only a human may take it.** An agent never chooses it on the
maintainer's behalf, however small the outstanding fixes look. That is the safety property this section
rests on and it has no exceptions.

**So "never merge a fix that no round has seen" is overridable on the record rather than absolute.** That
is a deliberate change. As an absolute it makes the sequence unbounded by construction, since any fix
mandates a round and any round may find something needing a fix: by the time this rule was written, five
review rounds on this very change had reached no stopping state, because a fix was made every round. The rule now binds the agent
absolutely and binds the maintainer only with disclosure.

**The sequence ends in exactly two ways**, and the PR body says which:

1. **Ending 1**, as defined above: conditions 1, 2 and 3 holding at once. No prompt is needed to stop,
   because there is nothing to decide. Pre-existing findings ticketed or declined along the way do not prevent this ending; if they
   did, any run that filed a single ticket could never reach either ending and would match no case at all.
2. **The maintainer answers "ship now".** The body names whatever was outstanding, and if the last round
   changed the diff it also says those fixes went unreviewed and gives the reason. **Ending 2 does not skip
   "close the phase properly" below**: the last round's fixes are by construction ungated code, so re-run
   the local gate for whatever it touched, commit, and re-run `preflight` before step 2. `push` catches the
   uncommitted half of that and nothing catches the un-re-gated half.

There is deliberately no rule ending the run on the agent's own judgement, and no cap on rounds. Asking is
cheap beside a whole-diff `/code-review high`, and a maintainer who wants ten rounds may have ten.
`tucca-cellag/caail-planning#237` records eight on PR #205.

**An earlier draft split this by which condition was unmet and gave "another round" a once-per-unchanged-set
budget.** It deadlocked on the commonest run: fixes made, outstanding set unchanged because everything was
fixed rather than deferred, budget spent, and the only offerable option the one an agent may not choose.
Two cases also meant two definitions of "outstanding" and a reachable state that matched neither. One
question with a full payload does the same work without any of it. Do not reintroduce the split.

**The stop gate does not exist below the floor, and must not be added there.** Rounds 1..floor run without
*it*; the scope gate still fires in them and should, so this paragraph is about the stop gate alone.
The floor's only enforcement is that it is written unconditionally: step 1 has no `ship-pr.sh` subcommand
and nothing in CI checks it, so a prompt in front of those rounds would convert a rule into a default, and
a default gets accepted at the end of a long session, which is exactly when this stage runs. The evidence
those rounds rest on is in the rationale block at the end of this file, and the row in
`gotchas.md` refusing to collapse step 1 to a
single pass applies just as much to reaching that end through this gate.

**An empty first round on a wide diff is suspicious, not reassuring.** There is no level to raise, so the
answer is to keep going to the floor and to say plainly that a round came back empty on a diff that shape.
An extra pass narrowed to a hot spot is fine on top of a whole-diff round, never instead of one.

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
  | the curated DOI / license / related-DOI / entry-accession / entry-data-link inputs (`dois-manual.json`, `licenses-manual.json`, `dois-related.json`, `dataset-accessions.json`, `dataset-data-links.json`) | **`db:reseed-axes` first**, then the NDJSON row above. Those files are inputs that get folded into the NDJSON; until the reseed runs, the intended change is not in the DB at all, so `db:check` passes and `db:emit` produces nothing while nothing you meant to change has happened |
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

**How to review, each rule bought with a real defect:**

- **Measure the rendered result; never trust a comment that asserts it.** A source comment claiming a
  value is not evidence about the built page, and when the two disagree the comment is the older of the
  two facts.
- **Check the surfaces the diff did not touch.** A change that states a fact on one page can contradict
  what another page one click away already says. Nothing in the diff shows you that.
- **Coverage is not absence.** axe reports zero violations *on the routes a spec visits*. A new or
  changed route that no spec visits has not been checked, and "no violations" from a suite that never
  loaded it is not a result.
- **A guard added while fixing a finding is not trusted until it has been seen failing on that defect**
  (`tucca-cellag/caail-planning#189`). A test written only against fixed code proves the code passes the test, which is not the
  claim you need. **Commit the fix and the guard first**, then reproduce the defect on top of the commit,
  run the guard, confirm it fails **with a message naming the real problem**, then get back to the committed
  state with `git restore --source=HEAD --staged --worktree :/`. Use that exact form: bare `git restore` is
  a fatal error (it demands paths), `git checkout --` on an uncommitted fix destroys it with nothing to
  restore from, and `git reset --hard` / `git checkout .` throw away more than the defect. (On this
  maintainer's machine those two are also hook-denied, but that hook is user-global and **not** in this
  repo, so a fresh clone runs them unguarded. Prefer the restore form because it is narrow, not because
  something will stop you.) It restores tracked files but leaves anything new you made while
  reproducing the defect, so finish with `git clean -nd` and remove what it lists. The `-d` matters: plain
  `git clean -n` does not list untracked *directories*, while the push-time check reports them (`?? dir/`),
  so without it you can believe the tree is clean and be refused at step 2 over leftovers you thought were
  gone. Committing first is what
  makes all of this safe. Then say in the PR body that the guard was seen failing.

#### Why this is more than one pass

Read this before shortening the procedure. The rounds are not general caution: they rest on a measured
count of what one pass missed.

**The evidence that one pass is not enough** (one session, 2026-08-12, PR #185: six files at the first
pass, ten by merge). Three `/code-review high` passes found **14 defects** on that small a diff:

- **Pass 1** found three Starlight style leaks, measured on the built page, **each contradicting a
  comment in the same file that asserted otherwise**.
- **Pass 2** found a hub surface contradicting the homepage band's central claim one click away.
- **Pass 3** found a link-in-text-block contrast failure at **2.99:1** on a route no axe spec visited,
  plus a unit test that checked presence rather than pairing and so passed while crediting one curator
  with another's ORCID.

**Two of the fourteen were introduced while fixing earlier findings**, including an accessibility
regression created by the fix for a different accessibility finding. That is the case a single pass
cannot catch by construction: it reviews a diff that does not yet contain the defect. It is the sharpest
argument for round 2 existing at all, and it is why round 2 re-reads the whole diff rather than the
fixed files.

**What the rounds do not cover.** Every round is Claude reviewing Claude's work, and this phase has no
second model. More rounds find more of what a single pass misses. They find none of what Claude does not
see at all, so neither ending is evidence about that class of error.

**What would change the floor.** The floor is a maintainer decision, and the count above is what it rests
on: one session, on one PR. A better measurement of the same kind is what moves it. A diff that feels
small is not, and neither is a round that came back empty.

