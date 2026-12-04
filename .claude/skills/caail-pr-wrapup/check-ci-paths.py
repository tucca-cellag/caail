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

2. **Every paths-bearing workflow has a predictor**, so a new workflow cannot be
   invisible to preflight.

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

7. **No `gh pr merge` in `ship-pr.sh` passes `--delete-branch`**, written as
   `--delete-branch`, `--delete-branch=<bool>`, `-d`, or `d` inside a cluster
   of boolean short flags such as `-md`. In gh 2.106.0 the flag adds a local
   step after the remote merge that runs `git worktree remove` on a linked
   worktree holding the head branch, and a non-forced remove still deletes a
   worktree whose only extra files are gitignored. The script deletes the
   remote branch through the API instead, and the local branch and its
   worktree are left for the skill's step 8 (tucca-cellag/caail-planning#932).
   Even `--delete-branch=false` is refused: the line should not carry the
   flag at all.

   What it reads: each logical line is split into words by `shlex` (POSIX
   quotes, with `( ) ; & | < >` split off as operators), and a quoted word
   that still holds a `$(...)` or backtick substitution is split again, so a
   merge inside `out="$(gh pr merge ...)"` or backticks is found. A merge is
   `gh`, then `pr`, then persistent flags each with at most one value
   (`gh pr --repo "$REPO" merge`), then `merge`, and every merge on a line is
   read. Its flags end at `--`, `;`, `&`, `|`, `&&`, `||`, a `)` closing a
   substitution, or a backtick, so a `git branch -d` after `&&` is not read
   as one; a redirection and its target are skipped, so `-d>/dev/null` and a
   `-d` after `>/dev/null` are both caught. A line whose quotes do not close
   cannot be split, and if it looks like it holds a merge it fails the check
   rather than passing unread.

   What it does not read: a `gh` spelled through a variable or `eval`, as in
   assertion 6, and a flag passed through an expansion, such as `"$@"` or
   `${EXTRA:-}`. The check reads the words as written, not what they expand
   to, and refusing every word with a `$` in it would also refuse the `"$pr"`
   every merge passes. Comments are not recognised, so a trailing comment on
   a merge line is read as its words, which errs toward a red run. Fixtures
   check it in both directions on every run.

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
import shlex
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

# A line that might hold a gh merge. Used only for a line that cannot be split
# into shell words (an unbalanced quote), which then fails rather than passing
# unread (assertion 7).
MERGE_HINT = re.compile(r"\bgh\b.*\bpr\b.*\bmerge\b")
# The characters shlex splits off as operators when `punctuation_chars` is set.
SHELL_OPERATOR_CHARS = frozenset("();<>|&")
# How many times a substitution inside a quoted word is split again.
SUBSTITUTION_DEPTH = 5
# `--delete-branch`, bare or with a value.
DELETE_BRANCH_LONG = re.compile(r"--delete-branch(?:=.*)?")
# A cluster of short flags, `-d` or `-md` or `-d=true`.
SHORT_CLUSTER = re.compile(r"-([A-Za-z]+)(?:=.*)?")
# gh pr merge's boolean short flags, which a cluster can combine (`-md`); `d` is
# --delete-branch. Any other letter takes a value (-A, -b, -F, -t, -R), and the
# rest of the cluster is that value, so the scan stops there.
MERGE_BOOLEAN_SHORTS = set("dmrs")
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


def shell_words(text: str, depth: int = 0) -> list[str]:
    """A shell command line split into words the way `shlex` splits it.

    POSIX quoting, with `( ) ; & | < >` split off as operator words, and each
    backtick made a word of its own. A word that still holds a `$(...)` or a
    backtick after its quotes are removed came from a quoted substitution, as
    in `out="$(gh pr merge ...)"`, which shlex reads as one word since it does
    not know a substitution opens new quotes; that word is split again, so a
    merge inside it is found. Comments are not recognised: a trailing comment
    is read as words, which errs toward a red run. Raises ValueError on a
    quote that does not close.
    """
    lexer = shlex.shlex(text.replace("`", " ` "), posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    lexer.commenters = ""
    words = []
    for word in lexer:
        if word != "`" and ("$(" in word or "`" in word) and depth < SUBSTITUTION_DEPTH:
            words.extend(shell_words(word, depth + 1))
        else:
            words.append(word)
    return words


def is_operator(word: str) -> bool:
    """A word shlex split off as an operator, or a backtick."""
    return word == "`" or (bool(word) and set(word) <= SHELL_OPERATOR_CHARS)


def delete_branch_flags(words: list[str]) -> list[str]:
    """Each of a gh pr merge's arguments that asks gh to delete the branch.

    `words` are the shell words after `merge`. The merge's arguments end at
    `--` or at an operator that ends a command: `;`, `&`, `|`, `&&`, `||`, a
    `)` closing a substitution, or a backtick. A redirection is not an end:
    it and its target are skipped, since a flag after `>/dev/null` still
    reaches gh. A value that happens to look like `-d` reads as a flag, which
    errs toward a red run, never toward a missed flag.
    """
    found = []
    skip_target = False
    for word in words:
        if skip_target:
            skip_target = False
            continue
        if is_operator(word):
            if "<" in word or ">" in word:
                skip_target = True
                continue
            break
        if word == "--":
            break
        if DELETE_BRANCH_LONG.fullmatch(word):
            found.append(word)
        elif cluster := SHORT_CLUSTER.fullmatch(word):
            for letter in cluster.group(1):
                if letter == "d":
                    found.append(word)
                    break
                if letter not in MERGE_BOOLEAN_SHORTS:
                    break
    return found


def merges_in(words: list[str]) -> list[list[str]]:
    """For each gh pr merge in `words`, the arguments that delete the branch.

    A merge is `gh` (or a path ending in `/gh`), any flags, `pr`, any
    persistent flags each with at most one value (`-R owner/repo`,
    `--repo "$REPO"`), then `merge`. Every merge is read, so a clean one does
    not hide a second one after `&&`.
    """
    merges = []
    i = 0
    while i < len(words):
        if words[i].rsplit("/", 1)[-1] != "gh":
            i += 1
            continue
        j = i + 1
        while j < len(words) and words[j].startswith("-"):
            j += 1
        if j >= len(words) or words[j] != "pr":
            i += 1
            continue
        j += 1
        while j < len(words) and words[j] != "merge" and words[j].startswith("-"):
            j += 1
            if (
                j < len(words)
                and words[j] != "merge"
                and not words[j].startswith("-")
                and not is_operator(words[j])
            ):
                j += 1
        if j >= len(words) or words[j] != "merge":
            i += 1
            continue
        merges.append(delete_branch_flags(words[j + 1 :]))
        i = j + 1
    return merges


def merge_problems(src: str) -> list[str]:
    """What breaks assertion 7 in a ship-pr.sh source; empty when nothing does."""
    problems = []
    seen = 0
    for line in (line.strip() for line in logical_lines(src)):
        try:
            words = shell_words(line)
        except ValueError as err:
            if MERGE_HINT.search(line):
                seen += 1
                problems.append(
                    f"cannot split this line into shell words ({err}), so cannot tell "
                    f"whether its gh pr merge passes --delete-branch: {line}"
                )
            continue
        for flags in merges_in(words):
            seen += 1
            if flags:
                problems.append(
                    f"a gh pr merge passes {', '.join(flags)}: in gh 2.106.0 that "
                    "removes a linked worktree holding the head branch, gitignored "
                    "files and all. Delete the remote branch through the API and leave "
                    f"the local branch for step 8 ({MERGE_ROW}): {line}"
                )
    if not seen:
        problems.append("no gh pr merge in ship-pr.sh, so this assertion read nothing")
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
# runs it, a commented-out flag, two `git branch -d`s that are not a merge's (one
# on its own line, one after a merge's `&&`), a `-bd` cluster in which `d` is the
# value of `-b`, not `-d`, and a clean merge inside a quoted substitution; all of
# it must pass. Each rejected source puts the flag back one way gh takes it,
# beside those clean merge lines, so the "no merge at all" problem cannot be what
# catches it. The last has no merge at all.
MERGE = 'GH_PROMPT_DISABLED=1 gh pr merge "$pr" --merge >&2 || true'
MERGE_THEN_BRANCH_D = 'gh pr merge "$pr" --merge && git branch -d "$br"'
MERGE_VALUE_CLUSTER = 'gh pr merge "$pr" --merge -bd'
MERGE_IN_SUBSTITUTION = 'out="$(gh pr merge "$pr" --merge)"; git branch -d "$br"'
CLEAN_MERGES = (MERGE, MERGE_THEN_BRANCH_D, MERGE_VALUE_CLUSTER, MERGE_IN_SUBSTITUTION)
GOOD_MERGE_SH = f"""\
cmd_merge() {{
  br="$(gh pr view "$pr" --json headRefName -q .headRefName)"
  # gh pr merge "$pr" --merge --delete-branch   (a commented-out flag is not a flag)
  {MERGE}
  {MERGE_THEN_BRANCH_D}
  {MERGE_VALUE_CLUSTER}
  {MERGE_IN_SUBSTITUTION}
  gh api -X DELETE "repos/${{REPO}}/git/refs/heads/${{br}}" >/dev/null 2>&1 || true
  git branch -d "$br"
}}
"""


def without_merges(src: str) -> str:
    """`src` with every clean merge line replaced by a no-op."""
    for line in CLEAN_MERGES:
        src = src.replace(line, ":")
    return src


REJECTED_MERGE_SH = [
    (
        "the flag as it was",
        GOOD_MERGE_SH.replace(
            MERGE, 'gh pr merge "$pr" --merge --delete-branch >/dev/null 2>&1 || true'
        ),
        "passes --delete-branch:",
    ),
    (
        "the flag with a value",
        GOOD_MERGE_SH.replace(MERGE, 'gh pr merge "$pr" --merge --delete-branch=true'),
        "passes --delete-branch=true",
    ),
    (
        "the short flag",
        GOOD_MERGE_SH.replace(MERGE, 'gh pr merge "$pr" --merge -d'),
        "passes -d:",
    ),
    (
        "the short flag in a cluster",
        GOOD_MERGE_SH.replace(MERGE, 'gh pr merge "$pr" -md'),
        "passes -md",
    ),
    (
        "the flag after a prefix",
        GOOD_MERGE_SH.replace(MERGE, 'GH_TOKEN=x gh pr merge "$pr" -d --merge'),
        "passes -d:",
    ),
    (
        "the flag split across lines",
        GOOD_MERGE_SH.replace(
            MERGE, 'gh pr merge "$pr" --merge \\\n    --delete-branch'
        ),
        "passes --delete-branch:",
    ),
    (
        "a persistent flag between pr and merge, beside a clean merge",
        GOOD_MERGE_SH.replace(MERGE, MERGE + '\n  gh pr --repo "$REPO" merge "$pr" -d'),
        "passes -d:",
    ),
    (
        "a short persistent flag between pr and merge",
        GOOD_MERGE_SH.replace(MERGE, "gh pr -R owner/repo merge 5 -d"),
        "passes -d:",
    ),
    (
        "a second merge after a separator",
        GOOD_MERGE_SH.replace(
            MERGE_THEN_BRANCH_D, 'gh pr merge "$pr" --merge && gh pr merge "$pr" -d'
        ),
        "passes -d:",
    ),
    (
        "the flag touching a semicolon",
        GOOD_MERGE_SH.replace(MERGE, 'gh pr merge "$pr" -d; echo merged'),
        "passes -d:",
    ),
    (
        "the flag in a quoted substitution",
        GOOD_MERGE_SH.replace(
            MERGE, 'out="$(gh pr merge "$pr" --merge --delete-branch)"'
        ),
        "passes --delete-branch:",
    ),
    (
        "the flag in an unquoted substitution",
        GOOD_MERGE_SH.replace(MERGE, 'out=$(gh pr merge "$pr" -d)'),
        "passes -d:",
    ),
    (
        "the flag in backticks",
        GOOD_MERGE_SH.replace(MERGE, 'out=`gh pr merge "$pr" -d`'),
        "passes -d:",
    ),
    (
        "the flag in backticks inside double quotes",
        GOOD_MERGE_SH.replace(MERGE, 'out="`gh pr merge 5 -d`"'),
        "passes -d:",
    ),
    (
        "the flag touching a redirection",
        GOOD_MERGE_SH.replace(MERGE, 'gh pr merge "$pr" --merge -d>/dev/null'),
        "passes -d:",
    ),
    (
        "the flag after a redirection",
        GOOD_MERGE_SH.replace(MERGE, 'gh pr merge "$pr" --merge >/dev/null -d'),
        "passes -d:",
    ),
    (
        "the flag touching a pipe",
        GOOD_MERGE_SH.replace(MERGE, 'gh pr merge "$pr" --merge -d|tee merge.log'),
        "passes -d:",
    ),
    (
        "the flag touching an ampersand",
        GOOD_MERGE_SH.replace(MERGE, 'gh pr merge "$pr" --merge -d&'),
        "passes -d:",
    ),
    (
        "a merge line whose quotes do not close",
        GOOD_MERGE_SH.replace(MERGE, 'gh pr merge "$pr --merge'),
        "cannot split this line",
    ),
    (
        "no merge at all",
        without_merges(GOOD_MERGE_SH),
        "no gh pr merge",
    ),
]
MERGE_FIXTURES = (
    ("ship-pr.sh merge", merge_problems, GOOD_MERGE_SH, REJECTED_MERGE_SH),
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
            "  [PASS] ship-pr.sh merges without --delete-branch, in every form "
            "assertion 7 reads"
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
