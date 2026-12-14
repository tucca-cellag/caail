#!/usr/bin/env python3
"""Assert the CI path filters stay consistent with each other and with ship-pr.sh.

`ship-pr.sh` predicts which jobs a PR will trigger, so it mirrors each workflow's
`paths:`. That duplication drifted three times while carrying a comment warning
that it drifts, and twice it made preflight predict "no job" where a job runs.
This is the check that comment could not be.

**The workflow list is discovered, not enumerated.** Every `.yml` in
`.github/workflows/` that carries a `paths:` filter must have a matching
`<STEM>_PATHS` variable in `ship-pr.sh` (`lint-papers.yml` -> `LINT_PAPERS_PATHS`).
Hand-listing the workflows here would reproduce, one level up, the exact defect
this script exists to catch.

Eight assertions, each guarding a failure this repo has actually had. The first
five are about the path filters:

1. **Every pattern is a form `path_matches` can evaluate.** A set comparison
   alone would accept `**.md` or `Datasets/*.md` while `path_matches` falls
   through to a literal comparison and matches nothing — predicting "no job" for
   every file it should cover. Comparing strings without checking they are
   *interpretable* leaves the dangerous direction open.

2. **Every paths-bearing workflow has a predictor, and every predictor a
   workflow list**, so a new workflow cannot be invisible to preflight, and a
   workflow that stops carrying a list (because it now starts on every change)
   cannot leave its old list predicting from patterns nothing pins. Fixtures
   check the second half in both directions on every run.

3. **Each workflow's `pull_request` and `push` filters agree** where it has both.
   A filter that fires on PRs but not on pushes to main is the same silent gap
   one level down.

4. **Everything that deploys is also tested** (`docs.yml` paths are a subset of
   `test.yml`'s). Fully derivable from the two workflows, no curated list.

5. **Canonical content reaches both.** This is the class that produced the
   `Primers/**` bug: present in `test.yml`, absent from `docs.yml`, so a change
   was tested, merged, and never published. Assertion 4 catches the reverse
   direction; this one needs to know which paths are *content*, so
   `CONTENT_PATHS` below is hand-kept and is this script's own weak point —
   adding a canonical directory means adding it there, or the guard will confirm
   an incomplete set is complete.

The last three are not about paths. They ride along because this script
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

8. **No workflow's `pull_request` or `pull_request_target` trigger lists
   `types:`.** The ship skill's gotchas row "Marking a PR ready runs no CI"
   states it as a fact: with no `types:`, each workflow runs on GitHub's
   defaults (opened, synchronize, reopened), so marking a PR ready starts
   nothing. A workflow that adds `types:`, `ready_for_review` above all,
   makes the row wrong, so this fails and names the row to update rather
   than leaving a hand-typed fact beside the workflows unchecked. Fixtures
   check it in both directions on every run.

The ship-pr.sh comparison is deliberately a set comparison of pattern strings
rather than a glob evaluation: it asks the question that keeps going wrong
("do these name the same things") without reimplementing GitHub's matching
semantics, where a subtle error would turn an obviously stale predictor into a
confidently wrong one. `path_matches` owns the semantics; assertion 1 keeps the
patterns inside what it understands.

Run from anywhere:  python3 .claude/skills/caail-pr-wrapup/check-ci-paths.py
"""
import re
import sys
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
# starts a run (assertion 8), and the row that says it does not.
PR_TRIGGERS = ("pull_request", "pull_request_target")
READY_ROW = 'gotchas row "Marking a PR ready runs no CI" (reference/gotchas.md)'

# The three pattern forms ship-pr.sh's `path_matches` implements, and no others.
SUPPORTED = (
    re.compile(r"^\*\.md$"),            # bare *.md — GitHub scopes it to the ROOT
    re.compile(r"^[^*?!\[\]]+/\*\*$"),  # prefix/** subtree
    re.compile(r"^[^*?!\[\]]+$"),       # a literal path
)

TRIGGERS = ("pull_request", "push")


def var_name(stem: str) -> str:
    """lint-papers -> LINT_PAPERS_PATHS."""
    return stem.upper().replace("-", "_") + "_PATHS"


def workflow_files() -> list[Path]:
    """Both extensions: GitHub runs `.yaml` workflows identically to `.yml`, and a
    `.yaml` one slipping past this glob would be invisible to every assertion
    below — the same 'confirms an incomplete set is complete' failure the
    CONTENT_PATHS caveat warns about, in the part that claims to be derived."""
    return sorted(list(WORKFLOWS.glob("*.yml")) + list(WORKFLOWS.glob("*.yaml")))


def load_filters() -> tuple[dict[str, dict[str, list[str]]], list[str]]:
    """({workflow: {trigger: paths}}, [workflows using paths-ignore]).

    `paths-ignore` is reported rather than skipped: ship-pr.sh's matcher model
    has no way to express negation, so a workflow filtered that way cannot be
    predicted at all. Silently treating it as filterless is how it would become
    invisible.
    """
    out: dict[str, dict[str, list[str]]] = {}
    negated: list[str] = []
    for wf in workflow_files():
        doc = yaml.safe_load(wf.read_text())
        # PyYAML resolves the bare key `on:` to the boolean True (YAML 1.1 tag).
        trig = doc.get("on", doc.get(True)) if isinstance(doc, dict) else None
        if not isinstance(trig, dict):
            continue
        found = {}
        for ev in TRIGGERS:
            block = trig.get(ev)
            if not isinstance(block, dict):
                continue
            if isinstance(block.get("paths-ignore"), list):
                negated.append(f"{wf.name} [{ev}]")
            if isinstance(block.get("paths"), list):
                found[ev] = block["paths"]
        if found:
            out[wf.name] = found
    return out, negated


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
`ship-pr.sh watch-checks` uses --watch.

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


def trigger_type_problems(name: str, doc) -> list[str]:
    """What breaks assertion 8 in one parsed workflow; empty when nothing does.

    `on:` written as a string or a list takes GitHub's default types, and so
    does a trigger with no mapping under it; only a mapping can list `types:`.
    """
    # PyYAML resolves the bare key `on:` to the boolean True (YAML 1.1 tag).
    trig = doc.get("on", doc.get(True)) if isinstance(doc, dict) else None
    if not isinstance(trig, dict):
        return []
    problems = []
    for ev in PR_TRIGGERS:
        block = trig.get(ev)
        if not isinstance(block, dict) or "types" not in block:
            continue
        types = block["types"]
        listed = types if isinstance(types, list) else [types]
        problem = (
            f"{name} lists types: under {ev} ({', '.join(map(str, listed))}). "
            f"The {READY_ROW} says no workflow does; update that row, and step 5 of "
            "SKILL.md, which points at it"
        )
        if "ready_for_review" in listed:
            problem += ": marking a PR ready now starts this workflow"
        problems.append(problem)
    return problems


# Assertion 8 the same way, on workflows written here. The accepted ones take
# GitHub's default types in each way a workflow can: a `pull_request` mapping
# with only `paths:`, and `on:` as a list. Each rejected one lists `types:`.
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


def trigger_fixture_check(src: str) -> list[str]:
    return trigger_type_problems("fixture.yml", yaml.safe_load(src))


TRIGGER_FIXTURES = (
    ("workflow", trigger_fixture_check, GOOD_WORKFLOW, REJECTED_WORKFLOWS),
    ("workflow with on: as a list", trigger_fixture_check, GOOD_LIST_WORKFLOW, []),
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
    filters, negated = load_filters()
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
        ev = "pull_request" if "pull_request" in evs else next(iter(evs))
        ok &= report(f"{var} == {wf} [{ev}].paths", evs[ev], got, wf, "ship-pr.sh")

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

    print("\n=== each workflow's pull_request and push filters agree ===")
    for wf, evs in filters.items():
        if len(evs) < 2:
            print(f"  [SKIP] {wf}: only [{', '.join(evs)}]")
            continue
        ok &= report(f"{wf}: pull_request == push",
                     evs["pull_request"], evs["push"], "pull_request", "push")

    print("\n=== everything that deploys is also tested ===")
    deploy = filters.get("docs.yml", {}).get("push", [])
    test = filters.get("test.yml", {}).get("pull_request", [])
    ok &= contains("docs.yml paths are a subset of test.yml's", test, deploy,
                   "deploys but is not covered by test.yml")

    print("\n=== canonical content is both tested and deployed (the Primers class) ===")
    ok &= contains("test.yml covers all canonical content", test, CONTENT_PATHS,
                   "canonical content not covered by test.yml")
    ok &= contains("docs.yml covers all canonical content", deploy, CONTENT_PATHS,
                   "canonical content not covered by docs.yml")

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

    print("\n=== no pull_request trigger lists types: (marking ready runs no CI) ===")
    problems = []
    for wf in workflow_files():
        problems += trigger_type_problems(wf.name, yaml.safe_load(wf.read_text()))
    if problems:
        ok = False
        print("  [FAIL] a workflow's pull request trigger")
        for problem in problems:
            print(f"           {problem}")
    else:
        print(
            f"  [PASS] none of the {len(workflow_files())} workflows lists types: "
            "under a pull request trigger"
        )

    print("\nALL PASS" if ok else "\nFAILURES — see above")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
