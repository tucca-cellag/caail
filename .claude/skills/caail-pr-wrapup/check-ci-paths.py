#!/usr/bin/env python3
"""Assert the CI path filters stay consistent with each other and with ship-pr.sh.

`ship-pr.sh` predicts which jobs a PR will trigger, so it mirrors each workflow's
paths list. That duplication drifted three times while carrying a comment warning
that it drifts, and twice it made preflight predict "no job" where a job runs.
This is the check that comment could not be.

**A workflow's paths list** is a trigger's `paths:` filter, or the `SUITE_PATHS`
of a change-detection job: a workflow that must start on every pull request (one
holding a required check) carries no `pull_request` filter, and that job matches
the change against `SUITE_PATHS` to decide whether its suites run. test.yml is
built that way, its push filter listing the same patterns.

**The workflow list is discovered, not enumerated.** Every `.yml` in
`.github/workflows/` that carries a paths list must have a matching
`<STEM>_PATHS` variable in `ship-pr.sh` (`docs.yml` -> `DOCS_PATHS`).
Hand-listing the workflows here would reproduce, one level up, the exact defect
this script exists to catch.

Thirteen assertions, each guarding a failure this repo has actually had, or one the
change that added it could cause. The first five are about the path lists:

1. **Every pattern is a form `path_matches` can evaluate.** A set comparison
   alone would accept `**.md` or `Datasets/*.md` while `path_matches` falls
   through to a literal comparison and matches nothing — predicting "no job" for
   every file it should cover. Comparing strings without checking they are
   *interpretable* leaves the dangerous direction open. No whitespace or `#`
   either: ship-pr.sh splits its lists on whitespace, and a `#` note in
   `SUITE_PATHS` would be read as a pattern.

2. **Every paths-bearing workflow has a predictor, and every predictor a
   workflow list**, so a new workflow cannot be invisible to preflight, and a
   workflow that stops carrying a list (because it now starts on every change)
   cannot leave its old list predicting from patterns nothing pins. Fixtures
   check the second half in both directions on every run.

3. **Every list a workflow carries agrees**: its `pull_request` and `push`
   filters, and its `SUITE_PATHS`, where it has more than one. A list that
   covers a path on pull requests but not on pushes to main is the same silent
   gap one level down. Beside it, a workflow may carry one `SUITE_PATHS`, and
   not beside a `pull_request` filter, so which list decides is never unclear.

4. **Everything that deploys is also tested** (`docs.yml` paths are a subset of
   `test.yml`'s). Fully derivable from the two workflows, no curated list.

5. **Canonical content reaches both.** This is the class that produced the
   `Primers/**` bug: present in `test.yml`, absent from `docs.yml`, so a change
   was tested, merged, and never published. Assertion 4 catches the reverse
   direction; this one needs to know which paths are *content*, so
   `CONTENT_PATHS` below is hand-kept and is this script's own weak point —
   adding a canonical directory means adding it there, or the guard will confirm
   an incomplete set is complete.

The next three are not about paths. They ride along because this script
already reads `ship-pr.sh` and the workflows, and already runs in `guards.yml`:

6. **Every `gh` watch the skill runs waits at least `WATCH_FLOOR_SECONDS`.**
   The interval is structural rather than checked call by call. Every watch in
   `ship-pr.sh` goes through the `gh_watch` wrapper, whose interval is a
   literal at or above the floor, and which is `readonly -f`, so a later
   definition cannot replace it. No watch may run directly, and no call may
   give an interval of its own or pass `--`. The skill's Markdown names no
   watch at all: one a session needs runs as `ship-pr.sh watch-run`. This is
   a check of the script's text, not of what it runs: a watch whose `gh` is
   spelled through a variable or `eval` is outside it. Each
   refresh of a watch is an API call against the account's shared core limit,
   and a watch run inside the script is invisible to any hook that checks the
   commands a session types. Both of the script's watches once polled at 10
   and 15 seconds (tucca-cellag/caail-planning#855). Built-in fixtures check on
   every run that it still rejects each way past it that a review has found,
   and still accepts the forms it should.

7. **No `gh pr merge` in `ship-pr.sh` passes `--delete-branch`.** In gh
   2.106.0 the flag adds a local step after the remote merge that runs
   `git worktree remove` on a linked worktree holding the head branch, and a
   non-forced remove still deletes a worktree whose only extra files are
   gitignored, so the script deletes the remote branch through the API
   instead (tucca-cellag/caail-planning#932). The check parses nothing: it
   fails on any logical line of `ship-pr.sh` holding `--delete-branch`, and on
   any line naming both `gh` and `merge` that holds a short-flag word with a
   `d` in it (`-d`, `-md`, `-d>/dev/null`). It errs red on purpose: a false
   alarm, such as a `git branch -d` after a merge's `&&` or a `-bd` value, is
   fixed by putting the other command on its own line or rewording. The one
   limit it keeps: a flag passed through an expansion such as `"$@"`, or a
   `gh` spelled through a variable, gets past it. Fixtures check it in both
   directions on every run.

8. **Only test.yml lists `types:` under a pull request trigger, and it lists
   GitHub's defaults and `ready_for_review`.** On a draft test.yml skips its
   suites and its gate fails, so marking a PR ready has to start it; every
   other workflow runs on GitHub's defaults (opened, synchronize, reopened),
   so marking ready starts nothing there. The ship skill's gotchas row "Marking a PR ready runs only
   `test.yml`" states that as a fact, so a workflow that changes it fails here
   and names the row to update, rather than leaving a hand-typed fact beside
   the workflows unchecked. Dropping a default type fails too: GitHub would
   not start the workflow on that event, and a required check it carries
   would wait for a run that never comes. Fixtures check it in both
   directions on every run.

The last five are about how the workflows, the ship helper and this check act:

9. **test.yml's change-detection and gate steps decide as their fixtures say.**
   Both are shell in the workflow, and no run on GitHub can be had from here,
   so each runs under bash with the flags GitHub gives a `shell: bash` step.
   The change-detection step must run the suites for a path each of its
   patterns matches, give the expected answer on a fixed set of changes (which
   ship-pr.sh's `matches_any` must give too, so preflight predicts what the
   workflow does), run them on a push or a manual run, and stop on a list in
   an unsupported form. The gate must pass only when every suite the change
   needs passed, or when it needed none. A gate that passed a failed suite, or
   a matcher that dropped a pattern, would look the same as a working one
   until a pull request merged on it. On a draft the gate must fail and say
   the suites run once the pull request is ready for review.

10. **Every check main requires reports on every pull request, by a stable
    name.** The required checks are listed once, in the table under "Required
    checks on `main`" in reference/ci-paths.md, since branch protection is out
    of this check's sight. Each must be a job of that name, with no matrix and
    no expression in its name, in a workflow whose `pull_request` trigger has
    no `paths` or `paths-ignore`, a `branches` that lets main through and a
    `branches-ignore` that does not match it (read with GitHub's globs and `!`
    negation), and, if it lists `types:`, all three of GitHub's defaults. `on:`
    as a list or a string counts as each event unfiltered. Its `if:` is
    `always()` or nothing, since GitHub counts
    a skipped job as passing a required check; it needs every other job in its
    workflow, whether or not it has needs of its own, so no failure goes around
    it (a lone job, like the lint, needs nothing). No other job may
    report the same name. ship-pr.sh holds the names in one list,
    REQUIRED_CHECKS, which preflight prints and watch-checks reads on the PR's
    head; it must hold exactly the table's names, none missing, extra or
    doubled. No other line of ship-pr.sh may name one, and neither may either
    CLAUDE.md, nor this skill's Markdown outside the table's rows, so a rename
    leaves no copy behind. Each required job
    carries a comment saying its name is required, in the comment lines right
    under its job id (found by id; the name is read from the parsed YAML, so
    quoting it changes nothing), and the table and those
    comments must name the same jobs, so a row dropped from the table fails
    rather than quietly ending the check of that job. A required check whose
    workflow never starts waits forever and blocks the merge; one that skips
    passes a pull request nothing checked. Fixtures check it in both
    directions on every run.

11. **`ship-pr.sh watch-checks` passes only when every required check passed
    on the PR's head commit, and waits at most once.** Every answer it gives
    is about the head, read by its SHA. It never reads the PR's own check
    listing: right after a push that can still be the previous commit's, so a
    watch on it returns at once, green, for a commit nobody tested, and its
    watch ends once nothing listed is pending, which can be before test.yml's
    gate is even queued. Right after `open-pr` or a push GitHub may have
    registered no run for the head yet, and every PR does get one. Each gh call
    counts against a rate limit every session on the account shares, so the
    helper looks a bounded number of times and never polls: it lists the
    head's runs once, waits one interval (no shorter than a watch refreshes,
    60 s) if there are none, and looks once more; it stops only if still
    nothing is registered. It watches the newest run of each workflow by id,
    looks once more for a run that registered later, then reads each required
    check on the head and passes only on `completed success`. One not passed
    yet gets one bounded step: the head's newest runs still going are watched
    and the checks read once more. The verdict on the other runs comes from the
    newest run of each workflow, listed once more, so a run a newer one of its
    workflow replaced (a draft's red gate) never decides it. The real script
    runs here with gh and sleep stubbed as shell functions, through the cases
    in WATCH_CHECKS_CASES, among them a listing that shows every check passed
    but the gate, one that shows the previous commit's green checks while the
    head has no run, a draft's failed run replaced by the ready run, and a
    required check not passed while the PR is still a draft. It
    must never read the listing, wait under WATCH_FLOOR_SECONDS, wait more than
    once, list the runs more than WATCH_CHECKS_MOST_LISTS times, make more than
    a fixed number of other gh calls, or watch one run twice. The stub does
    not run the jq filters the helper passes gh, so which run of a workflow
    counts as its newest, and how a check run's state is read, are outside
    this check.

12. **guards.yml starts on every file this check reads.** This check runs only
    in guards.yml, so a file it reads that guards.yml does not start on (the
    two CLAUDE.md files, for the name-copy part of assertion 10) can change in
    a pull request that never runs it, which merges green and leaves the next
    pull request that does run it red. Matched with ship-pr.sh's matches_any.

13. **`ship-pr.sh preflight` suggests a route only for a page the head still
    has.** Its changed paths list both sides of a rename, which the suite
    prediction needs, but a renamed or deleted page's old route 404s once the
    branch merges. The real script runs here with gh and git stubbed, on a
    rename, a deletion, an edit and a change with no page, and must name every
    required check in each. Its changed-path header counts paths, so it must
    say a renamed file is listed at its old and its new path, or one rename
    reads as two files changed.

The ship-pr.sh comparison is deliberately a set comparison of pattern strings
rather than a glob evaluation: it asks the question that keeps going wrong
("do these name the same things") without reimplementing GitHub's matching
semantics, where a subtle error would turn an obviously stale predictor into a
confidently wrong one. `path_matches` owns the semantics; assertion 1 keeps the
patterns inside what it understands, and assertion 9 holds the workflow's own
matcher to the same answers on a fixed set of changes.

Run from anywhere:  python3 .claude/skills/caail-pr-wrapup/check-ci-paths.py
"""
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

try:
    import yaml
except ImportError:  # pragma: no cover - fail loudly rather than skip
    sys.exit(
        "check-ci-paths: PyYAML is required and missing. This check must not be "
        "skipped silently; install it (`pip install pyyaml`) or fix the runner image."
    )

ROOT = Path(__file__).resolve().parents[3]
WORKFLOWS = ROOT / ".github" / "workflows"
SHIP_PR = Path(__file__).resolve().parent / "ship-pr.sh"

# Repo-root canonical content that the site renders. A change to any of these
# must both be tested and reach a reader. See assertion 5 on why this one list
# cannot be derived.
CONTENT_PATHS = ["site/**", "*.md", "ResearchAreas/**", "Methods/**", "Datasets/**", "Primers/**"]

# The least a watch may wait between refreshes (assertion 6).
WATCH_FLOOR_SECONDS = 60
# ship-pr.sh's one gh watch wrapper. Its interval is a literal, checked here.
WATCH_WRAPPER = re.compile(r'gh_watch\(\) \{ gh "\$@" --interval (\d+); \}')
WATCH_WRAPPER_FORM = 'gh_watch() { gh "$@" --interval <seconds>; }'
WATCH_WRAPPER_READONLY = re.compile(r"readonly\s+-f\b.*\bgh_watch\b")
# The skill's own Markdown, which tells a session what to type.
SKILL_DIR = Path(__file__).resolve().parent
SKILL_MARKDOWN = [
    SKILL_DIR / "SKILL.md",
    *sorted((SKILL_DIR / "reference").glob("*.md")),
]

# A gh watch: `gh run watch`, or `gh pr checks` with `--watch`, anywhere in the
# text, so a prompt, an env prefix, an earlier command or a global flag between
# `gh` and the subcommand does not hide one. A `gh_watch` call does not match,
# since `\b` finds no boundary between `gh` and `_`.
WATCH_CMD = re.compile(r"\bgh\b.*(?:\brun\s+watch\b|\bpr\s+checks\b.*--watch\b)")
# Every form gh accepts an interval in: `--interval 60`, `--interval=60`,
# `-i 60`, `-i=60`, `-i60`.
INTERVAL_FLAG = re.compile(r"(?<!\S)(?:--interval(?:=|\s+)|-i(?:=|\s*))(\S+)")
# A definition of the wrapper anywhere in a line, in either form bash takes.
WRAPPER_DEF = re.compile(r"(?<![\w$-])(?:function\s+gh_watch\b|gh_watch\s*\(\s*\))")
# A call of the wrapper anywhere in a line.
WRAPPER_CALL = re.compile(r"(?<![\w$-])gh_watch\s+[^\s(]")

# The words that make a line a gh merge line (assertion 7). `\b` finds no
# boundary in `gh_watch` or `mergeCommit`, so neither counts.
GH_WORD = re.compile(r"\bgh\b")
MERGE_WORD = re.compile(r"\bmerge\b")
# A short-flag word holding `d`: a `-` that follows neither `-` nor a word
# character, then letters including `d`. It matches `-d`, `-md`, `-rd`, and the
# `-d` of `-d>/dev/null`, `-d;` or `-d)`, but not `--merge` or `-R`.
SHORT_D_WORD = re.compile(r"(?<![-\w])-[A-Za-z]*d[A-Za-z]*")
# Where a failure points, so the message says why rather than only what.
MERGE_ROW = 'reference/gotchas.md, row "ship-pr.sh merge passes no --delete-branch"'

# The pull request triggers whose `types:` decide whether marking a PR ready
# starts a run (assertion 8), the row that says which workflows it starts, the
# workflows that list `ready_for_review` (each skips its jobs on a draft), and
# the types GitHub starts a workflow on when it lists none.
PR_TRIGGERS = ("pull_request", "pull_request_target")
READY_ROW = (
    'gotchas row "Marking a PR ready runs only `test.yml`" (reference/gotchas.md)'
)
READY_WORKFLOWS = {"test.yml"}
DEFAULT_TYPES = ("opened", "synchronize", "reopened")

# The three pattern forms ship-pr.sh's `path_matches` implements, and no others.
# No whitespace or `#` in a pattern either: ship-pr.sh splits its lists on
# whitespace, and a `#` line in a change-detection job's list is a note that
# the job would refuse.
SUPPORTED = (
    re.compile(r"^\*\.md$"),            # bare *.md — GitHub scopes it to the ROOT
    re.compile(r"^[^*?!\[\]\s#]+/\*\*$"),  # prefix/** subtree
    re.compile(r"^[^*?!\[\]\s#]+$"),       # a literal path
)

TRIGGERS = ("pull_request", "push")

# The step env var a change-detection job matches a pull request's change
# against: one pattern per line, in the same forms. A workflow whose
# `pull_request` trigger carries no `paths:` and that holds such a job starts on
# every pull request and lets that job decide whether its suites run.
JOB_LIST_ENV = "SUITE_PATHS"
# test.yml's gate job, whose one step sums up the suites (the script fixtures
# below run it), and the env names that step reads.
GATE = ("test.yml", "gate")
GATE_ENV = ("DRAFT", "CHANGES", "SUITES", "RESULTS")
# The diff the change-detection step must ask git for: the merge commit GitHub
# tests against its first parent, the base it merges into. --no-renames lists
# both sides of a rename: with rename detection on, a file moved out of a suite
# path is listed only by its new path, and the suites would skip.
CHANGES_DIFF = "diff -z --name-only --no-renames HEAD^1 HEAD"

# The checks main requires (assertion 10) are listed once, in a table under this
# heading in reference/ci-paths.md: check name, workflow, job id, each in
# backticks. Branch protection lives on GitHub, out of this check's sight, so
# that table is the record the maintainer sets it from.
CI_PATHS_MD = SKILL_DIR / "reference" / "ci-paths.md"
REQUIRED_HEADING = re.compile(r"^## Required checks on `main`[ \t]*$", re.MULTILINE)
REQUIRED_ROW = re.compile(
    r"^\| `([^`]+)` \| `([^`]+\.ya?ml)` \| `([^`]+)` \|", re.MULTILINE
)
# ship-pr.sh holds those names once too, in this list, which preflight prints
# and watch-checks reads on the PR's head commit (assertion 10).
REQUIRED_LIST = re.compile(
    r"^readonly -a REQUIRED_CHECKS=\(([^()]*)\)[ \t]*(?:#.*)?$", re.MULTILINE
)


def var_name(stem: str) -> str:
    """docs -> DOCS_PATHS, lint-papers -> LINT_PAPERS_PATHS."""
    return stem.upper().replace("-", "_") + "_PATHS"


def workflow_files() -> list[Path]:
    """Both extensions: GitHub runs `.yaml` workflows identically to `.yml`, and a
    `.yaml` one slipping past this glob would be invisible to every assertion
    below — the same 'confirms an incomplete set is complete' failure the
    CONTENT_PATHS caveat warns about, in the part that claims to be derived."""
    return sorted(list(WORKFLOWS.glob("*.yml")) + list(WORKFLOWS.glob("*.yaml")))


def job_list_key(job: str) -> str:
    """The name a change-detection job's list goes by beside a trigger's."""
    return f"jobs.{job} {JOB_LIST_ENV}"


def parse_job_list(text: str) -> list[str]:
    """A change-detection list's patterns: each non-empty line, as written.

    No trimming and no comment syntax, exactly as the job reads it, so a
    stray space or a `#` note reaches assertion 1 as an unsupported pattern.
    """
    return [line for line in text.split("\n") if line != ""]


def workflow_lists(name: str, doc) -> tuple[dict[str, list[str]], list[str], list[str]]:
    """({source: patterns}, [paths-ignore uses], [problems]) for one workflow.

    Sources are the `pull_request` and `push` triggers' `paths:` and any
    change-detection job's `SUITE_PATHS`. `paths-ignore` is reported rather
    than skipped: ship-pr.sh's matcher model has no way to express negation, so
    a workflow filtered that way cannot be predicted at all. Silently treating
    it as filterless is how it would become invisible.
    """
    found: dict[str, list[str]] = {}
    negated: list[str] = []
    problems: list[str] = []
    # PyYAML resolves the bare key `on:` to the boolean True (YAML 1.1 tag).
    trig = doc.get("on", doc.get(True)) if isinstance(doc, dict) else None
    if not isinstance(trig, dict):
        return found, negated, problems
    for ev in TRIGGERS:
        block = trig.get(ev)
        if not isinstance(block, dict):
            continue
        if isinstance(block.get("paths-ignore"), list):
            negated.append(f"{name} [{ev}]")
        if isinstance(block.get("paths"), list):
            found[ev] = block["paths"]
    jobs = doc.get("jobs") if isinstance(doc.get("jobs"), dict) else {}
    for job_id, job in jobs.items():
        steps = job.get("steps") if isinstance(job, dict) else None
        for step in steps if isinstance(steps, list) else []:
            env = step.get("env") if isinstance(step, dict) else None
            if not isinstance(env, dict) or JOB_LIST_ENV not in env:
                continue
            text = env[JOB_LIST_ENV]
            if not isinstance(text, str):
                problems.append(
                    f"{name}: jobs.{job_id} sets {JOB_LIST_ENV} to something other "
                    "than a block of lines"
                )
                continue
            if job_list_key(job_id) in found:
                problems.append(f"{name}: jobs.{job_id} sets {JOB_LIST_ENV} twice")
                continue
            found[job_list_key(job_id)] = parse_job_list(text)
    job_keys = [k for k in found if k.startswith("jobs.")]
    if len(job_keys) > 1:
        problems.append(
            f"{name}: {len(job_keys)} jobs set {JOB_LIST_ENV}, so which one decides "
            "what a pull request runs is unclear"
        )
    if job_keys and "pull_request" in found:
        problems.append(
            f"{name}: its pull_request trigger filters on paths and a job matches "
            f"{JOB_LIST_ENV} too. Keep one: a filtered workflow does not start on "
            "every pull request, which is what the job exists for"
        )
    return found, negated, problems


def load_filters() -> tuple[dict[str, dict[str, list[str]]], list[str], list[str]]:
    """({workflow: {source: paths}}, [paths-ignore uses], [problems])."""
    out: dict[str, dict[str, list[str]]] = {}
    negated: list[str] = []
    problems: list[str] = []
    for wf in workflow_files():
        found, neg, probs = workflow_lists(wf.name, yaml.safe_load(wf.read_text()))
        negated += neg
        problems += probs
        if found:
            out[wf.name] = found
    return out, negated, problems


def deciding(evs: dict[str, list[str]]) -> str:
    """The source that decides what a pull request runs, else the first.

    Assertion 3 holds every list a workflow carries equal, so this picks which
    one to name in a message rather than which one is right.
    """
    for key in evs:
        if key == "pull_request" or key.startswith("jobs."):
            return key
    return next(iter(evs))


def declared(var: str) -> list[str] | None:
    """Pull `VAR='a b c'` out of ship-pr.sh without sourcing it."""
    m = re.search(rf"^{var}='([^']*)'", SHIP_PR.read_text(), re.MULTILINE)
    return m.group(1).split() if m else None


def wrapper_state(stem: str) -> tuple[str, bool, bool]:
    """(function name, is it defined?, does preflight call it?).

    A pattern list with no wrapper, or a wrapper preflight never calls, leaves
    the prediction silently absent while every set comparison still passes. The
    variable existing is not the property that matters; being *read* is.
    """
    fn = "matches_" + stem.replace("-", "_")
    src = SHIP_PR.read_text()
    defined = re.search(rf"^{fn}\s*\(\)", src, re.MULTILINE) is not None
    called = re.search(rf"^\s+{fn}\s+\"\$p\"", src, re.MULTILINE) is not None
    return fn, defined, called


# A pattern list in ship-pr.sh, and a predictor wrapper. `matches_any` is the
# matcher every wrapper calls, not a predictor of its own.
PATHS_VAR = re.compile(r"^([A-Z][A-Z0-9_]*_PATHS)=", re.MULTILINE)
WRAPPER_FN = re.compile(r"^(matches_\w+)\s*\(\)", re.MULTILINE)
MATCHER_HELPERS = {"matches_any"}


def orphan_problems(src: str, stems: set[str]) -> list[str]:
    """Pattern lists and wrappers in a ship-pr.sh source that mirror no workflow.

    `stems` are the workflows that carry a paths list. The assertion above
    looks only from a workflow to ship-pr.sh, so a workflow that stops carrying
    a list (because it now starts on every change) drops out of it, and its
    old list goes on predicting from patterns nothing pins.
    """
    problems = []
    lists = {var_name(stem) for stem in stems}
    wrappers = {"matches_" + stem.replace("-", "_") for stem in stems}
    for var in sorted({m.group(1) for m in PATHS_VAR.finditer(src)} - lists):
        problems.append(
            f"{var} mirrors no workflow: no workflow named for it carries a paths "
            "list, so preflight predicts from patterns nothing pins. If that "
            "workflow now starts on every change, delete the list, its matches_* "
            "wrapper and its call in cmd_preflight, and have preflight say so"
        )
    found = {m.group(1) for m in WRAPPER_FN.finditer(src)}
    for fn in sorted(found - wrappers - MATCHER_HELPERS):
        problems.append(
            f"{fn}() predicts for no workflow: no workflow named for it carries a "
            "paths list"
        )
    return problems


def report(label: str, left: list[str], right: list[str],
           left_name: str, right_name: str) -> bool:
    only_left = sorted(set(left) - set(right))
    only_right = sorted(set(right) - set(left))
    if not only_left and not only_right:
        print(f"  [PASS] {label}")
        return True
    print(f"  [FAIL] {label}")
    for p in only_left:
        print(f"           in {left_name} but not {right_name}: {p}")
    for p in only_right:
        print(f"           in {right_name} but not {left_name}: {p}")
    return False


def contains(label: str, superset: list[str], required: list[str], detail: str) -> bool:
    missing = sorted(set(required) - set(superset))
    if not missing:
        print(f"  [PASS] {label}")
        return True
    print(f"  [FAIL] {label}")
    for p in missing:
        print(f"           {detail}: {p}")
    return False


def logical_lines(src: str) -> list[str]:
    """A shell source's commands, each joined with any line it continues onto.

    A trailing backslash continues a line, so a command split across lines is
    read whole. A whole-line comment is dropped, since it ends at its newline
    whatever it ends in. A trailing comment is kept: telling its `#` from one
    inside quotes would take a shell parser, and keeping it errs toward a red
    run, never toward a missed watch.
    """
    out: list[str] = []
    buf = ""
    for line in src.splitlines():
        if not buf and line.lstrip().startswith("#"):
            continue
        if line.endswith("\\"):
            buf += line[:-1] + " "
            continue
        out.append(buf + line)
        buf = ""
    if buf:
        out.append(buf)
    return out


def watch_problems(src: str) -> list[str]:
    """What breaks assertion 6 in a ship-pr.sh source; empty when nothing does.

    The interval is structural rather than checked call by call. `gh_watch` is
    defined once, as WATCH_WRAPPER_FORM with a literal at or above the floor,
    and made `readonly -f` after that, so a later definition, however written,
    cannot replace it. No line may run a gh watch directly, and no call may
    give an interval of its own, whichever of two gh would take, or pass `--`,
    which would turn the wrapper's interval into an argument. Those last two
    hold intent, not the floor: gh is reported to keep the last interval it is
    given and to refuse an extra argument, either of which would make them
    redundant, and this check relies on neither.
    """
    problems = []
    lines = [line.strip() for line in logical_lines(src)]
    defs = [i for i, line in enumerate(lines) if WRAPPER_DEF.search(line)]
    wrapper = WATCH_WRAPPER.fullmatch(lines[defs[0]]) if len(defs) == 1 else None
    if not wrapper:
        found = " | ".join(lines[i] for i in defs) or "nothing"
        problems.append(
            f"the watch wrapper must be defined once, as {WATCH_WRAPPER_FORM}, "
            f"and is defined as: {found}"
        )
    elif int(wrapper.group(1)) < WATCH_FLOOR_SECONDS:
        problems.append(
            f"gh_watch waits {wrapper.group(1)} s, "
            f"under the {WATCH_FLOOR_SECONDS} s floor"
        )
    readonly = [i for i, line in enumerate(lines) if WATCH_WRAPPER_READONLY.match(line)]
    if len(readonly) != 1 or not defs or readonly[0] < defs[0]:
        problems.append(
            "readonly -f gh_watch must follow the wrapper's definition, "
            "once, or a later definition could replace it"
        )
    calls = [
        line
        for line in lines
        if WRAPPER_CALL.search(line)
        and not WRAPPER_DEF.search(line)
        and not WATCH_WRAPPER_READONLY.match(line)
    ]
    if not calls:
        problems.append(
            "no gh_watch call in ship-pr.sh, so this assertion read nothing"
        )
    for call in calls:
        if given := INTERVAL_FLAG.findall(call):
            problems.append(
                f"a gh_watch call gives its own interval ({', '.join(given)}): {call}"
            )
        if re.search(r"(?<!\S)--(?!\S)", call):
            problems.append(
                f"a gh_watch call passes --, which makes the interval an argument: "
                f"{call}"
            )
    for line in lines:
        if WATCH_CMD.search(line):
            problems.append(f"a gh watch that does not go through gh_watch: {line}")
    return problems


def markdown_watch_problems(name: str, text: str) -> list[str]:
    """What breaks assertion 6 in the skill's Markdown; empty when nothing does.

    The skill's Markdown names no gh watch, not even with an interval: a watch a
    session needs runs as `ship-pr.sh watch-run`, so its interval is the
    wrapper's. That leaves no interval to parse, which is where every earlier
    version of this check let a watch through. Only code is read, since code is
    what a session types and prose may use the same words: each paragraph's
    inline code spans, its lines joined first so a span wrapped across lines is
    read whole, and each fenced block, its continued lines joined.
    """
    problems = []

    def check(n: int, code: str) -> None:
        if m := WATCH_CMD.search(code):
            problems.append(
                f"{name}:{n}: names a gh watch, where the skill should point "
                f"at ship-pr.sh watch-run: {code[m.start() :]}"
            )

    def flush_paragraph() -> None:
        for span in re.findall(r"`([^`]+)`", " ".join(para)):
            check(start, span)
        para.clear()

    para: list[str] = []
    fence: list[str] = []
    in_fence = False
    start = 0
    for n, line in enumerate([*text.splitlines(), ""], 1):
        if line.lstrip().startswith("```"):
            if in_fence:
                for code in logical_lines("\n".join(fence)):
                    check(start, code)
                fence.clear()
            else:
                flush_paragraph()
                start = n
            in_fence = not in_fence
        elif in_fence:
            fence.append(line)
        elif line.strip():
            if not para:
                start = n
            para.append(line.strip())
        else:
            flush_paragraph()
    return problems


def merge_problems(src: str) -> list[str]:
    """What breaks assertion 7 in a ship-pr.sh source; empty when nothing does.

    Deliberately over-strict, and it parses nothing, so there is no parser for
    a flag to slip past: any `--delete-branch`, and any short-flag word with a
    `d` on a line naming `gh` and `merge`, fails.
    """
    problems = []
    merge_lines = 0
    for line in (line.strip() for line in logical_lines(src)):
        names_merge = bool(GH_WORD.search(line) and MERGE_WORD.search(line))
        merge_lines += names_merge
        if "--delete-branch" in line:
            problems.append(
                "names --delete-branch, which ship-pr.sh must never pass to gh pr "
                "merge: in gh 2.106.0 it removes a linked worktree holding the head "
                f"branch, gitignored files and all ({MERGE_ROW}). This check errs red "
                f"on purpose; reword a line that only mentions the flag: {line}"
            )
        if names_merge:
            for m in SHORT_D_WORD.finditer(line):
                problems.append(
                    f"a line naming gh and merge holds the short flag word "
                    f"{m.group()!r}, which may be -d, --delete-branch's short form "
                    f"({MERGE_ROW}). This check errs red on purpose; put another "
                    f"command's -d on its own line, or reword: {line}"
                )
    if not merge_lines:
        problems.append(
            "no line in ship-pr.sh names both gh and merge, so this assertion read "
            "nothing"
        )
    return problems


# Assertion 6 run on sources built here rather than on the repo's own files, so
# it is tested in both directions: a check that matched nothing, or matched too
# loosely, would still pass on today's ship-pr.sh. Each rejected source differs
# from the accepted one by the one change its label names, and the problem it
# must report is named by a phrase from the message.
WRAPPER = 'gh_watch() { gh "$@" --interval 60; }'
READONLY = "readonly -f gh_watch  # a trailing comment is allowed\n"
GOOD_SH = f"""\
{WRAPPER}
{READONLY}cmd_watch_checks() {{
  gh_watch pr checks "$pr" --watch
}}
cmd_watch_run() {{
  # gh run watch "$id" -i 3   (a commented-out watch is not a watch)
  gh_watch run watch "$id" --exit-status
}}
"""
CHECKS = 'gh_watch pr checks "$pr" --watch'
RUN = 'gh_watch run watch "$id" --exit-status'
REJECTED_SH = [
    ("the wrapper missing", GOOD_SH.replace(WRAPPER + "\n", ""), "as: nothing"),
    ("the wrapper under the floor", GOOD_SH.replace(" 60;", " 59;"), "under the 60 s"),
    ("the wrapper on a variable", GOOD_SH.replace(" 60;", ' "$X";'), "defined once"),
    (
        "the wrapper redefined later in a line",
        GOOD_SH + ':; gh_watch() { gh "$@" --interval 3; }\n',
        "defined once",
    ),
    (
        "the wrapper redefined with function",
        GOOD_SH + 'function gh_watch { gh "$@"; }\n',
        "defined once",
    ),
    ("the wrapper not read-only", GOOD_SH.replace(READONLY, ""), "must follow"),
    (
        "read-only before the definition",
        READONLY + GOOD_SH.replace(READONLY, ""),
        "must follow",
    ),
    (
        "a direct watch",
        GOOD_SH.replace(RUN, 'gh run watch "$id" --interval 60'),
        "does not go through",
    ),
    (
        "a direct watch after a prefix",
        GOOD_SH.replace(RUN, 'GH_TOKEN=x gh run watch "$id"'),
        "does not go through",
    ),
    (
        "a direct watch split across lines",
        GOOD_SH.replace(CHECKS, 'gh pr checks "$pr" \\\n    --watch'),
        "does not go through",
    ),
    (
        "a call giving its own interval",
        GOOD_SH.replace(RUN, RUN + " -i 5"),
        "its own interval (5)",
    ),
    (
        "a call passing --",
        GOOD_SH.replace(RUN, 'gh_watch run watch -- "$id"'),
        "passes --",
    ),
    (
        "no call at all",
        GOOD_SH.replace(CHECKS, ":").replace(RUN, ":"),
        "no gh_watch call",
    ),
]
GOOD_MD = """\
Watch it with `bash .claude/skills/caail-pr-wrapup/ship-pr.sh watch-run <id>`,
once `gh run list --workflow docs.yml --commit <sha>` finds it. Use gh to list
runs, then run watch-run on one: `gh pr checks` returns early, and
`ship-pr.sh watch-checks` passes no --watch.

```bash
gh pr view <pr> --json headRefOid
```
"""
REJECTED_MD = [
    (
        "a watch with an interval",
        GOOD_MD + "\nOr `gh run watch <id> --interval 60`.\n",
        "names a gh watch",
    ),
    (
        "a watch wrapped across lines",
        GOOD_MD + "\nOr watch with `gh pr checks <pr>\n--watch`.\n",
        "names a gh watch",
    ),
    (
        "a fenced watch after a prompt",
        GOOD_MD.replace("gh pr view <pr> --json headRefOid", "$ gh run watch <id>"),
        "names a gh watch",
    ),
    (
        "a bare mention",
        GOOD_MD + "\nA bare `gh run watch` counts too.\n",
        "names a gh watch",
    ),
]


# (label, check, the source it must accept, the sources it must reject)
WATCH_FIXTURES = (
    ("ship-pr.sh", watch_problems, GOOD_SH, REJECTED_SH),
    (
        "Markdown",
        lambda s: markdown_watch_problems("fixture", s),
        GOOD_MD,
        REJECTED_MD,
    ),
)


# Assertion 7 the same way. The accepted source holds the merge as ship-pr.sh
# runs it beside lines that are not a merge's: a `gh pr view`, a `gh api`, a
# `git branch -d` on its own line and a commented-out `--delete-branch`. Each
# rejected source differs from it by one line. The last few are false alarms
# by design: a `-bd` (the value "d" for -b) and a `git branch -d` sharing a line
# with a merge are refused because the check parses nothing, and the fix for
# either is to reword or to give the other command its own line.
MERGE = 'GH_PROMPT_DISABLED=1 gh pr merge "$pr" --merge >&2 || true'
GOOD_MERGE_SH = f"""\
cmd_merge() {{
  br="$(gh pr view "$pr" --json headRefName -q .headRefName)"
  # gh pr merge "$pr" --merge --delete-branch   (a commented-out flag is not a flag)
  {MERGE}
  gh api -X DELETE "repos/${{REPO}}/git/refs/heads/${{br}}" >/dev/null 2>&1 || true
  git branch -d "$br"
}}
"""
REJECTED_MERGE_LINES = [
    (
        "the flag as it was",
        'gh pr merge "$pr" --merge --delete-branch >/dev/null 2>&1 || true',
        "names --delete-branch",
    ),
    (
        "the flag with a value",
        'gh pr merge "$pr" --merge --delete-branch=true',
        "names --delete-branch",
    ),
    ("the short flag", 'gh pr merge "$pr" --merge -d', "short flag word '-d'"),
    ("the short flag in a cluster", 'gh pr merge "$pr" -md', "short flag word '-md'"),
    (
        "the flag after a prefix",
        'GH_TOKEN=x gh pr merge "$pr" -d --merge',
        "short flag word '-d'",
    ),
    (
        "the flag split across lines",
        'gh pr merge "$pr" --merge \\\n    --delete-branch',
        "names --delete-branch",
    ),
    (
        "a persistent flag between pr and merge",
        'gh pr --repo "$REPO" merge "$pr" -d',
        "short flag word '-d'",
    ),
    (
        "a short persistent flag between pr and merge",
        "gh pr -R owner/repo merge 5 -d",
        "short flag word '-d'",
    ),
    (
        "a second merge after a separator",
        'gh pr merge "$pr" --merge && gh pr merge "$pr" -d',
        "short flag word '-d'",
    ),
    (
        "the flag touching a semicolon",
        'gh pr merge "$pr" -d; echo merged',
        "short flag word '-d'",
    ),
    (
        "the flag in a quoted substitution",
        'out="$(gh pr merge "$pr" --merge --delete-branch)"',
        "names --delete-branch",
    ),
    (
        "the flag in an unquoted substitution",
        'out=$(gh pr merge "$pr" -d)',
        "short flag word '-d'",
    ),
    ("the flag in backticks", 'out=`gh pr merge "$pr" -d`', "short flag word '-d'"),
    (
        "the flag in backticks inside double quotes",
        'out="`gh pr merge 5 -d`"',
        "short flag word '-d'",
    ),
    (
        "the flag touching a redirection",
        'gh pr merge "$pr" --merge -d>/dev/null',
        "short flag word '-d'",
    ),
    (
        "the flag after a redirection",
        'gh pr merge "$pr" --merge >/dev/null -d',
        "short flag word '-d'",
    ),
    (
        "the flag touching a pipe",
        'gh pr merge "$pr" --merge -d|tee merge.log',
        "short flag word '-d'",
    ),
    (
        "the flag touching an ampersand",
        'gh pr merge "$pr" --merge -d&',
        "short flag word '-d'",
    ),
    (
        "the flag after a quoted substitution argument",
        'gh pr merge "$(resolve_pr)" --merge -d',
        "short flag word '-d'",
    ),
    (
        "the flag after an unquoted substitution argument",
        "gh pr merge $(resolve_pr) -d",
        "short flag word '-d'",
    ),
    (
        "the flag after a substitution in a value",
        'gh pr merge "$pr" --subject "$(cat s)" -d',
        "short flag word '-d'",
    ),
    (
        "a false alarm by design: -bd, the value d for -b",
        'gh pr merge "$pr" --merge -bd',
        "short flag word '-bd'",
    ),
    (
        "a false alarm by design: git branch -d after a merge's &&",
        'gh pr merge "$pr" --merge && git branch -d "$br"',
        "short flag word '-d'",
    ),
    (
        "a false alarm by design: git branch -d after a merge in a substitution",
        'out="$(gh pr merge "$pr" --merge)"; git branch -d "$br"',
        "short flag word '-d'",
    ),
]
REJECTED_MERGE_SH = [
    (case, GOOD_MERGE_SH.replace(MERGE, line), phrase)
    for case, line, phrase in REJECTED_MERGE_LINES
] + [
    ("no merge at all", GOOD_MERGE_SH.replace(MERGE, ":"), "names both gh and merge"),
]
MERGE_FIXTURES = (
    ("ship-pr.sh merge", merge_problems, GOOD_MERGE_SH, REJECTED_MERGE_SH),
)


# The orphan check the same way, against two workflows that carry a list. The
# accepted source has a list and a wrapper for each, and the shared matcher.
GOOD_ORPHAN_SH = """\
TEST_PATHS='site/** *.md'
GUARDS_PATHS='.github/workflows/**'
matches_any() { :; }
matches_test()   { matches_any "$1" "$TEST_PATHS"; }
matches_guards() { matches_any "$1" "$GUARDS_PATHS"; }
"""
ORPHAN_STEMS = {"test", "guards"}
REJECTED_ORPHAN_SH = [
    (
        "a list left behind",
        "LINT_PAPERS_PATHS='Papers.md'\n" + GOOD_ORPHAN_SH,
        "LINT_PAPERS_PATHS mirrors no workflow",
    ),
    (
        "a wrapper left behind",
        GOOD_ORPHAN_SH + 'matches_lint_papers() { matches_any "$1" "$X"; }\n',
        "matches_lint_papers() predicts for no workflow",
    ),
]
ORPHAN_FIXTURES = (
    (
        "ship-pr.sh predictors",
        lambda s: orphan_problems(s, ORPHAN_STEMS),
        GOOD_ORPHAN_SH,
        REJECTED_ORPHAN_SH,
    ),
)


# The change-detection and gate steps are shell in a workflow, so they are run
# here, under bash with the flags GitHub gives a `shell: bash` step, against
# fixtures: a run on GitHub cannot be had from a check, and a gate that passed
# a failed suite, or a matcher that dropped a pattern, would look the same as a
# working one until a pull request merged on it.
BASH_FLAGS = ("--noprofile", "--norc", "-eo", "pipefail")
# Stands in for git in the change-detection step: answers only the diff the
# step must ask for, with the fixture's changed paths, NUL-separated.
GIT_STUB = rf"""git() {{
  if [ "$*" != "{CHANGES_DIFF}" ]; then
    echo "fixture git: unexpected arguments: $*" >&2
    return 2
  fi
  if [ -n "$CHANGED" ]; then printf '%s\n' "$CHANGED" | tr '\n' '\0'; fi
}}
"""


def run_bash(script: str, env: dict[str, str]) -> tuple[int, str, dict[str, str]]:
    """(exit code, output, the step's outputs) for one run of `script`."""
    bash = shutil.which("bash")
    if bash is None:
        return 127, "no bash on PATH", {}
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "github_output"
        out.write_text("")
        full = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "GITHUB_OUTPUT": str(out),
            "RUNNER_TEMP": tmp,
            **env,
        }
        proc = subprocess.run(
            [bash, *BASH_FLAGS, "-c", script],
            env=full,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        outputs = dict(
            line.split("=", 1) for line in out.read_text().splitlines() if "=" in line
        )
    return proc.returncode, (proc.stdout + proc.stderr).strip(), outputs


def env_of(step: dict) -> dict:
    """A step's env: when it is a mapping; an expression string sets nothing here."""
    env = step.get("env")
    return env if isinstance(env, dict) else {}


def find_steps(doc) -> tuple[dict | None, dict | None, list[str]]:
    """(the change-detection step, the gate step, problems) in test.yml."""
    problems = []
    jobs = doc.get("jobs") if isinstance(doc, dict) else None
    jobs = jobs if isinstance(jobs, dict) else {}
    changes = [
        step
        for job in jobs.values()
        if isinstance(job, dict)
        for step in job.get("steps") or []
        if isinstance(step, dict) and JOB_LIST_ENV in env_of(step)
    ]
    if len(changes) != 1 or not isinstance(changes[0].get("run"), str):
        problems.append(
            f"{GATE[0]} needs exactly one step that sets {JOB_LIST_ENV} and runs a "
            f"script, and has {len(changes)}"
        )
    gate_job = jobs.get(GATE[1])
    gate = [
        step
        for step in (gate_job or {}).get("steps") or []
        if isinstance(step, dict) and isinstance(step.get("run"), str)
    ]
    if len(gate) != 1:
        problems.append(
            f"{GATE[0]} jobs.{GATE[1]} needs exactly one step that runs a script, "
            f"and has {len(gate)}"
        )
    elif missing := [k for k in GATE_ENV if k not in env_of(gate[0])]:
        problems.append(
            f"{GATE[0]} jobs.{GATE[1]}'s step reads {', '.join(missing)} from env "
            "that its env: does not set"
        )
    elif "needs.*.result" not in str(env_of(gate[0])["RESULTS"]):
        problems.append(
            f"{GATE[0]} jobs.{GATE[1]}'s RESULTS is not every needed job's result "
            "(needs.*.result), so a suite could fail outside the gate's view"
        )
    return (
        changes[0] if len(changes) == 1 else None,
        gate[0] if len(gate) == 1 else None,
        problems,
    )


# find_steps on workflows built here as parsed YAML. `env:` may be an
# expression string, such as one from fromJSON, which can hold any text: it
# sets no variable this check can read, so it is never the change-detection
# step, nor a gate env that sets what the gate reads.
_STEP_ENV = {"SUITE_PATHS": "site/**\n"}
_GATE_ENV = {
    "DRAFT": "",
    "CHANGES": "",
    "SUITES": "",
    "RESULTS": "${{ join(needs.*.result, ' ') }}",
}
_ENV_STRING = "${{ fromJSON(vars.E) }} SUITE_PATHS DRAFT CHANGES SUITES RESULTS"


def _steps_doc(changes_steps: list, gate_env) -> dict:
    return {
        "jobs": {
            "changes": {"steps": changes_steps},
            "gate": {"steps": [{"env": gate_env, "run": "true"}]},
        }
    }


# (label, doc, phrase a problem must hold, or None when there must be none)
FIND_STEPS_CASES = [
    (
        "an expression env beside the change-detection step",
        _steps_doc(
            [{"env": _STEP_ENV, "run": "true"}, {"env": _ENV_STRING, "run": "true"}],
            _GATE_ENV,
        ),
        None,
    ),
    (
        "only an expression env",
        _steps_doc([{"env": _ENV_STRING, "run": "true"}], _GATE_ENV),
        "has 0",
    ),
    (
        "a gate whose env is an expression",
        _steps_doc([{"env": _STEP_ENV, "run": "true"}], _ENV_STRING),
        "does not set",
    ),
]


def find_steps_fixture_failures() -> list[str]:
    """Every way find_steps misreads FIND_STEPS_CASES."""
    failures = []
    for label, doc, phrase in FIND_STEPS_CASES:
        try:
            _, _, got = find_steps(doc)
        except (AttributeError, KeyError, TypeError) as err:  # a misread, reported
            got = [f"crashed: {err!r}"]
        if phrase is None and got:
            failures.append(f"find_steps, {label}: expected no problem, got {got}")
        if phrase is not None and not any(phrase in g for g in got):
            failures.append(
                f"find_steps, {label}: expected a problem saying {phrase!r}, got {got}"
            )
    return failures


def synthesized(pattern: str) -> str:
    """A changed path that the pattern matches, and that no other form would."""
    if pattern == "*.md":
        return "FIXTURE-ROOT.md"
    if pattern.endswith("/**"):
        return pattern[: -len("**")] + "fixture/file"
    return pattern


# A list of each form, and changed paths with whether the suites must run.
FIXTURE_LIST = "*.md\nsite/**\nLICENSE\n"
MATCH_CASES = [
    ([], False),
    (["README.md"], True),
    (["a b.md"], True),
    (["Datasets/Fish.md"], False),
    (["site/src/x.ts"], True),
    (["site"], False),
    (["siteX/a.ts"], False),
    (["LICENSE"], True),
    (["LICENSE.txt"], False),
    (["docs/LICENSE"], False),
    (["docs/a.txt", "site/b.ts"], True),
    (["Datasets/a b.md", "x y/z"], False),
]
# Lists the step must refuse rather than match nothing from, each with a
# changed path that a valid line in it would match, so a step that matched
# before reading every line would pass this wrongly.
BAD_LISTS = [
    ("a glob in a directory", "site/**\nDatasets/*.md\n"),
    ("a ** that is not a subtree", "site/**\n**.md\n"),
    ("a note", "site/**\n# the site\n"),
    ("a trailing space", "site/**\nLICENSE \n"),
    ("a subtree of nothing", "site/**\n/**\n"),
    ("no pattern at all", "\n"),
]
# The gate's env (draft, changes result, suites, every need's result), whether
# it must pass, and a phrase its output must hold. A draft fails whatever the
# rest says: the gate is a required check, and a skipped one counts as passing,
# so on a draft it runs and says why it is red instead of skipping.
GATE_CASES = [
    (("false", "success", "true", "success success success"), True, None),
    (("false", "success", "false", "success skipped skipped"), True, None),
    (("", "success", "true", "success success success"), True, None),
    (("false", "success", "true", "success failure success"), False, None),
    (("false", "success", "true", "success success cancelled"), False, "newer run"),
    (("false", "cancelled", "", "cancelled skipped skipped"), False, "newer run"),
    (("false", "success", "true", "success skipped success"), False, None),
    (("false", "success", "false", "success failure skipped"), False, None),
    (("false", "success", "false", "success cancelled skipped"), False, None),
    (("false", "success", "", "success skipped skipped"), False, None),
    (("false", "success", "maybe", "success skipped skipped"), False, None),
    (("false", "failure", "", "failure skipped skipped"), False, None),
    (("false", "skipped", "", "skipped skipped skipped"), False, None),
    (("true", "skipped", "", "skipped skipped skipped"), False, "ready for review"),
    (("true", "success", "true", "success success success"), False, "ready for review"),
]


def path_matches_source(src: str) -> str | None:
    """ship-pr.sh's `path_matches` and `matches_any`, cut out of its text.

    The script cannot be sourced, since it asks gh for the repo at load.
    """
    found = [
        re.search(rf"^{fn}\(\) \{{\n.*?^\}}\n", src, re.MULTILINE | re.DOTALL)
        for fn in ("path_matches", "matches_any")
    ]
    return "".join(m.group(0) for m in found) if all(found) else None


def step_script_problems(doc, ship_src: str, suite_list: list[str]) -> list[str]:
    """Every way test.yml's two steps, or ship-pr.sh's matcher, miss a fixture."""
    changes, gate, problems = find_steps(doc)
    if changes is not None:
        script = GIT_STUB + changes["run"]

        def decide(event: str, paths: list[str], patterns: str):
            return run_bash(
                script,
                {"EVENT": event, "CHANGED": "\n".join(paths), JOB_LIST_ENV: patterns},
            )

        for pattern in suite_list:
            path = synthesized(pattern)
            code, log, out = decide(
                "pull_request", [path], "\n".join(suite_list) + "\n"
            )
            if code != 0 or out.get("suites") != "true":
                problems.append(
                    f"the change-detection step does not run the suites for {path!r}, "
                    f"which {pattern!r} in {JOB_LIST_ENV} matches (exit {code}, "
                    f"suites={out.get('suites')!r}): {log}"
                )
        for paths, expected in MATCH_CASES:
            code, log, out = decide("pull_request", paths, FIXTURE_LIST)
            if code != 0 or out.get("suites") != str(expected).lower():
                problems.append(
                    f"the change-detection step gives suites={out.get('suites')!r} "
                    f"(exit {code}) for {paths} against {FIXTURE_LIST.split()}, "
                    f"where {str(expected).lower()} is right: {log}"
                )
        for event in ("push", "workflow_dispatch"):
            code, log, out = decide(event, [], "")
            if code != 0 or out.get("suites") != "true":
                problems.append(
                    f"the change-detection step does not run the suites on a {event} "
                    f"(exit {code}, suites={out.get('suites')!r}): {log}"
                )
        for label, patterns in BAD_LISTS:
            code, log, out = decide("pull_request", ["site/x.ts", "LICENSE"], patterns)
            if code == 0:
                problems.append(
                    f"the change-detection step accepts {label} in {JOB_LIST_ENV} "
                    f"(suites={out.get('suites')!r}) where it must stop"
                )
    if gate is not None:
        for (draft, changes_result, suites, results), passes, phrase in GATE_CASES:
            env = {
                "DRAFT": draft,
                "CHANGES": changes_result,
                "SUITES": suites,
                "RESULTS": results,
                "NEEDS": "{}",
            }
            code, log, _ = run_bash(gate["run"], env)
            case = (
                f"draft={draft!r}, changes {changes_result}, suites={suites!r} and "
                f"results [{results}]"
            )
            if (code == 0) != passes:
                problems.append(
                    f"the gate {'fails' if passes else 'passes'} with {case}, where it "
                    f"must {'pass' if passes else 'fail'}: {log}"
                )
            elif phrase is not None and phrase not in log:
                problems.append(
                    f"the gate says nothing with {phrase!r} in it with {case}: {log}"
                )
    matcher = path_matches_source(ship_src)
    if matcher is None:
        problems.append(
            "path_matches() or matches_any() is missing from ship-pr.sh, or no "
            "longer ends at a line holding only }, so its matcher went untested"
        )
    else:
        for paths, expected in MATCH_CASES:
            checks = "".join(
                f'matches_any {shell_quote(path)} "$LIST" && hit=true\n'
                for path in paths
            )
            code, log, _ = run_bash(
                matcher + f"hit=false\n{checks}" + '[ "$hit" = true ]\n',
                {"LIST": " ".join(FIXTURE_LIST.split())},
            )
            if (code == 0) != expected:
                problems.append(
                    f"ship-pr.sh's matches_any predicts {'no ' if expected else ''}"
                    f"suite run for {paths} against {FIXTURE_LIST.split()}, where the "
                    f"workflow {'runs' if expected else 'skips'} them: {log}"
                )
    return problems


def shell_quote(text: str) -> str:
    return "'" + text.replace("'", "'\\''") + "'"


# Appended to the problem that trimming CI for minutes would cause, where whoever
# trims it reads it.
MINUTES_NOTE = (
    " A draft gate or a path filter, the usual ways to save Actions minutes, does "
    "not apply to a required check; reference/ci-paths.md, 'No draft gate or path "
    "filter on a required check', says why"
)

# The comment each required job carries, in the comment lines directly under
# its job id, and a job id's line inside `jobs:`.
REQUIRED_MARK = "# This name is a required status check on main"
JOB_HEADER = re.compile(r"^  ([\w-]+):[ \t]*(?:#.*)?$")


def marked_jobs(texts: dict, docs: dict) -> set[tuple[str, str, str]]:
    """(check name, workflow, job id) for each job whose comment says required.

    The comment is found by job id, in the run of comment lines right under the
    id's line, and the name comes from the parsed YAML, so quoting the name, a
    trailing comment, or the name sitting below another key changes nothing.
    """
    found = set()
    for wf, text in texts.items():
        doc = docs.get(wf)
        jobs = doc.get("jobs") if isinstance(doc, dict) else None
        if not isinstance(jobs, dict):
            continue
        lines = text.splitlines()
        in_jobs = False
        for i, line in enumerate(lines):
            if re.match(r"^\S", line):
                in_jobs = line.split("#")[0].strip() == "jobs:"
                continue
            header = JOB_HEADER.match(line) if in_jobs else None
            if header is None or header.group(1) not in jobs:
                continue
            comments = []
            for below in lines[i + 1 :]:
                if not below.startswith("    #"):
                    break
                comments.append(below)
            if any(REQUIRED_MARK in c for c in comments):
                job_id = header.group(1)
                found.add((check_name(job_id, jobs[job_id]), wf, job_id))
    return found


# Prose that should point at the table rather than name the checks, since a
# copy there is one a rename leaves behind: both CLAUDE.md files and this
# skill's Markdown, the table's own rows excepted.
NAME_COPY_FILES = [ROOT / "CLAUDE.md", ROOT / "site" / "CLAUDE.md", *SKILL_MARKDOWN]


def name_copy_problems(names: list[str], texts: dict[str, str]) -> list[str]:
    """Each line, outside the required-checks table, that names a required check."""
    problems = []
    for label, text in texts.items():
        for n, line in enumerate(text.splitlines(), 1):
            if label.endswith("ci-paths.md") and REQUIRED_ROW.match(line):
                continue
            problems += [
                f"{label}:{n} names the required check {name!r}. Point at the table "
                "in reference/ci-paths.md instead, so a rename leaves no copy behind"
                for name in names
                if name in line
            ]
    return problems


def required_list_problems(src: str, names: list[str]) -> list[str]:
    """What breaks ship-pr.sh's list of the required checks; empty when nothing does.

    `names` are the table's. The list must hold exactly those, each once, and no
    other line of ship-pr.sh may name one, so a rename changes the table and
    this one line. That preflight prints the list and watch-checks reads it is
    held by running both (assertions 11 and 13), not by reading their text.
    """
    found = REQUIRED_LIST.findall(src)
    if len(found) != 1:
        return [
            "ship-pr.sh must define its list of required checks once, as "
            f"`readonly -a REQUIRED_CHECKS=(...)` on one line; found {len(found)}"
        ]
    try:
        listed = shlex.split(found[0])
    except ValueError as err:
        return [f"ship-pr.sh's REQUIRED_CHECKS cannot be read: {err}"]
    problems = [
        f"ship-pr.sh's REQUIRED_CHECKS lacks {name!r}, which the table in "
        "reference/ci-paths.md lists, so preflight would not name it and "
        "watch-checks would pass a PR without reading it"
        for name in names
        if name not in listed
    ]
    problems += [
        f"ship-pr.sh's REQUIRED_CHECKS holds {name!r}, which the table in "
        "reference/ci-paths.md does not list, so watch-checks would wait on a "
        "check main does not require"
        for name in sorted(set(listed) - set(names))
    ]
    problems += [
        f"ship-pr.sh's REQUIRED_CHECKS holds {name!r} more than once"
        for name in sorted({n for n in listed if listed.count(n) > 1})
    ]
    for n, line in enumerate(src.splitlines(), 1):
        if REQUIRED_LIST.match(line):
            continue
        problems += [
            f"ship-pr.sh:{n} names the required check {name!r} outside "
            "REQUIRED_CHECKS. Read it from that list, so a rename changes one line"
            for name in names
            if name in line
        ]
    return problems


def required_rows(text: str) -> list[tuple[str, str, str]]:
    """(check name, workflow, job id) for each row of the required-checks table."""
    heading = REQUIRED_HEADING.search(text)
    if heading is None:
        return []
    rest = text[heading.end() :]
    end = re.search(r"^## ", rest, re.MULTILINE)
    return REQUIRED_ROW.findall(rest[: end.start()] if end else rest)


# The branch every pull request a required check guards is opened against.
MAIN_BRANCH = "main"


def filter_regex(pattern: str) -> str:
    """A GitHub branch or path filter pattern as a regular expression.

    `*` is any run of characters but `/`, `**` any run at all, `?` and `+` make
    the character before them optional or repeatable, `[...]` is a class, and
    `\\` escapes the character after it.
    """
    out = []
    i = 0
    while i < len(pattern):
        c = pattern[i]
        if c == "\\" and i + 1 < len(pattern):
            out.append(re.escape(pattern[i + 1]))
            i += 2
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif c == "*":
            out.append("[^/]*")
            i += 1
        elif c in "?+" and out:
            out.append(c)
            i += 1
        elif c == "[" and (end := pattern.find("]", i + 1)) > i:
            out.append(pattern[i : end + 1])
            i = end + 1
        else:
            out.append(re.escape(c))
            i += 1
    return "".join(out)


def filter_matches(pattern: str, name: str) -> bool:
    try:
        return re.fullmatch(filter_regex(pattern), name) is not None
    except re.error:
        return False


def branches_cover(patterns: list[str], name: str) -> bool:
    """Whether a `branches:` list lets `name` through.

    Patterns apply in order, and one starting with `!` takes back what the
    patterns before it let through, as GitHub reads them.
    """
    covered = False
    for pattern in patterns:
        if pattern.startswith("!"):
            if filter_matches(pattern[1:], name):
                covered = False
        elif filter_matches(pattern, name):
            covered = True
    return covered


def triggers(doc) -> dict:
    """A workflow's `on:` as a mapping of event to its settings, or None.

    GitHub takes `on:` as a mapping, a list of events, or one event's name;
    the last two are events with no filter and the default types, so each
    becomes a key with None under it.
    """
    # PyYAML resolves the bare key `on:` to the boolean True (YAML 1.1 tag).
    trig = doc.get("on", doc.get(True)) if isinstance(doc, dict) else None
    if isinstance(trig, str):
        return {trig: None}
    if isinstance(trig, list):
        return {str(event): None for event in trig}
    return trig if isinstance(trig, dict) else {}


def check_name(job_id: str, job) -> str:
    """The name a job's check reports: its `name:`, else its id."""
    name = job.get("name") if isinstance(job, dict) else None
    return name if isinstance(name, str) else job_id


def required_problems(rows, docs: dict, texts: dict) -> list[str]:
    """What breaks assertion 10; empty when nothing does.

    `docs` maps each workflow's file name to its parsed YAML, and `texts` to its
    text, where the comment marking a required job is. A required check must be
    reported on every pull request, under a name that does not move: one that
    never reports waits forever and blocks the merge, and one that is skipped
    counts as passing. The table and the comments must name the same jobs, so
    a row dropped from one is not a check that quietly stops being checked.
    """
    marked = marked_jobs(texts, docs)
    problems = [
        f"{check!r} ({wf} jobs.{job_id}): its comment says the name is a required "
        "check, and the table does not list it"
        for check, wf, job_id in sorted(marked - set(rows))
    ]
    problems += [
        f"{check!r} ({wf} jobs.{job_id}): the table lists it, and the job carries no "
        f"comment saying {REQUIRED_MARK[2:]!r} in the comment lines under its id"
        for check, wf, job_id in sorted(set(rows) - marked)
    ]
    if not rows:
        return [
            *problems,
            (
                "no required check is listed under '## Required checks on `main`' "
                "in reference/ci-paths.md, so this assertion read nothing"
            ),
        ]
    for check, wf, job_id in rows:
        where = f"{check!r} ({wf} jobs.{job_id})"
        doc = docs.get(wf)
        jobs = doc.get("jobs") if isinstance(doc, dict) else None
        if not isinstance(jobs, dict):
            problems.append(f"{where}: there is no workflow {wf} with jobs")
            continue
        job = jobs.get(job_id)
        if not isinstance(job, dict):
            problems.append(f"{where}: {wf} has no job {job_id}")
            continue
        name = job.get("name")
        if name != check:
            problems.append(
                f"{where}: the job is named {name!r}, so the check it reports goes by "
                "that name and the required one waits forever"
            )
        if isinstance(name, str) and "${{" in name:
            problems.append(
                f"{where}: the job's name holds an expression, so its check name can "
                "change from run to run"
            )
        strategy = job.get("strategy")
        if isinstance(strategy, dict) and "matrix" in strategy:
            problems.append(
                f"{where}: the job has a matrix, which adds its values to the name of "
                "every check it reports"
            )
        trig = triggers(doc)
        if "pull_request" not in trig:
            problems.append(f"{where}: {wf} never starts on a pull request")
        else:
            block = trig["pull_request"]
            block = block if isinstance(block, dict) else {}
            for key in ("paths", "paths-ignore"):
                if key in block:
                    problems.append(
                        f"{where}: {wf}'s pull_request trigger filters on {key}, so a "
                        "pull request outside it starts no run and the required check "
                        "waits forever." + MINUTES_NOTE
                    )
            for key in ("branches", "branches-ignore"):
                value = block.get(key)
                if value is None:
                    continue
                values = value if isinstance(value, list) else [value]
                patterns = [str(v) for v in values]
                if key == "branches" and not branches_cover(patterns, MAIN_BRANCH):
                    problems.append(
                        f"{where}: {wf}'s pull_request trigger has branches: {patterns}, "
                        f"which leave out {MAIN_BRANCH}, so a pull request into "
                        f"{MAIN_BRANCH} starts no run and the required check waits forever"
                    )
                if key == "branches-ignore" and any(
                    filter_matches(pat, MAIN_BRANCH) for pat in patterns
                ):
                    problems.append(
                        f"{where}: {wf}'s pull_request trigger has branches-ignore: "
                        f"{patterns}, which ignore {MAIN_BRANCH}, so a pull request into "
                        f"{MAIN_BRANCH} starts no run and the required check waits forever"
                    )
            types = block.get("types")
            listed = [str(t) for t in (types if isinstance(types, list) else [types])]
            missing = [t for t in DEFAULT_TYPES if t not in listed]
            if types is not None and missing:
                problems.append(
                    f"{where}: {wf} lists types: without {', '.join(missing)}, so "
                    "GitHub starts no run there and the required check waits forever"
                )
        cond = job.get("if")
        cond = None if cond is None else re.sub(r"^\$\{\{\s*|\s*\}\}$", "", str(cond))
        needs = job.get("needs") or []
        needs = [needs] if isinstance(needs, str) else list(needs)
        if needs and cond is None:
            problems.append(
                f"{where}: it needs {', '.join(needs)} and has no if: always(), so a "
                "failed need skips it, and a skipped required check counts as passing"
            )
        elif cond is not None and cond != "always()":
            problems.append(
                f"{where}: its if: ({cond}) can skip it, and a skipped required check "
                "counts as passing. A required check's if: is always() or nothing; "
                "whatever else it should not pass on, it runs and fails on."
                + MINUTES_NOTE
            )
        # Whether or not it has needs: a job beside it that it does not need can
        # fail while the required check, and so the merge, goes green.
        if others := sorted(set(jobs) - {job_id} - set(needs)):
            problems.append(
                f"{where}: it does not need {', '.join(others)}, so a failure "
                "there never reaches the required check. A workflow with a required "
                "check sends every other job through it: the required job needs them "
                "all, with if: always()"
            )
        for other_wf, other_doc in docs.items():
            other_jobs = other_doc.get("jobs") if isinstance(other_doc, dict) else None
            for other_id, other in (other_jobs or {}).items():
                if (other_wf, other_id) != (wf, job_id) and check_name(
                    other_id, other
                ) == check:
                    problems.append(
                        f"{where}: {other_wf} jobs.{other_id} reports a check by the "
                        "same name, so which one main requires is unclear"
                    )
    return problems


# Assertion 10 the same way, on two workflows written here: a lint workflow
# with no filter, and a gated one. Each rejected case changes one line, or the
# table's rows.
FIX_LINT = """\
on:
  pull_request:
  push:
    branches: [main]
jobs:
  lint:
    # This name is a required status check on main.
    name: Catalog lint
    runs-on: ubuntu-latest
    steps:
      - run: 'true'
"""
FIX_GATED = """\
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
jobs:
  changes:
    runs-on: ubuntu-latest
    steps:
      - run: 'true'
  suite:
    needs: changes
    runs-on: ubuntu-latest
    steps:
      - run: 'true'
  gate:
    # This name is a required status check on main.
    name: Test gate
    needs: [changes, suite]
    if: always()
    runs-on: ubuntu-latest
    steps:
      - run: 'true'
"""
FIX_DOCS = {"lint.yml": FIX_LINT, "gated.yml": FIX_GATED}
FIX_ROWS = [("Catalog lint", "lint.yml", "lint"), ("Test gate", "gated.yml", "gate")]
# Workflows written another way that must still pass: (label, file, old, new).
ACCEPTED_REQUIRED = [
    ("a single-quoted name", "lint.yml", "name: Catalog lint", "name: 'Catalog lint'"),
    ("a double-quoted name", "gated.yml", "name: Test gate", 'name: "Test gate"'),
    (
        "a trailing comment on the name",
        "lint.yml",
        "name: Catalog lint",
        "name: Catalog lint  # stable",
    ),
    (
        "the name below another key",
        "gated.yml",
        "    name: Test gate\n    needs: [changes, suite]\n",
        "    needs: [changes, suite]\n    name: Test gate\n",
    ),
    (
        "branches naming main",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: [main]\n  push:",
    ),
    (
        "branches as a string naming main",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: main\n  push:",
    ),
    (
        "branches matching every name",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: ['*']\n  push:",
    ),
    (
        "branches that negate another branch",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: ['**', '!dev']\n  push:",
    ),
    (
        "branches with a class",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: ['ma[i]n']\n  push:",
    ),
    (
        "branches with an optional character",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: ['mai?n']\n  push:",
    ),
    (
        "branches that negate main and take it back",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: ['!main', 'main']\n  push:",
    ),
    (
        "branches-ignore leaving main alone",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches-ignore: [dev, 'release/**']\n  push:",
    ),
    (
        "on: as a list",
        "lint.yml",
        "on:\n  pull_request:\n  push:\n    branches: [main]\n",
        "on: [pull_request, push, workflow_dispatch]\n",
    ),
    (
        "on: as a string",
        "lint.yml",
        "on:\n  pull_request:\n  push:\n    branches: [main]\n",
        "on: pull_request\n",
    ),
    (
        "a longer comment, and a comment after the job id",
        "lint.yml",
        "  lint:\n    # This name",
        "  lint:  # the catalog checks\n    # The lint.\n    #\n    # This name",
    ),
]
# (label, file or "rows", old, new, phrase the problem must hold)
REJECTED_REQUIRED = [
    (
        "a path filter",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    paths: [Papers.md]\n  push:",
        "filters on paths",
    ),
    (
        "a paths-ignore filter",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    paths-ignore: [docs/**]\n  push:",
        "filters on paths-ignore",
    ),
    ("no pull_request", "lint.yml", "  pull_request:\n", "", "never starts on a pull"),
    (
        "branches without main",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: [dev]\n  push:",
        "leave out main",
    ),
    (
        "branches as a string without main",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: dev\n  push:",
        "leave out main",
    ),
    (
        "branches that negate main",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: ['**', '!main']\n  push:",
        "leave out main",
    ),
    (
        "branches under a directory",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches: ['release/**']\n  push:",
        "leave out main",
    ),
    (
        "branches-ignore naming main",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches-ignore: [main]\n  push:",
        "ignore main",
    ),
    (
        "branches-ignore as a glob matching main",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    branches-ignore: 'ma*'\n  push:",
        "ignore main",
    ),
    (
        "on: as a list without pull_request",
        "lint.yml",
        "on:\n  pull_request:\n  push:\n    branches: [main]\n",
        "on: [push, workflow_dispatch]\n",
        "never starts on a pull",
    ),
    ("the job renamed", "lint.yml", "name: Catalog lint", "name: Lint", "named 'Lint'"),
    (
        "a name that is an expression",
        "lint.yml",
        "name: Catalog lint",
        "name: Catalog lint ${{ github.ref }}",
        "expression",
    ),
    (
        "a matrix",
        "lint.yml",
        "    name: Catalog lint\n",
        "    name: Catalog lint\n    strategy:\n      matrix:\n        os: [a, b]\n",
        "matrix",
    ),
    (
        "an if: that can skip it",
        "lint.yml",
        "    name: Catalog lint\n",
        "    name: Catalog lint\n    if: github.event_name == 'push'\n",
        "can skip it",
    ),
    (
        "a draft if: on the lint job, to save minutes",
        "lint.yml",
        "    name: Catalog lint\n",
        "    name: Catalog lint\n    if: ${{ !github.event.pull_request.draft }}\n",
        "draft gate or a path filter",
    ),
    (
        "a paths-ignore on the lint workflow, to save minutes",
        "lint.yml",
        "  pull_request:\n  push:",
        "  pull_request:\n    paths-ignore: ['**.md']\n  push:",
        "draft gate or a path filter",
    ),
    (
        "a gate without an if:",
        "gated.yml",
        "    if: always()\n",
        "",
        "no if: always()",
    ),
    (
        "a gate that skips on a draft",
        "gated.yml",
        "    if: always()\n",
        "    if: always() && !github.event.pull_request.draft\n",
        "can skip it",
    ),
    (
        "a gate that skips outside a pull request",
        "gated.yml",
        "    if: always()\n",
        "    if: ${{ always() && github.event_name == 'pull_request' }}\n",
        "can skip it",
    ),
    (
        "a gate that misses a job",
        "gated.yml",
        "    needs: [changes, suite]\n",
        "    needs: [changes]\n",
        "does not need suite",
    ),
    (
        "types without synchronize",
        "gated.yml",
        "opened, synchronize, reopened",
        "opened, reopened",
        "without synchronize",
    ),
    (
        "a second job reporting the name",
        "gated.yml",
        "  suite:\n",
        "  suite:\n    name: Catalog lint\n",
        "same name",
    ),
    (
        "a second job the lint job does not need",
        "lint.yml",
        "      - run: 'true'\n",
        (
            "      - run: 'true'\n  python-tests:\n    runs-on: ubuntu-latest\n"
            "    steps:\n      - run: 'false'\n"
        ),
        "does not need python-tests",
    ),
    ("a row naming no workflow", "rows", "", "nope.yml", "no workflow nope.yml"),
    ("a row dropped from the table", "rows", "", "drop", "the table does not list"),
    (
        "a required job without its comment",
        "lint.yml",
        "    # This name is a required status check on main.\n",
        "",
        "carries no comment",
    ),
    ("no rows at all", "rows", "", "", "read nothing"),
]


# The name-copy check the same way: (label, texts, whether it must pass).
NAME_COPY_CASES = [
    (
        "the table's own rows",
        {"reference/ci-paths.md": "| `Test gate` | `test.yml` | `gate` | suites |\n"},
        True,
    ),
    (
        "a pointer at the table",
        {"CLAUDE.md": "main requires the checks ci-paths.md lists\n"},
        True,
    ),
    ("a name in CLAUDE.md", {"CLAUDE.md": "main requires `Test gate`\n"}, False),
    (
        "a name in ci-paths.md's prose",
        {"reference/ci-paths.md": "Every PR runs `Catalog lint`.\n"},
        False,
    ),
]


# ship-pr.sh's list the same way: a source holding the table's names once, and
# sources that each differ from it by the one change their label names, with a
# phrase the problem must hold.
LIST_LINE = 'readonly -a REQUIRED_CHECKS=("Catalog lint" "Test gate")  # main requires\n'
GOOD_LIST_SH = f"""\
{LIST_LINE}cmd_preflight() {{
  for check in "${{REQUIRED_CHECKS[@]}}"; do note "$check (required)"; done
}}
"""
LIST_NAMES = ["Catalog lint", "Test gate"]
REJECTED_LIST = [
    (
        "a name missing from the list",
        GOOD_LIST_SH.replace(' "Test gate")', ")"),
        "lacks 'Test gate'",
    ),
    (
        "a name the table does not list",
        GOOD_LIST_SH.replace('"Test gate")', '"Test gate" "Docs build")'),
        "holds 'Docs build', which the table",
    ),
    (
        "a name listed twice",
        GOOD_LIST_SH.replace('"Test gate")', '"Test gate" "Test gate")'),
        "more than once",
    ),
    (
        "a name copied outside the list",
        GOOD_LIST_SH + 'note "Test gate (required) on PR: yes"\n',
        "outside REQUIRED_CHECKS",
    ),
    ("no list at all", GOOD_LIST_SH.replace(LIST_LINE, ""), "found 0"),
    ("the list defined twice", GOOD_LIST_SH + LIST_LINE, "found 2"),
]


def required_fixture_failures() -> list[str]:
    """Every way assertion 10 fails to accept or reject its fixtures."""

    def check(texts: dict[str, str], rows) -> list[str]:
        docs = {k: yaml.safe_load(v) for k, v in texts.items()}
        return required_problems(rows, docs, texts)

    failures = []
    if got := check(FIX_DOCS, FIX_ROWS):
        failures.append(f"rejects the accepted workflows: {got}")
    for label, texts, passes in NAME_COPY_CASES:
        got = name_copy_problems(["Catalog lint", "Test gate"], texts)
        if (not got) != passes:
            failures.append(
                f"the name-copy check {'rejects' if passes else 'accepts'} {label}: {got}"
            )
    if got := required_list_problems(GOOD_LIST_SH, LIST_NAMES):
        failures.append(f"the list check rejects the accepted ship-pr.sh: {got}")
    for label, src, phrase in REJECTED_LIST:
        got = required_list_problems(src, LIST_NAMES)
        if not any(phrase in problem for problem in got):
            failures.append(
                f"the list check, {label}: expected a problem saying {phrase!r}, got {got}"
            )
    for label, where, old, new in ACCEPTED_REQUIRED:
        texts = dict(FIX_DOCS)
        assert texts[where].count(old) == 1, label
        texts[where] = texts[where].replace(old, new)
        if got := check(texts, FIX_ROWS):
            failures.append(f"rejects {label}: {got}")
    for label, where, old, new, phrase in REJECTED_REQUIRED:
        texts, rows = dict(FIX_DOCS), list(FIX_ROWS)
        if where == "rows" and new == "drop":
            rows = rows[:1]
        elif where == "rows":
            rows = [(rows[0][0], new, rows[0][2])] if new else []
        else:
            assert texts[where].count(old) == 1, label
            texts[where] = texts[where].replace(old, new)
        got = check(texts, rows)
        if not any(phrase in problem for problem in got):
            failures.append(f"{label}: expected a problem saying {phrase!r}, got {got}")
    return failures


# Assertion 11: `ship-pr.sh watch-checks` run whole, with gh and sleep stubbed
# as shell functions, so nothing leaves the machine and no time passes. Every
# answer the helper gives must be about the PR's head commit, read by its SHA:
# the PR's own check listing can be the previous commit's right after a push,
# and its watch ends once nothing listed is pending, before test.yml's gate is
# queued. So the stub offers a listing that would mislead (every check passed,
# no gate) and the helper must never read it. Right after a PR is opened or
# pushed to, GitHub may have registered no run for the head yet, so the helper
# lists the head's runs once, waits one interval if there are none, looks once
# more, and stops only if still nothing is registered (each gh call counts
# against a shared API rate limit, so it looks a bounded number of times and
# never polls). It watches the newest run of each workflow, then reads every
# required check on the head, and passes only on `completed success` and only
# when no workflow's newest run, listed once more, failed; a run that a newer
# run of its workflow replaced does not decide it. The stub answers each gh call
# the helper may make and logs every call, sleeps included. A required check's
# state turns from its BEFORE value to its DONE value once the run carrying it
# has been watched.
WATCH_CHECKS_STUB = r"""nth() {
  local f="$RUNNER_TEMP/n-$1" n=0
  if [ -f "$f" ]; then n=$(cat "$f"); fi
  n=$((n + 1))
  echo "$n" > "$f"
  echo "$n"
}
state() {
  if [ -n "$1" ] && grep -qx "$1" "$RUNNER_TEMP/watched"; then
    echo "$3"
  else
    echo "$2"
  fi
}
gh() {
  printf '%s\n' "$*" >> "$RUNNER_TEMP/calls"
  case "$*" in
    "repo view --json nameWithOwner -q .nameWithOwner") echo example/caail ;;
    "repo view --json defaultBranchRef -q .defaultBranchRef.name") echo main ;;
    "pr view 5 --json headRefOid -q .headRefOid") echo abc123 ;;
    "pr checks 5")
      if [ "$LISTING" = none ]; then
        echo "no checks reported on the 'feature' branch" >&2
        return 1
      fi
      printf '%s\n' "$LISTING" ;;
    "pr checks 5 --watch --interval 60") return 0 ;;
    "run list --commit abc123 --json databaseId,workflowDatabaseId,status "*)
      for id in $RUNNING; do echo "$id"; done ;;
    "run list --commit abc123 "*)
      case "$(nth runs)" in
        1) r=$RUNS1 ;;
        2) r=$RUNS2 ;;
        3) r=$RUNS3 ;;
        *) r=$RUNS4 ;;
      esac
      for id in $r; do echo "$id"; done ;;
    "run watch "*" --exit-status --interval 60")
      id="$*"
      id=${id#run watch }
      id=${id%% *}
      echo "$id" >> "$RUNNER_TEMP/watched"
      case " $FAILING " in *" $id "*) return 1 ;; esac ;;
    "api -X GET repos/example/caail/commits/abc123/check-runs -f check_name=$LINT_NAME --jq "*)
      state "$LINT_RUN" "$LINT_BEFORE" "$LINT_DONE" ;;
    "api -X GET repos/example/caail/commits/abc123/check-runs -f check_name=$GATE_NAME --jq "*)
      state "$GATE_RUN" "$GATE_BEFORE" "$GATE_DONE" ;;
    "pr view 5 --json mergeStateStatus -q "*) echo "  mergeStateStatus: UNKNOWN" ;;
    "pr view 5 --json isDraft -q .isDraft") echo "$ISDRAFT" ;;
    *)
      echo "stub gh: unexpected: $*" >&2
      return 9 ;;
  esac
}
sleep() { printf 'sleep %s\n' "$1" >> "$RUNNER_TEMP/calls"; }
"""
# What every case starts from: no listing and no runs, run 11 carrying the
# lint's required check and run 12 the gate's, both passing once watched.
# RUNS<n> is the newest run of each workflow at the helper's nth list of the
# head's runs; a list a case does not give repeats the one before it.
WATCH_CHECKS_DEFAULTS = {
    "LISTING": "none",
    "RUNS1": "",
    "RUNNING": "",
    "FAILING": "",
    "LINT_RUN": "11",
    "GATE_RUN": "12",
    "LINT_BEFORE": "in_progress",
    "GATE_BEFORE": "absent",
    "LINT_DONE": "completed success",
    "GATE_DONE": "completed success",
    "ISDRAFT": "false",
}
# The PR's listing as gh pr checks prints it once every job but the gate has
# passed, which is also how it can look for the previous commit after a push.
STALE_LISTING = (
    "changes\tpass\t5s\nworker\tpass\t40s\ntest\tpass\t9m\n{lint}\tpass\t3m"
)
# A gh call that reads a required check on the head, by name.
READ = "api -X GET repos/example/caail/commits/abc123/check-runs -f check_name="
# The most gh calls the helper may make besides its run watches: two repo views
# at start, the head's SHA, four lists of its newest runs (once, once more after
# the one wait, once after the watches, and once for the verdict) and one of
# those still going, whether the PR is a draft (read only where a required check
# has not passed), and each required check read twice. Each run is watched at
# most once.
WATCH_CHECKS_FIXED_CALLS = 9
# The most lists of the head's runs among those calls.
WATCH_CHECKS_MOST_LISTS = 5
# (label, env, whether it must succeed, sleeps it must take, gh calls it must
# make, phrases its output must hold). `{lint}` and `{gate}` stand for the
# names the table in reference/ci-paths.md gives lint-papers.yml's and
# test.yml's required checks.
WATCH_CHECKS_CASES = [
    (
        "both required checks pass on the head",
        {"RUNS1": "11 12"},
        True,
        0,
        [
            "run watch 11 --exit-status --interval 60",
            "run watch 12 --exit-status --interval 60",
            READ + "{lint}",
            READ + "{gate}",
        ],
        ("every required check completed with success on abc123",),
    ),
    (
        "the PR lists every check passed and no gate, and the gate fails on the head",
        {
            "LISTING": STALE_LISTING,
            "RUNS1": "11 12",
            "FAILING": "12",
            "GATE_DONE": "completed failure",
        },
        False,
        0,
        ["run watch 12 --exit-status --interval 60", READ + "{gate}"],
        ("'{gate}' is completed failure", "abc123"),
    ),
    (
        "the PR lists every check passed and no gate, and the gate passes once "
        "its run ends",
        {"LISTING": STALE_LISTING, "RUNS1": "11 12"},
        True,
        0,
        ["run watch 12 --exit-status --interval 60", READ + "{gate}"],
        (),
    ),
    (
        "the PR lists the previous commit's green checks, and the head has no "
        "run even after the wait",
        {"LISTING": STALE_LISTING},
        False,
        1,
        ["run list --commit abc123"],
        ("watch-checks again", "conflicts with its base", "[skip ci]", "[skip actions]"),
    ),
    (
        "the PR lists the previous commit's green checks, and the head's runs "
        "register after one wait",
        {"LISTING": STALE_LISTING, "RUNS2": "11 12"},
        True,
        1,
        [
            "run watch 11 --exit-status --interval 60",
            "run watch 12 --exit-status --interval 60",
            READ + "{lint}",
            READ + "{gate}",
        ],
        (),
    ),
    (
        "a required check completed with failure on the head",
        {"RUNS1": "11 12", "FAILING": "11", "LINT_DONE": "completed failure"},
        False,
        0,
        [READ + "{lint}"],
        ("'{lint}' is completed failure", "abc123"),
    ),
    (
        "a required check has not passed while the PR is still a draft",
        {"RUNS1": "11 12", "GATE_DONE": "completed failure", "ISDRAFT": "true"},
        False,
        0,
        [READ + "{gate}", "pr view 5 --json isDraft -q .isDraft"],
        ("still a draft", "mark the PR ready", "watch-checks again"),
    ),
    (
        "a required check skipped on the head does not pass",
        {"RUNS1": "11 12", "LINT_DONE": "completed skipped"},
        False,
        0,
        [READ + "{lint}"],
        ("'{lint}' is completed skipped", "abc123"),
    ),
    (
        "a required check with no check run on the head",
        {"RUNS1": "12", "LINT_RUN": "", "LINT_BEFORE": "absent"},
        False,
        0,
        ["run list --commit abc123 --json databaseId,workflowDatabaseId,status"],
        ("'{lint}' has no check run", "abc123"),
    ),
    (
        "the gate's run registers after the watches: one bounded step watches it",
        {
            "RUNS1": "11",
            "RUNNING": "12",
            "RUNS3": "11 12",
            "GATE_BEFORE": "queued",
        },
        True,
        0,
        ["run watch 12 --exit-status --interval 60", READ + "{gate}"],
        (),
    ),
    (
        "the gate still queued after the bounded step",
        {"RUNS1": "11", "GATE_RUN": "", "GATE_BEFORE": "queued"},
        False,
        0,
        ["run list --commit abc123 --json databaseId,workflowDatabaseId,status"],
        ("'{gate}' is queued", "abc123"),
    ),
    (
        "a draft's run failed and the ready run replaced it after the first list",
        {"RUNS1": "11 10", "RUNS2": "11 12", "FAILING": "10"},
        True,
        0,
        [
            "run watch 10 --exit-status --interval 60",
            "run watch 12 --exit-status --interval 60",
        ],
        ("every required check completed with success on abc123",),
    ),
    (
        "a draft's run failed and the ready run has not registered at either look",
        {
            "RUNS1": "11 10",
            "RUNS2": "11 10",
            "FAILING": "10",
            "GATE_RUN": "10",
            "GATE_DONE": "completed failure",
        },
        False,
        0,
        ["run watch 10 --exit-status --interval 60", READ + "{gate}"],
        (
            "'{gate}' is completed failure",
            "run watch-checks again once the newer run has registered",
        ),
    ),
    (
        "a run that registers while the first is watched",
        {"RUNS1": "11", "RUNS2": "11 12"},
        True,
        0,
        [
            "run watch 11 --exit-status --interval 60",
            "run watch 12 --exit-status --interval 60",
        ],
        (),
    ),
    (
        "after one wait, a run, then a late one",
        {"RUNS2": "11", "RUNS3": "11 12"},
        True,
        1,
        [
            "run watch 11 --exit-status --interval 60",
            "run watch 12 --exit-status --interval 60",
        ],
        (),
    ),
    (
        "a late run that fails, beside required checks that pass",
        {"RUNS1": "11 12", "RUNS2": "11 12 13", "FAILING": "13"},
        False,
        0,
        ["run watch 13 --exit-status --interval 60"],
        ("do not merge red",),
    ),
    (
        "a run first listed for the verdict is watched, and it fails",
        {"RUNS1": "11 12", "RUNS3": "11 12 13", "FAILING": "13"},
        False,
        0,
        ["run watch 13 --exit-status --interval 60"],
        ("run 13", "do not merge red"),
    ),
    (
        "runs watched one by one, and one fails",
        {"RUNS1": "11 12 13", "FAILING": "13"},
        False,
        0,
        [
            "run watch 11 --exit-status --interval 60",
            "run watch 12 --exit-status --interval 60",
            "run watch 13 --exit-status --interval 60",
        ],
        ("do not merge red",),
    ),
]


def watch_checks_problems(ship: Path) -> list[str]:
    """Every way `ship-pr.sh watch-checks` misses a case in WATCH_CHECKS_CASES."""
    rows = required_rows(CI_PATHS_MD.read_text())
    names = {wf: check for check, wf, _ in rows}
    lint, gate = names.get("lint-papers.yml"), names.get("test.yml")
    if lint is None or gate is None:
        return [
            "the table in reference/ci-paths.md names no required check for "
            "lint-papers.yml or test.yml, so these cases cannot run"
        ]
    most = WATCH_CHECKS_FIXED_CALLS + 2 * len(rows)
    problems = []
    for label, env, succeeds, sleeps, wanted, phrases in WATCH_CHECKS_CASES:
        script = WATCH_CHECKS_STUB + f"source {shell_quote(str(ship))} watch-checks 5\n"
        full = {**WATCH_CHECKS_DEFAULTS, **env, "LINT_NAME": lint, "GATE_NAME": gate}
        full["LISTING"] = full["LISTING"].format(lint=lint, gate=gate)
        for n in (2, 3, 4):  # the stub answers a fourth list and later with RUNS4
            full.setdefault(f"RUNS{n}", full[f"RUNS{n - 1}"])
        with tempfile.TemporaryDirectory() as tmp:
            calls_file = Path(tmp) / "calls"
            calls_file.write_text("")
            (Path(tmp) / "watched").write_text("")
            code, log, _ = run_bash(f"RUNNER_TEMP={shell_quote(tmp)}\n" + script, full)
            calls = calls_file.read_text().splitlines()
        slept = [c for c in calls if c.startswith("sleep ")]
        listed = [c for c in calls if c.startswith("run list ")]
        watched = [c for c in calls if c.startswith("run watch ")]
        others = [c for c in calls if c not in slept and c not in watched]
        if (code == 0) != succeeds:
            problems.append(
                f"watch-checks, {label}: exit {code} where it must "
                f"{'succeed' if succeeds else 'fail'}: {log}"
            )
        if len(slept) != sleeps:
            problems.append(
                f"watch-checks, {label}: slept {len(slept)} time(s) ({slept}) where "
                f"it must sleep {sleeps}"
            )
        for call in slept:
            seconds = call.split()[1] if len(call.split()) > 1 else ""
            if not seconds.isdigit() or int(seconds) < WATCH_FLOOR_SECONDS:
                problems.append(
                    f"watch-checks, {label}: waited {seconds!r} s, under the "
                    f"{WATCH_FLOOR_SECONDS} s floor"
                )
        if listing := [c for c in calls if c.startswith("pr checks ")]:
            problems.append(
                f"watch-checks, {label}: read the PR's own check listing "
                f"({'; '.join('gh ' + c for c in listing)}), which right after a "
                "push can be the previous commit's, and whose watch ends before "
                "the gate is queued"
            )
        if len(listed) > WATCH_CHECKS_MOST_LISTS:
            problems.append(
                f"watch-checks, {label}: listed the head commit's runs {len(listed)} "
                f"times, where {WATCH_CHECKS_MOST_LISTS} is the most: once, once more "
                "after the one wait, once after the watches end, once for the runs "
                "still going and once for the verdict"
            )
        if len(others) > most:
            problems.append(
                f"watch-checks, {label}: made {len(others)} gh calls besides its "
                f"run watches, where {most} is the most: {others}"
            )
        for call in sorted(set(watched)):
            if watched.count(call) > 1:
                problems.append(
                    f"watch-checks, {label}: watched one run twice: gh {call}"
                )
        for want in wanted:
            want = want.format(lint=lint, gate=gate)
            if not any(c.startswith(want) for c in calls):
                problems.append(
                    f"watch-checks, {label}: never ran gh {want} (it ran: {calls})"
                )
        for want in phrases:
            want = want.format(lint=lint, gate=gate)
            if want not in log:
                problems.append(
                    f"watch-checks, {label}: says nothing with {want!r} in it: {log}"
                )
    return problems


def files_read() -> list[Path]:
    """Every file this script reads, so guards.yml can be held to starting on it."""
    return [
        Path(__file__).resolve(),
        SHIP_PR,
        *workflow_files(),
        *SKILL_MARKDOWN,
        CI_PATHS_MD,
        *NAME_COPY_FILES,
    ]


def guards_reach_problems(guards: list[str], ship_src: str) -> list[str]:
    """Each file this script reads that guards.yml's list would not start on.

    Matched with ship-pr.sh's own `matches_any`, the matcher assertion 9 holds
    to the workflows, so this asks the question the way the rest of the check
    answers it.
    """
    matcher = path_matches_source(ship_src)
    if matcher is None:
        return ["path_matches() or matches_any() is missing from ship-pr.sh"]
    rels = sorted({str(f.relative_to(ROOT)) for f in files_read()})
    checks = "".join(
        f'if matches_any {shell_quote(r)} "$LIST"; then echo "y {r}"; '
        f'else echo "n {r}"; fi\n'
        for r in rels
    )
    code, log, _ = run_bash(matcher + checks, {"LIST": " ".join(guards)})
    if code != 0:
        return [f"could not match the files this script reads: {log}"]
    return [
        f"{line[2:]} is read by check-ci-paths.py and guards.yml does not start on "
        "it, so a pull request changing only it merges without this check, and the "
        "next one that runs it goes red for it. Add it to guards.yml's pull_request "
        "and push paths, and to GUARDS_PATHS in ship-pr.sh"
        for line in log.splitlines()
        if line.startswith("n ")
    ]


# Assertion 13: `ship-pr.sh preflight` run whole, with gh and git stubbed.
# changed_paths lists both sides of a rename (--no-renames), which the suite
# prediction needs; but a renamed or deleted page's old path 404s once the
# branch merges, so it must not be suggested as a route to check live. Its count
# is of paths, so the header that prints it must say a rename is listed twice.
RENAME_HEADER = "a renamed file is listed at its old and its new path"
PREFLIGHT_STUB = r"""gh() {
  case "$*" in
    "repo view --json nameWithOwner -q .nameWithOwner") echo example/caail ;;
    "repo view --json defaultBranchRef -q .defaultBranchRef.name") echo main ;;
    "auth status") return 0 ;;
    "repo view example/caail --json visibility --jq .visibility") echo PUBLIC ;;
    *)
      echo "stub gh: unexpected: $*" >&2
      return 9 ;;
  esac
}
git() {
  case "$*" in
    "rev-parse --abbrev-ref HEAD") echo ci/example ;;
    "status --porcelain") ;;
    "fetch -q origin main") ;;
    "diff --name-only --no-renames origin/main...HEAD") printf '%s\n' $CHANGED ;;
    "diff --name-only --no-renames --diff-filter=d origin/main...HEAD")
      printf '%s\n' $PRESENT ;;
    *)
      echo "stub git: unexpected: $*" >&2
      return 9 ;;
  esac
}
"""
# (label, changed paths, paths still present at the head, routes to suggest,
# whether the suites are predicted)
PREFLIGHT_CASES = [
    (
        "a renamed dataset page",
        "Datasets/OldFish.md Datasets/Fish.md",
        "Datasets/Fish.md",
        {"datasets/fish"},
        "yes",
    ),
    ("a deleted dataset page", "Datasets/Gone.md", "", set(), "yes"),
    ("an edited papers page", "Papers.md", "Papers.md", {"papers/explorer"}, "yes"),
    ("the deposit metadata", ".zenodo.json", ".zenodo.json", set(), "yes"),
    (
        "a change with no page",
        ".claude/rules/publishing.md",
        ".claude/rules/publishing.md",
        set(),
        "no",
    ),
]


def preflight_problems(ship: Path) -> list[str]:
    """Every way `ship-pr.sh preflight` misses a case in PREFLIGHT_CASES."""
    problems = []
    names = [row[0] for row in required_rows(CI_PATHS_MD.read_text())]
    for label, changed, present, routes, suites in PREFLIGHT_CASES:
        script = PREFLIGHT_STUB + f"source {shell_quote(str(ship))} preflight\n"
        code, log, _ = run_bash(script, {"CHANGED": changed, "PRESENT": present})
        if code != 0:
            problems.append(f"preflight, {label}: exit {code}: {log}")
            continue
        problems += [
            f"preflight, {label}: does not name the required check {name!r}"
            for name in names
            if f"{name} (required)" not in log
        ]
        header = next(
            (x for x in log.splitlines() if x.startswith("Changed paths (")), ""
        )
        if not header.startswith(f"Changed paths ({len(changed.split())}") or (
            RENAME_HEADER not in header
        ):
            problems.append(
                f"preflight, {label}: its changed-path header {header!r} does not "
                f"count the {len(changed.split())} paths listed and say "
                f"{RENAME_HEADER!r}, so a rename's two paths read as two files changed"
            )
        line = next(
            (x for x in log.splitlines() if x.startswith("Suggested routes")), ""
        )
        got = set() if "none derived" in line else set(line.split(":", 1)[-1].split())
        if got != routes:
            problems.append(
                f"preflight, {label}: suggests routes {sorted(got)}, where "
                f"{sorted(routes)} is right (a route for a path the head no longer "
                "has 404s once the branch merges)"
            )
        predicted = re.search(r"test\.yml's suites on the PR:\s+(\w+)", log)
        if predicted is None or predicted.group(1) != suites:
            problems.append(
                f"preflight, {label}: predicts suites "
                f"{predicted.group(1) if predicted else 'nothing'}, where {suites} "
                "is right"
            )
    return problems


def trigger_type_problems(name: str, doc) -> list[str]:
    """What breaks assertion 8 in one parsed workflow; empty when nothing does.

    `on:` written as a string or a list takes GitHub's default types, and so
    does a trigger with no mapping under it; only a mapping can list `types:`.
    A workflow in READY_WORKFLOWS must list them, with `ready_for_review`;
    every other workflow must not.
    """
    # PyYAML resolves the bare key `on:` to the boolean True (YAML 1.1 tag).
    trig = doc.get("on", doc.get(True)) if isinstance(doc, dict) else None
    trig = trig if isinstance(trig, dict) else {}
    ready = name in READY_WORKFLOWS
    fix = f"update the {READY_ROW}, and step 5 of SKILL.md, which points at it"
    problems = []
    for ev in PR_TRIGGERS:
        block = trig.get(ev)
        types = block.get("types") if isinstance(block, dict) else None
        if types is None:
            if ready and ev == "pull_request":
                problems.append(
                    f"{name} lists no types: under pull_request, so marking a PR ready "
                    f"starts nothing, while its suites skip on a draft; {fix}"
                )
            continue
        listed = [str(t) for t in (types if isinstance(types, list) else [types])]
        if not ready:
            problem = (
                f"{name} lists types: under {ev} ({', '.join(listed)}). The "
                f"{READY_ROW} says only {', '.join(sorted(READY_WORKFLOWS))} does; {fix}"
            )
            if "ready_for_review" in listed:
                problem += ": marking a PR ready now starts this workflow"
            problems.append(problem)
            continue
        if missing := [t for t in DEFAULT_TYPES if t not in listed]:
            problems.append(
                f"{name} lists types: under {ev} without {', '.join(missing)}, so "
                "GitHub would not start it there, and a required check it carries "
                "would wait for a run that never comes"
            )
        if "ready_for_review" not in listed:
            problems.append(
                f"{name} lists types: under {ev} without ready_for_review, so marking "
                f"a PR ready starts nothing, while its suites skip on a draft; {fix}"
            )
    return problems


# Assertion 8 the same way, on workflows written here. For a workflow outside
# READY_WORKFLOWS the accepted ones take GitHub's default types in each way a
# workflow can: a `pull_request` mapping with only `paths:`, and `on:` as a
# list, and each rejected one lists `types:`. For test.yml the accepted one
# lists the defaults and ready_for_review, and each rejected one drops one.
GOOD_WORKFLOW = """\
on:
  pull_request:
    paths:
      - site/**
  push:
    branches: [main]
  workflow_dispatch:
"""
GOOD_LIST_WORKFLOW = "on: [push, pull_request]\n"
PR_PATHS = "  pull_request:\n    paths:\n"
REJECTED_WORKFLOWS = [
    (
        "ready_for_review in the types",
        GOOD_WORKFLOW.replace(
            PR_PATHS,
            "  pull_request:\n"
            "    types: [opened, synchronize, reopened, ready_for_review]\n"
            "    paths:\n",
        ),
        "now starts this workflow",
    ),
    (
        "types without ready_for_review",
        GOOD_WORKFLOW.replace(
            PR_PATHS, "  pull_request:\n    types: [opened, synchronize]\n    paths:\n"
        ),
        "lists types: under pull_request (opened, synchronize)",
    ),
    (
        "types on pull_request_target",
        GOOD_WORKFLOW + "  pull_request_target:\n    types: [ready_for_review]\n",
        "lists types: under pull_request_target",
    ),
]
READY_TYPES = "    types: [opened, synchronize, reopened, ready_for_review]\n"
GOOD_READY_WORKFLOW = f"""\
on:
  pull_request:
{READY_TYPES}  push:
    branches: [main]
"""
REJECTED_READY_WORKFLOWS = [
    (
        "no types",
        GOOD_READY_WORKFLOW.replace(READY_TYPES, ""),
        "lists no types: under pull_request",
    ),
    (
        "no ready_for_review",
        GOOD_READY_WORKFLOW.replace(", ready_for_review", ""),
        "without ready_for_review",
    ),
    (
        "no synchronize",
        GOOD_READY_WORKFLOW.replace(" synchronize,", ""),
        "without synchronize",
    ),
    ("on: as a list", "on: [push, pull_request]\n", "lists no types:"),
]


def trigger_fixture_check(src: str) -> list[str]:
    return trigger_type_problems("fixture.yml", yaml.safe_load(src))


def ready_fixture_check(src: str) -> list[str]:
    return trigger_type_problems(min(READY_WORKFLOWS), yaml.safe_load(src))


TRIGGER_FIXTURES = (
    ("workflow", trigger_fixture_check, GOOD_WORKFLOW, REJECTED_WORKFLOWS),
    ("workflow with on: as a list", trigger_fixture_check, GOOD_LIST_WORKFLOW, []),
    (
        "ready workflow",
        ready_fixture_check,
        GOOD_READY_WORKFLOW,
        REJECTED_READY_WORKFLOWS,
    ),
)


def fixture_self_test(fixtures) -> list[str]:
    """Every way a check fails to accept or reject its fixtures."""
    failures = []
    for label, check, good, rejected in fixtures:
        if got := check(good):
            failures.append(f"rejects the accepted {label} fixture: {got}")
        for case, src, phrase in rejected:
            got = check(src)
            if not any(phrase in p for p in got):
                failures.append(
                    f"{label}, {case}: expected a problem saying {phrase!r}, got {got}"
                )
    return failures


def main() -> int:
    filters, negated, list_problems = load_filters()
    if not filters:
        sys.exit(f"check-ci-paths: no paths-bearing workflows found under {WORKFLOWS}")
    ok = True

    print(f"=== discovered {len(filters)} paths-bearing workflow(s) "
          f"of {len(workflow_files())} total ===")
    for wf, evs in filters.items():
        print(f"  {wf}  [{', '.join(evs)}]")

    print("\n=== no workflow filters with paths-ignore ===")
    if negated:
        ok = False
        print("  [FAIL] ship-pr.sh's matchers cannot express negation, so these "
              "cannot be predicted:")
        for n in negated:
            print(f"           {n} uses paths-ignore")
    else:
        print("  [PASS] none")

    print(f"\n=== each {JOB_LIST_ENV} list is the one list that decides ===")
    if list_problems:
        ok = False
        print("  [FAIL] which list decides what a pull request runs is unclear")
        for problem in list_problems:
            print(f"           {problem}")
    else:
        print("  [PASS] none is doubled, or beside a pull_request filter")

    print("\n=== every pattern is a form ship-pr.sh's path_matches understands ===")
    for wf, evs in filters.items():
        for ev, paths in evs.items():
            bad = [p for p in paths if not any(rx.match(p) for rx in SUPPORTED)]
            if bad:
                ok = False
                print(f"  [FAIL] {wf} [{ev}]")
                for p in bad:
                    print(f"           unsupported pattern {p!r}: path_matches handles "
                          "'*.md', 'prefix/**' and literals only, and would silently "
                          "match nothing. Teach path_matches first, or use a supported form.")
            else:
                print(f"  [PASS] {wf} [{ev}]")

    print("\n=== every paths-bearing workflow has a predictor in ship-pr.sh ===")
    for wf, evs in filters.items():
        stem = Path(wf).stem
        var = var_name(stem)
        got = declared(var)
        if got is None:
            ok = False
            print(f"  [FAIL] {wf} -> {var}")
            print(f"           no {var}= in ship-pr.sh, so preflight cannot predict this "
                  "workflow. Add it (named for the file), a matches_* wrapper, and a "
                  "call in cmd_preflight.")
            continue
        ev = deciding(evs)
        ok &= report(f"{var} == {wf} [{ev}]", evs[ev], got, wf, "ship-pr.sh")

    print("\n=== every predictor is wired into cmd_preflight ===")
    for wf in filters:
        stem = Path(wf).stem
        fn, defined, called = wrapper_state(stem)
        if defined and called:
            print(f"  [PASS] {fn} is defined and called")
            continue
        ok = False
        print(f"  [FAIL] {wf} -> {fn}")
        if not defined:
            print(f"           no {fn}() in ship-pr.sh. The pattern list alone predicts "
                  "nothing.")
        elif not called:
            print(f"           {fn}() exists but cmd_preflight never calls it, so the "
                  "prediction is silently absent while every set comparison passes.")

    print("\n=== the orphan check accepts and rejects its own fixtures ===")
    failures = fixture_self_test(ORPHAN_FIXTURES)
    if failures:
        ok = False
        print("  [FAIL] the check below cannot be trusted:")
        for failure in failures:
            print(f"           {failure}")
    else:
        print(
            f"  [PASS] {sum(len(f[3]) for f in ORPHAN_FIXTURES)} rejected, "
            f"{len(ORPHAN_FIXTURES)} accepted, as expected"
        )

    print("\n=== every list and wrapper in ship-pr.sh mirrors a workflow ===")
    problems = orphan_problems(SHIP_PR.read_text(), {Path(wf).stem for wf in filters})
    if problems:
        ok = False
        print("  [FAIL] ship-pr.sh predicts from a list nothing pins")
        for problem in problems:
            print(f"           {problem}")
    else:
        print("  [PASS] each *_PATHS list and matches_* wrapper has a workflow list")

    print("\n=== every list a workflow carries agrees ===")
    for wf, evs in filters.items():
        if len(evs) < 2:
            print(f"  [SKIP] {wf}: only [{', '.join(evs)}]")
            continue
        first, *rest = evs
        for other in rest:
            ok &= report(
                f"{wf}: {first} == {other}", evs[first], evs[other], first, other
            )

    print("\n=== everything that deploys is also tested ===")
    deploy = filters.get("docs.yml", {}).get("push", [])
    test_lists = filters.get("test.yml", {})
    test = test_lists[deciding(test_lists)] if test_lists else []
    ok &= contains("docs.yml paths are a subset of test.yml's", test, deploy,
                   "deploys but is not covered by test.yml")

    print("\n=== canonical content is both tested and deployed (the Primers class) ===")
    ok &= contains("test.yml covers all canonical content", test, CONTENT_PATHS,
                   "canonical content not covered by test.yml")
    ok &= contains("docs.yml covers all canonical content", deploy, CONTENT_PATHS,
                   "canonical content not covered by docs.yml")

    print(
        f"\n=== {GATE[0]}'s change-detection and gate steps, and ship-pr.sh's "
        "matcher, meet their fixtures ==="
    )
    gate_doc = yaml.safe_load((WORKFLOWS / GATE[0]).read_text())
    problems = step_script_problems(gate_doc, SHIP_PR.read_text(), test)
    problems += find_steps_fixture_failures()
    if problems:
        ok = False
        print("  [FAIL] a step or the matcher decides wrongly")
        for problem in problems:
            print(f"           {problem}")
    else:
        print(
            f"  [PASS] the suites run for a path each of {len(test)} patterns matches, "
            f"{len(MATCH_CASES)} match cases agree with ship-pr.sh, "
            f"{len(BAD_LISTS)} bad lists stop the step, and the gate decides "
            f"{len(GATE_CASES)} cases as expected"
        )

    print("\n=== the watch check accepts and rejects its own fixtures ===")
    failures = fixture_self_test(WATCH_FIXTURES)
    if failures:
        ok = False
        print("  [FAIL] the check below cannot be trusted:")
        for failure in failures:
            print(f"           {failure}")
    else:
        print(
            f"  [PASS] {sum(len(f[3]) for f in WATCH_FIXTURES)} rejected, "
            f"{len(WATCH_FIXTURES)} accepted, as expected"
        )

    print(
        f"\n=== every gh watch the skill runs waits {WATCH_FLOOR_SECONDS} s or more ==="
    )
    problems = watch_problems(SHIP_PR.read_text())
    for md in SKILL_MARKDOWN:
        problems += markdown_watch_problems(md.name, md.read_text())
    if problems:
        ok = False
        print("  [FAIL] the skill's watches")
        for problem in problems:
            print(f"           {problem}")
    else:
        print(
            "  [PASS] every watch in ship-pr.sh goes through a read-only gh_watch "
            f"at or above the {WATCH_FLOOR_SECONDS} s floor, and "
            f"{len(SKILL_MARKDOWN)} Markdown files name no gh watch"
        )

    print("\n=== the merge check accepts and rejects its own fixtures ===")
    failures = fixture_self_test(MERGE_FIXTURES)
    if failures:
        ok = False
        print("  [FAIL] the check below cannot be trusted:")
        for failure in failures:
            print(f"           {failure}")
    else:
        print(
            f"  [PASS] {sum(len(f[3]) for f in MERGE_FIXTURES)} rejected, "
            f"{len(MERGE_FIXTURES)} accepted, as expected"
        )

    print("\n=== no gh pr merge in ship-pr.sh passes --delete-branch ===")
    problems = merge_problems(SHIP_PR.read_text())
    if problems:
        ok = False
        print("  [FAIL] ship-pr.sh's merge")
        for problem in problems:
            print(f"           {problem}")
    else:
        print(
            "  [PASS] no line of ship-pr.sh holds --delete-branch, and no gh merge "
            "line holds a short flag with a d"
        )

    print("\n=== the trigger check accepts and rejects its own fixtures ===")
    failures = fixture_self_test(TRIGGER_FIXTURES)
    if failures:
        ok = False
        print("  [FAIL] the check below cannot be trusted:")
        for failure in failures:
            print(f"           {failure}")
    else:
        print(
            f"  [PASS] {sum(len(f[3]) for f in TRIGGER_FIXTURES)} rejected, "
            f"{len(TRIGGER_FIXTURES)} accepted, as expected"
        )

    print(
        "\n=== only test.yml lists types: under a pull request trigger, "
        "with ready_for_review ==="
    )
    problems = [
        f"{name} is in READY_WORKFLOWS and is not a workflow here; {READY_ROW} names it"
        for name in sorted(READY_WORKFLOWS - {wf.name for wf in workflow_files()})
    ]
    for wf in workflow_files():
        problems += trigger_type_problems(wf.name, yaml.safe_load(wf.read_text()))
    if problems:
        ok = False
        print("  [FAIL] a workflow's pull request trigger")
        for problem in problems:
            print(f"           {problem}")
    else:
        print(
            f"  [PASS] {', '.join(sorted(READY_WORKFLOWS))} lists the default types "
            f"and ready_for_review, and no other of the {len(workflow_files())} "
            "workflows lists types: under a pull request trigger"
        )

    print("\n=== the required-checks check accepts and rejects its own fixtures ===")
    failures = required_fixture_failures()
    if failures:
        ok = False
        print("  [FAIL] the check below cannot be trusted:")
        for failure in failures:
            print(f"           {failure}")
    else:
        print(
            f"  [PASS] {len(REJECTED_REQUIRED)} rejected, "
            f"{len(ACCEPTED_REQUIRED) + 1} accepted, {len(NAME_COPY_CASES)} "
            f"name-copy cases, and {len(REJECTED_LIST)} rejected and 1 accepted "
            "ship-pr.sh list, as expected"
        )

    print("\n=== every required check reports on every pull request, stably named ===")
    rows = required_rows(CI_PATHS_MD.read_text())
    docs = {wf.name: yaml.safe_load(wf.read_text()) for wf in workflow_files()}
    texts = {wf.name: wf.read_text() for wf in workflow_files()}
    problems = required_problems(rows, docs, texts)
    copies = {}
    for f in NAME_COPY_FILES:
        base = SKILL_DIR if SKILL_DIR in f.parents else ROOT
        if not f.is_file():
            problems.append(
                f"{f.relative_to(base)} is missing, so no copy there was read"
            )
            continue
        copies[str(f.relative_to(base))] = f.read_text()
    problems += name_copy_problems([row[0] for row in rows], copies)
    problems += required_list_problems(SHIP_PR.read_text(), [row[0] for row in rows])
    if problems:
        ok = False
        print("  [FAIL] the required checks")
        for problem in problems:
            print(f"           {problem}")
    else:
        print(
            f"  [PASS] {', '.join(repr(r[0]) for r in rows)}: each a job in a workflow "
            "that starts on every pull request, and in ship-pr.sh's one list of them"
        )

    print("\n=== guards.yml starts on every file this check reads ===")
    guards_lists = filters.get("guards.yml", {})
    problems = guards_reach_problems(
        guards_lists[deciding(guards_lists)] if guards_lists else [],
        SHIP_PR.read_text(),
    )
    if problems:
        ok = False
        print("  [FAIL] a change this check guards can skip it")
        for problem in problems:
            print(f"           {problem}")
    else:
        print(f"  [PASS] all {len(set(files_read()))} files it reads")

    print(
        "\n=== watch-checks passes only on the required checks passed on the PR's "
        "head, waiting at most once ==="
    )
    problems = watch_checks_problems(SHIP_PR)
    if problems:
        ok = False
        print("  [FAIL] ship-pr.sh watch-checks")
        for problem in problems:
            print(f"           {problem}")
    else:
        print(
            f"  [PASS] {len(WATCH_CHECKS_CASES)} cases, each read by the head's SHA, "
            f"each wait at or above the {WATCH_FLOOR_SECONDS} s floor and no more "
            "than one, and the gh calls bounded"
        )

    print("\n=== preflight suggests a route only for a path the head still has ===")
    problems = preflight_problems(SHIP_PR)
    if problems:
        ok = False
        print("  [FAIL] ship-pr.sh preflight")
        for problem in problems:
            print(f"           {problem}")
    else:
        print(
            f"  [PASS] {len(PREFLIGHT_CASES)} cases, each naming every required "
            "check, and its changed-path header saying a rename is listed twice"
        )

    print("\nALL PASS" if ok else "\nFAILURES — see above")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
