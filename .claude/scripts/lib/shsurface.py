#!/usr/bin/env python3
"""shsurface - classify every byte of a bash command string as CODE or DATA.

ONE implementation, N adopters. Every Bash-parsing guard in hooks/ asks this
module the same question, so the guards cannot disagree with each other about
what the shell will actually run. Implementation drift between near-identical
copies is the most expensive recurring bug in this repo: five separate answers
to "is this heredoc body a command?", four of them wrong in at least one
direction, are what this module replaces (ClaudeDotFiles #107).

WHY IT EXISTS, BOTH DIRECTIONS
  Against real bash 3.2 and a 68-case corpus, the stripper that used to live
  inline in check-command-antipatterns.sh scored 42/68:
    * 19 cases KEPT data as if executed  -> false denials: a ticket or a
      comment that QUOTES a command as evidence trips a guard.
    * 7 cases LOST text that really executes -> guard EVASION.
      `cat <<EOF | bash`, `sudo bash <<EOF` and
      `env FOO=1 bash <<EOF` all had their bodies dropped as inert.
  Both directions are the same defect: judging shell syntax with line-oriented
  regexes. This scores 68/68.

CLASSIFICATION, one character at a time:
  'C'  code    - the shell will interpret this
  'D'  data    - a quoted span. Its TEXT may still matter to a caller (a branch
                 name, a filename), so segment views keep it; command-position
                 views blank it.
  'H'  hidden  - a comment or an inert heredoc body. Nothing here reaches the
                 shell at all, so every view drops it.

Heredoc bodies fed to a shell interpreter are classified 'C' and re-scanned,
because there the text really is executed. That includes the piped form
(`cat <<EOF | bash`) and prefixed forms (`sudo bash <<EOF`, `env X=1 bash
<<EOF`), which the old carve-out missed. An UNQUOTED heredoc body is scanned for
$(...) / `...` even when fed to cat, because command substitution inside it runs
at redirection time (verified against bash 3.2). Each such substitution is a
command of its own in the segment views, never joined to the next.

READINGS MADE TO MATCH THE SHELL (ClaudeDotFiles #393), each tested against
the argument vectors bash and zsh themselves pass:
  * A backslash-newline is removed where bash removes it: outside quotes,
    inside double quotes, in an arithmetic expansion, in a heredoc delimiter
    (unquoted or double-quoted), and from an unquoted heredoc's terminator
    line before it is matched. Single quotes, $'...', comments and a quoted
    heredoc's body keep it. A backslash that is itself escaped continues
    nothing. The scan records each one (Surface.cont). Which views join: the
    mask none; the executed surface those outside quotes; the segment and
    argument views every one. The segment view also keeps the line after a
    continuation inside double quotes as a segment of its own, as a newline
    in quoted text always was, since the quotes may not be the shell's.
  * Words split only at a space, a tab or a newline (BLANKS). shlex also split
    them at a CR, which bash keeps inside the word. Where an unquoted CR
    changes the words, the views fail closed: the argument views read the
    segment both ways, and the literal view gives it a reason (_cr_split).
  * Two substitutions on one line of an inert heredoc body are two commands
    (Surface.cuts), and the literal view gives their words a reason.
  * A token is read across a backslash-newline, as bash removes it first:
    `$\\<nl>(` is a substitution, `<\\<nl><` a heredoc, `a\\<nl>#c` one word.
    Every test of more than one character of a token reads through them
    (_spells, _past_cont, _kept_before), in the one scan; a pass that removed
    them first would need its own reading of quotes, comments and heredoc
    bodies, where bash keeps them.
  These are bash's readings. zsh, which runs the Bash tool's commands on some
  machines, reads several continued tokens otherwise (`&\\<nl>&` is no `&&`
  there, `$\\<nl>(` in double quotes no substitution); where it does, it runs
  less than bash, and the views still read bash's commands
  (ClaudeDotFiles#400).

KNOWN DIFFERENTIALS, OPEN (tracked in ClaudeDotFiles#399):
  * the & of a redirection (2>&1, >&2, &>) splits the segment and argument
    views; only the literal view keeps it in its redirection;
  * a quoted, commented or case-pattern ) ends a substitution early, inside a
    heredoc body or outside one;
  * a # after an argument is read as code, not as a comment;
  * a << inside an arithmetic command, (( )) or $[ ], opens a heredoc that is
    not there.

VIEWS
  --mask      code kept, 'D' and 'H' blanked to spaces, newlines preserved.
              Byte-for-byte the same length as the input, so a caller may take
              an offset from this view and index the ORIGINAL string with it.
              It therefore cannot hold a command string's own reading (see
              UNWRAPPING): the quoted text stays blanked here.
  --exec      --mask plus code-level backslash-newline joining, so an argument
              on a continued line sits beside its subcommand, and each command
              string handed to a shell, read as code on lines of its own after
              the segment that hands it over. Not length-preserving. This is
              the "executed surface" the corpus scores.
  --exec-remote  opt-in (RemoteSurface): --exec, with every string the nested
              view reads as code read as code, and ssh's whole command string
              as well, for a guard that judges where output lands, which for
              ssh is back here. No other view changes with it.
  --segments  one shell segment per line, split at code-level ; | & ( ) and at
              newlines. 'H' spans are dropped; 'D' spans are kept VERBATIM,
              because a caller asking "which branch does this push?" needs to
              read `main` out of `git push origin "main"`. Each command string
              handed to a shell follows the segment handing it over, as
              segments of its own.
  --argv-nested  opt-in (NestedSurface): the argument vectors, each led by the
              index of its command word, followed by those of every command
              string it hands to a shell; ssh counts as a shell, a heredoc,
              here-string or pipe fed to fish or csh is code, and a variable
              in command position may hold a shell. No other view changes
              with it.
  --argv      each segment as its dequoted words (see argv_segments), each
              followed by the vectors of the command strings it hands over.
  --unresolved  zero or more reason slugs, one per line, for the parts of this
              command that CANNOT be resolved from the string at all. Empty
              means everything the shell will run is visible in the views
              above. See unresolved() for the reasons and where the line is
              drawn. UNLIKE EVERY OTHER VIEW, this one fails to EMPTY rather
              than to its input: a classifier that is unavailable knows of no
              unresolvable construct, and echoing the command back here would
              make an opted-in guard deny everything the moment python3 went
              missing.
  --argv-literal
              the same words, each segment led by a REASON field: empty when
              the words are what bash will pass, otherwise why they may not
              be (an expansion, a substitution, quoting shlex cannot read, a
              control byte). Opt-in and additive: no other view changes. See
              argv_literal for what it reads differently and why. Each command
              string handed to a shell follows the segment handing it over, as
              segments of its own, and its text takes its word's place in the
              normalised text (ClaudeDotFiles #456).

UNWRAPPING (ClaudeDotFiles #113). The mirror of the heredoc rule: that one is
text that LOOKS like a command and is data, this is text that does not look
like a command and runs anyway.
    bash -c "<cmd>"        the string after -c is a script
    eval "<cmd>" "<more>"  eval joins its arguments with spaces, then runs them
    echo "<cmd>" | bash    a shell runs what the pipeline before it prints
    bash <<< "<cmd>"       a here-string is the stdin a shell reads
  ONE FINDER answers "which strings run as shell code" (_code_strings), and
  every view that reads them asks it: --segments, --exec, --argv,
  --argv-literal, the nested view and --exec-remote. Each string is dequoted
  and read again as a command of its own, as deep as strings nest, so
  `bash -c "bash -c \\"git clean -fd\\""` reaches git. The
  word after -c is the string whether or not it holds whitespace
  (`bash -c reboot`); where a string's words are an expansion or a brace
  expansion (`bash -c '{git,push,--force}'`), --unresolved says so. Which
  word that is depends on the options before it, and bash and zsh read an
  o or O in a cluster differently: where their readings differ, both words
  are read as strings, and --unresolved reports `ambiguous-script`
  (_c_scripts, ClaudeDotFiles #457 review). fish and csh take their -c
  string as that option's value, each by its own walk of its options, and
  the string is read with bash's rules, which --unresolved reports as
  `fish-read-as-bash` and the like (OTHER_GRAMMAR, ClaudeDotFiles #481). The
  literal view and --unresolved dequote a string in double quotes as bash
  dequotes it, a backslash removed only before $, a backtick, ", \\ or a
  newline, so `bash -c "git \\$X"` hands its inner reading `$X`, an
  expansion (ClaudeDotFiles #456 review, #457); the other views keep
  shlex's reading, which keeps that backslash. Both read the string through
  one function (_raw_segments with bash, on a Surface with notes).
  Promoting the quoted bytes in place, the first way this was built (#52), could
  not do that, and it flattened `bash -c 'op read x'` into one argument vector,
  which hid the op call from the nested view's readers.
  Every label in the unwrapping corpus was decided by running the case under
  real bash with a stub git logging its own invocations
  (scripts/test-shsurface-oracle.sh). That is how two cases the original corpus
  got wrong were found: `bash -c "cat <<EOF ... EOF"` runs no git (cat PRINTS a
  heredoc), and an alias does not expand in the non-interactive shell a hook
  sees.
  DECIDED PER VIEW, by the class attributes the finder reads (RUNNERS, FEEDS,
  VAR_RUNS), so the decision is written once:
    * ssh. The default views keep an ssh command string, and a heredoc fed to
      ssh, as data: it runs on another machine, and the guards reading those
      views protect this one (the oracle's u13 runs nothing here). The nested
      view reads both as code, because its readers judge what reaches a shell
      anywhere, or where output lands (check-secret-leak.sh relies on it). So
      does a heredoc, here-string or pipe fed to fish or csh; their -c strings
      run here, so every view reads those (ClaudeDotFiles #481).
      --exec-remote reads them as the nested view does, and
      ssh's string whole, its words joined as ssh joins them, for a guard that
      judges what prints back (ClaudeDotFiles #456).
    * A variable in command position. Undecidable from the string:
      `X=bash; $X -c "..."` runs the string, `X=git; $X commit -m "..."` does
      not. The default views report it (--unresolved: expansion) and read
      nothing into it, so a commit message cannot become a denial. The nested
      view reads its strings as code, failing closed for its readers.
  THE THREE UNDECIDABLE CASES, decided (each asserted in test-shsurface.sh and
  the oracle):
    * u24 `bash -c "$(cat ./whatever)"`: the script is a file's contents at run
      time. Reported unresolvable (expansion), never guessed.
    * u25 `bash <(echo '...')`: process substitution feeding a shell. Reported
      unresolvable (process-substitution).
    * u26 `python3 deploy.py`: a program that shells out. Not reported. The
      line is drawn at the shell grammar: a script file, a make target, a git
      alias and a program are ordinary commands, and a signal that fires on all
      of them carries no information. Whether an on-disk executable is
      trustworthy is a question about the machine, not the string.
  A VERB INSIDE A SCRIPT FILE RUN BY PATH IS OUT OF REACH
  (ClaudeDotFiles #456). The guards judge a command's text, and a script's
  verbs are not in it. Reading the file would not close the gap: it can
  change between the hook reading it and bash running it, and reading every
  script a command names would add a file read to every guard on every call.
  The cases on record: a wrap-up script such as `ship-pr.sh` whose `gh pr
  create` the publish guard never sees, and nine `acli jira workitem create`
  calls batched into one script and run by its path, none of them seen by
  the duplicate guard (ClaudeDotFiles #113). A guard that must hold there
  needs the verb in the call itself.
  So is text a filter or a script file produces before a shell runs it
  (ClaudeDotFiles #456 review): `echo '...' | sed ... | bash` runs what sed
  made of the text. The default views read the text as written, erring toward
  seeing, and --unresolved reports it (shell-fed-non-literal). The literal
  view reads a pipe into a shell only on an allow-list (_feed_read): the
  source is echo by that name with no option but -n, or printf by that name
  given only a format holding no %, its words holding no backslash, < or >,
  or a cat whose only redirection is one heredoc, its delimiter quoted or its
  body free of $, backticks and backslashes; only bare cats stand between it
  and the shell; no command of the pipeline has an expansion, a NAME=value
  prefix or a command or builtin prefix, and the shell reads its stdin as
  its script, with no option that reads a file first; and every other
  command in the call is a literal cd or a git command. It then reads the
  whole of what the source prints, as the shell reads it: echo's words as
  one line, never one of them alone. A heredoc body a shell runs, fed to it
  directly or by such a cat, is read by one rule: its delimiter quoted or its
  body free of $, backticks and backslashes, the shell reading it as its
  script, and every other command in the call a literal cd or a git command
  (_unread_bodies). In an unquoted body the outer shell expands $(...) and
  backticks, inside quotes too, so such a body is left unread rather than
  modelled; the segment, argument and executed views read heredoc bodies
  and escapes as they always did, and --unresolved reports every $ and
  backtick in such a body, quoted or escaped (ClaudeDotFiles #457).
  Anything else it leaves unread: no command of it is a segment, and the
  text before the filter is never presented as what ran.
  --unresolved judges a pipe into a shell by the same allow-list
  (_feed_unread, ClaudeDotFiles #457), with a cat whose only other word is
  one here-string as a source too, and the body rule left to its $ and
  backtick test: the feed counts as read only where the whole of what the
  source prints is text the views hold, a heredoc body or a string the
  finder hands that shell. Everything else is shell-fed-non-literal:
  `printf reboot | bash` (printf's word, holding no whitespace, is handed to
  no shell), `echo git push --force | cat | bash`, `./echo | bash`, and an
  echo beside a function named echo.

Stdlib only, and it must stay that way: these run inside PreToolUse hooks on
every Bash call, so a pip dependency would be a machine-wide outage waiting for
the first broken venv. `shfmt` was evaluated and rejected for the same reason -
a guard that needs a binary installed is a guard that is absent by default.
"""

SHELLS = {"bash", "sh", "zsh", "ksh", "dash", "ash", "eval", "source", "."}
PREFIXES = {"sudo", "command", "env", "nohup", "exec", "time", "builtin", "nice"}
META = set(" \t\n|&;<>()")

# The shells whose command string every view reads, with bash's rules, though
# another grammar runs it (ClaudeDotFiles #481): fish, and csh with tcsh, its
# successor (on macOS both names run tcsh). Each reads its own options, so each
# has its own walk (C_WALKS), and --unresolved says the string was read as
# bash: `fish-read-as-bash`, `csh-read-as-bash`, `tcsh-read-as-bash`. fish
# reads `(cmd)` as a command substitution, has no `$(...)` before 3.4, and
# lets `\'` escape a quote inside single quotes; csh has backticks and no
# `$(...)`. So the bash reading finds the commands of an ordinary string, and
# a string written for the difference can still hide one from it.
OTHER_GRAMMAR = {"fish", "csh", "tcsh"}

# Commands that run their stdin as shell code that the default views do not
# count: ssh on the remote host, fish in its own language. Only the opt-in
# nested view (NestedSurface) counts them, so the guards that read the other
# views keep their verdicts. ssh's command string is the nested view's alone
# too; fish's -c string is every view's (OTHER_GRAMMAR).
REMOTE_SHELLS = {"ssh", "fish"}

# The shells that run a word as code only after -c. Without it they read the
# word as the name of a script FILE: `bash "notes on git push --force"` runs
# nothing, bash-verified (the oracle's u29). eval needs no -c, and ssh runs its
# words on the remote host.
C_SHELLS = (SHELLS - {"eval", "source", "."}) | OTHER_GRAMMAR

CODE = "C"
DATA = "D"
HIDDEN = "H"

# What follows a `$` when bash expands it: a name, a positional, a special
# parameter, or `{`. Written out because the stdlib-only rule below admits no
# import beyond sys and shlex.
NAME_CHARS = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_")
PARAM_START = NAME_CHARS | set("@*#?$!-{")

# The only characters that end a word for bash: a space, a tab, a newline.
# shlex adds a CR, and str.split() and str.strip() every Unicode space, so a
# CR inside one bash word made two (ClaudeDotFiles #393).
BLANKS = " \t\n"


class Surface:
    # The commands that run their stdin as shell code: a heredoc's body, a
    # here-string, or what a pipeline prints, fed or piped to them.
    # NestedSurface widens it; every view here reads it as SHELLS.
    FEEDS = SHELLS
    # The commands whose own arguments may be a command string (_handed):
    # the shells after -c, those of another grammar included, and eval. `.`
    # and `source` take a file.
    RUNNERS = (SHELLS - {".", "source"}) | OTHER_GRAMMAR
    # Whether a variable in command position counts as a runner, since it may
    # hold one. See UNWRAPPING above for why the default views say no.
    VAR_RUNS = False

    def __init__(self, src, notes=False, depth=32):
        self.src = src
        self.n = len(src)
        self.cls = [CODE] * self.n
        # How many more levels of command strings to read (_children). Each
        # string is shorter than the command holding it, so the input's length
        # bounds the nesting; this only keeps a pathological input inside
        # python's recursion limit.
        self.depth = depth
        self._vecs = None  # _vectors(), computed once
        self._kids = None  # _children(), computed once
        self._frm = None  # _frame(), computed once, with notes
        # NOTES, for argv_literal and normalized_text only, and recorded only
        # when asked: every other view, on every Bash call for every guard,
        # pays nothing for them (ClaudeDotFiles #380 review). Those two build a noted Surface
        # of their own when called on one without.
        #   why:  position -> the reason bash may not pass the words there
        #   esc:  positions of characters a code-level backslash escapes
        #   drop: positions bash removes from the text (quote delimiters,
        #         quoting backslashes, backslash-newlines)
        self.notes = notes
        self.why = {}
        self.esc = set()
        self.drop = set()
        # CONTINUATIONS, for every view and always recorded: the position of
        # each backslash whose backslash-newline bash removes, outside quotes
        # or inside double quotes. Only the scan knows whether a backslash is
        # itself escaped, so the views read this set and never match a
        # backslash beside a newline themselves: `a\\` at the end of a line
        # continues nothing (ClaudeDotFiles #393).
        self.cont = set()
        # CUTS, for the segment views: the opening and closing delimiters of
        # each substitution in an inert heredoc body (_subst_only). Those
        # delimiters are hidden, as the body around them is, so without a cut
        # the command inside one ran on into the next (ClaudeDotFiles #393).
        self.cuts = set()
        # DOUBLE-QUOTED ESCAPES, always recorded: the position of each
        # backslash inside double quotes before a $ or a backtick. bash removes
        # it and shlex keeps it, so the literal view reads a string handed to
        # a shell without them (_vectors, with notes), or `bash -c "x \$Y"`
        # would hand its inner reading escaped text where the inner shell gets
        # an expansion (ClaudeDotFiles #456 review). Every other view reads
        # handed strings as shlex dequotes them, as it did before, except
        # --unresolved, which reads them through a Surface with notes too
        # (ClaudeDotFiles #457).
        self.dq_esc = set()
        # UNQUOTED FED BODIES, always recorded: (start, end) of each unquoted
        # heredoc body a shell reads. The OUTER shell rewrites such a body
        # before the inner one reads it: it expands $ and backticks, inside
        # the body's quotes too, and drops the backslash of \$ and \`. So in
        # unresolved() no quoting and no backslash there makes a $ or a
        # backtick text (ClaudeDotFiles #457).
        self.hot = []
        # FED BODIES, for the literal view and recorded only with notes: each
        # heredoc body a shell reads, as (operator position, start, end,
        # quoted), so _literal can tell one printed by a bare cat from one a
        # filter rewrites first.
        self.fed = []
        # TERMINATORS, with notes: where each heredoc's terminator line starts.
        # Its line is a segment of the literal view, though it runs nothing,
        # so the feed's allow-list (_feed_read) passes over it.
        self.term_at = set()
        self._hvecs = None  # _vectors(): the readings the finder hands on
        self._fed_only = {}  # _code_strings(): end -> strings only a pipe gave
        self._scan(0, self.n)
        if notes:
            self._mark_braces()

    def _note(self, pos, reason):
        if self.notes:
            self.why.setdefault(pos, reason)

    def _drop(self, *positions):
        if self.notes:
            self.drop.update(p for p in positions if 0 <= p < self.n)

    # ---------------------------------------------------------------- helpers
    def _mark(self, a, b, k):
        for i in range(a, min(b, self.n)):
            self.cls[i] = k

    def _at_word_start(self, i):
        """True if position i can begin a word (so '#' there starts a comment).
        A continuation glues the # to the word before it: `a\\<nl>#c` is the
        word a#c, because bash removes the continuation first."""
        j = self._kept_before(i)
        if j < i - 1 and j >= 0 and self.src[j] not in " \t\n;|&()":
            return False
        j = i - 1
        while j >= 0 and self.src[j] in " \t":
            j -= 1
        return j < 0 or self.src[j] in "\n;|&()"

    # ---------------------------------------------------------- continuations
    # bash removes a backslash-newline before it reads a token, outside quotes
    # and inside double quotes, so a token may be spelled across one: `$\<nl>(`
    # is $(, `<\<nl><` is <<, `2>\<nl>&1` is 2>&1. Every test in the scan that
    # reads more than one character of a token reads through them with these
    # (ClaudeDotFiles #393).
    def _past_cont(self, i, end):
        """i, or the position after the backslash-newlines that start there."""
        s = self.src
        while i + 1 < end and s[i] == "\\" and s[i + 1] == "\n":
            i += 2
        return i

    def _kept_before(self, i):
        """The position before i that bash keeps, past any recorded
        continuation that ends there, or -1 at the start."""
        j = i - 1
        while j >= 1 and self.src[j] == "\n" and j - 1 in self.cont:
            j -= 2
        return j

    def _spells(self, i, token, end):
        """Does the text bash reads at i spell `token`, across any
        backslash-newlines between its characters? -> the position after the
        token, or -1. On a match those continuations are recorded, since the
        scan jumps past the token and never reaches them."""
        s, at, skipped = self.src, i, []
        for k, ch in enumerate(token):
            if k:
                nxt = self._past_cont(at, end)
                skipped.extend(range(at, nxt, 2))
                at = nxt
            if at >= end or s[at] != ch:
                return -1
            at += 1
        for p in skipped:
            self.cont.add(p)
            self._drop(p, p + 1)
        return at

    # ------------------------------------------------------------- delimiters
    def _read_delim(self, i):
        """Parse a heredoc delimiter starting at i. -> (delim, quoted, end)."""
        n, s = self.n, self.src
        while i < n and (
            s[i] in " \t" or (s[i] == "\\" and i + 1 < n and s[i + 1] == "\n")
        ):
            if s[i] == "\\":  # `<<\<nl>EOF` and `<< \<nl>EOF` are <<EOF
                self.cont.add(i)
                self._drop(i, i + 1)
                i += 2
                continue
            i += 1
        out, quoted = [], False
        while i < n:
            c = s[i]
            if c == "\\":
                # backslash-NEWLINE is a line continuation: the lexer removes it
                # before the delimiter is read, so `<<EO\<nl>F` means EOF and
                # stays UNQUOTED. Any other backslash quotes the next character
                # (`<<\EOF`), which makes the heredoc a no-expansion one.
                if i + 1 < n and s[i + 1] == "\n":
                    self._drop(i, i + 1)
                    self.cont.add(i)
                    i += 2
                    continue
                self._drop(i)
                quoted = True
                if i + 1 < n:
                    out.append(s[i + 1])
                    i += 2
                else:
                    i += 1
                continue
            if c in "'\"":
                quoted = True
                self._drop(i)
                q, i = c, i + 1
                while i < n and s[i] != q:
                    # In double quotes, as in any double-quoted word, a
                    # backslash quotes $ ` " \ and drops a newline with
                    # itself: `<<"E\<nl>OF"` is EOF and `<<"E\"OF"` is E"OF.
                    # Single quotes keep every character (ClaudeDotFiles #393,
                    # #398).
                    if (
                        q == '"'
                        and s[i] == "\\"
                        and i + 1 < n
                        and s[i + 1] in '$`"\\\n'
                    ):
                        if s[i + 1] == "\n":
                            self.cont.add(i)
                            self._drop(i, i + 1)
                        else:
                            self._drop(i)
                            out.append(s[i + 1])
                        i += 2
                        continue
                    out.append(s[i])
                    i += 1
                self._drop(i)
                i += 1
                continue
            if c in META:
                break
            out.append(c)
            i += 1
        return "".join(out), quoted, i

    # ------------------------------------------------------------ line helper
    def _code_of_line(self, a, b):
        """The line's code as bash reads it, its continuations removed:
        `cat <<EOF | ba\\<nl>sh` feeds bash."""
        return "".join(
            self.src[i]
            for i in range(a, min(b, self.n))
            if self.cls[i] == CODE and i not in self.cont and i - 1 not in self.cont
        )

    def _line_feeds_shell(self, line):
        """Does any command in this logical line hand the heredoc to a shell?

        THE EVASION THIS CLOSES. The old carve-out matched only a bare
        `bash <<EOF`, judged by the first word of the line. So `cat <<EOF | bash`
        (the shell is after the pipe), `sudo bash <<EOF` and `env FOO=1 bash
        <<EOF` (the shell is after a prefix) all had their bodies dropped as
        inert text - a body that really runs, waved through by the guard.
        Judged by _feeds, the same test the finder applies to a pipe.
        """
        return any(self._feeds(part.split()) for part in _split_top(line))

    # -------------------------------------------------------------- main scan
    def _scan(self, start, end):
        s, i = self.src, start
        pending = []  # heredocs opened on the current line
        line_start = start
        while i < end:
            c = s[i]

            # --- backslash escape (outside quotes) ---
            if c == "\\":
                if i + 1 < end and s[i + 1] == "\n":
                    self.cont.add(i)
                if self.notes and i + 1 < end:
                    self.esc.add(i + 1)
                    self._drop(i, i + 1 if s[i + 1] == "\n" else -1)
                i += 2
                continue

            # --- comment ---
            if c == "#" and self._at_word_start(i):
                j = s.find("\n", i)
                j = end if j == -1 or j > end else j
                self._mark(i, j, HIDDEN)
                i = j
                continue

            # --- single quotes: fully literal ---
            if c == "'":
                # CLAMPED TO `end`, not just to "not found". _scan runs on
                # sub-ranges (an executed heredoc's body, a substitution), and a
                # closing quote past the end of this range belongs to the
                # enclosing one. Marking through it let a body's unclosed quote
                # blank the commands after the heredoc: in
                # `bash <<EOF\necho '\nEOF\ngit push --force\necho '` bash runs
                # the push, and the executed surface lost it (#113).
                j = s.find("'", i + 1)
                j = end if j == -1 or j > end else j
                self._drop(i, j)
                self._mark(i, j + 1, DATA)
                i = j + 1
                continue

            # --- ANSI-C quoting $'...' : literal, backslash escapes apply ---
            a = self._spells(i, "$'", end) if c == "$" else -1
            if a > 0:
                self._note(i, "ANSI-C quoting $'...'")
                j = a
                while j < end:
                    if s[j] == "\\":
                        j += 2
                        continue
                    if s[j] == "'":
                        break
                    j += 1
                self._drop(i, a - 1, j)
                # The quote onward is data; a continuation between $ and '
                # stays code, as one outside quotes is.
                self.cls[i] = DATA
                self._mark(a - 1, min(j + 1, end), DATA)
                i = j + 1
                continue

            # --- double quotes: data, EXCEPT $(...) and `...` which run ---
            if c == '"':
                j = i + 1
                self.cls[i] = DATA
                self._drop(i)
                while j < end and s[j] != '"':
                    if s[j] == "\\":
                        # Inside double quotes bash drops the backslash only
                        # before $ ` " \ and a newline (and that newline too).
                        if j + 1 < end and s[j + 1] in '$`"\\\n':
                            self._drop(j, j + 1 if s[j + 1] == "\n" else -1)
                        if j + 1 < end and s[j + 1] in "$`":
                            self.dq_esc.add(j)
                        if j + 1 < end and s[j + 1] == "\n":
                            self.cont.add(j)
                        self._mark(j, j + 2, DATA)
                        j += 2
                        continue
                    a = self._spells(j, "$(", end) if s[j] == "$" else -1
                    if a > 0:
                        self._note(j, "command substitution")
                        k = _match_paren(s, a - 1, end)
                        self._scan(a, k)  # substitution really runs
                        j = k + 1
                        continue
                    if s[j] == "`":
                        self._note(j, "command substitution")
                        k = s.find("`", j + 1)
                        k = end if k == -1 or k > end else k  # clamped, as above
                        self._scan(j + 1, k)
                        j = k + 1
                        continue
                    # "$X" is one word of unknown text and "${A[@]}" is any
                    # number of words: either can be the flag a reader needs.
                    p = self._past_cont(j + 1, end) if s[j] == "$" else end
                    if p < end and s[p] in PARAM_START:
                        self._note(j, "parameter expansion")
                    self.cls[j] = DATA
                    j += 1
                if j < end:
                    self.cls[j] = DATA
                    self._drop(j)
                i = j + 1
                continue

            # --- arithmetic $(( )) : no heredocs inside, '<<' is a shift ---
            if c == "$" and self._spells(i, "$((", end) > 0:
                self._note(i, "arithmetic expansion")
                k = _match_paren(s, self._past_cont(i + 1, end), end)
                k = (
                    _match_paren(s, k + 1, end)
                    if k + 1 < end and s[k + 1] == ")"
                    else k
                )
                # Not scanned, but bash still removes a backslash-newline
                # here: `$((1 +\<nl>2))` is 3.
                p = i
                while p < k:
                    if s[p] == "\\":
                        if p + 1 < end and s[p + 1] == "\n":
                            self.cont.add(p)
                            self._drop(p, p + 1)
                        p += 2
                        continue
                    p += 1
                i = k + 1
                continue

            # --- herestring <<< is NOT a heredoc ---
            a = self._spells(i, "<<<", end) if c == "<" else -1
            if a > 0:
                i = a
                continue

            # --- heredoc opener ---
            a = self._spells(i, "<<", end) if c == "<" else -1
            if a > 0:
                p = self._past_cont(a, end)
                dash = p < end and s[p] == "-"
                if dash:  # `<<\<nl>-EOF` is <<-EOF
                    for q in range(a, p, 2):
                        self.cont.add(q)
                        self._drop(q, q + 1)
                delim, quoted, j = self._read_delim(p + 1 if dash else a)
                if delim:
                    pending.append((delim, quoted, dash, i))
                i = j
                continue

            if self.notes:
                self._note_expansion(i, start, end)

            # --- newline: settle any heredocs opened on this line ---
            if c == "\n":
                i += 1
                if pending:
                    line = self._code_of_line(line_start, i)
                    executed = self._line_feeds_shell(line)
                    for delim, quoted, dash, op in pending:
                        i = self._consume_body(
                            i, end, delim, quoted, dash, executed, op
                        )
                    pending = []
                line_start = i
                continue

            i += 1

        # unterminated heredoc: body runs to the end of input
        if pending:
            line = self._code_of_line(line_start, end)
            executed = self._line_feeds_shell(line)
            for delim, quoted, dash, op in pending:
                self._consume_body(end, end, delim, quoted, dash, executed, op)

    # ------------------------------------------------------ expansion notes
    def _note_expansion(self, i, start, end):
        """At an unquoted position of the scan, record where bash will expand,
        for argv_literal. Classifies nothing and moves nothing."""
        s, c = self.src, self.src[i]
        # What follows, as bash reads it: past any continuation.
        p = self._past_cont(i + 1, end)
        nxt = s[p] if p < end else ""
        if c == "$" and nxt:
            if nxt == "(":
                self.why.setdefault(i, "command substitution")
            elif nxt == '"':
                self.why.setdefault(i, 'locale quoting $"..."')
                self._drop(i)
            elif nxt in PARAM_START:
                self.why.setdefault(i, "parameter expansion")
        elif c == "`":
            self.why.setdefault(i, "command substitution")
        elif c in "<>" and nxt == "(":
            self.why.setdefault(i, "process substitution")
        elif c in "*?[":
            self.why.setdefault(i, "pathname expansion")
        elif c == "(":
            b = self._kept_before(i)
            if b >= start and s[b] not in " \t\n;|&()":
                # glued to a word: $( <( @( and the like, never a subshell
                self.why.setdefault(b, "parenthesised expansion")

    def _bare(self, j):
        """Is position j unquoted, unescaped code? For argv_literal."""
        return 0 <= j < self.n and self.cls[j] == CODE and j not in self.esc

    def _note_heredoc(self, a, b, quoted, executed):
        """An UNQUOTED heredoc fed to a shell is rewritten by the OUTER shell
        before the inner one reads it, single quotes in the body included: it
        expands `$` and backticks, and drops the backslash of \\\\, \\$, \\`
        and a backslash-newline. So any `$`, backtick or backslash in it makes
        its commands not literal. For argv_literal; classifies nothing."""
        body = self.src[a:b]
        if (
            self.notes
            and executed
            and not quoted
            and ("$" in body or "`" in body or "\\" in body)
        ):
            for p in range(a, b):
                self.why.setdefault(
                    p,
                    "an unquoted heredoc fed to a shell, holding $, a backtick or a backslash",
                )

    # ---------------------------------------------------------- brace expansion
    def _mark_braces(self):
        """Record each unquoted `{...}` that bash brace-expands, for argv_literal.

        Run after the scan, because a quote later in the same word decides
        what is code: `{"a b",x}` expands, `"{a,b}"` does not. A brace counts
        when an unquoted `,` or `..` sits at its own depth before its unquoted
        `}`, all within one word. One walk with a stack per word, so its cost
        is linear in the command, not quadratic (ClaudeDotFiles #380 review).
        `${` is a parameter expansion, recorded by the scan; its
        braces are tracked so they close in the right place.
        """
        s, cls = self.src, self.cls
        stack = []  # [position or None, separator seen]
        for j in range(self.n):
            if j in self.cont or j - 1 in self.cont:
                continue  # removed before bash reads the word
            if cls[j] == HIDDEN:
                stack = []
                continue
            ch = s[j]
            code = cls[j] == CODE and j not in self.esc
            if not code:
                continue
            if ch in " \t\n;|&()<>":
                stack = []
            elif ch == "{":
                b = self._kept_before(j)
                param = b >= 0 and s[b] == "$" and cls[b] == CODE
                stack.append([None if param else j, False])
            elif ch == "}" and stack:
                pos, sep = stack.pop()
                if pos is not None and sep:
                    self.why.setdefault(pos, "brace expansion")
            elif stack and (
                ch == ","
                or (ch == "." and s.startswith(".", self._past_cont(j + 1, self.n)))
            ):
                stack[-1][1] = True

    # ------------------------------------------------------------ heredoc body
    def _consume_body(self, i, end, delim, quoted, dash, executed, op):
        s = self.src
        body_start = i
        while i < end:
            nl = s.find("\n", i)
            stop = end if nl == -1 or nl > end else nl
            line = s[i:stop]
            # UNQUOTED heredocs honour backslash-newline continuation, so a
            # terminator on a continued line does NOT terminate (bash-verified).
            if not quoted:
                while (
                    line.endswith("\\")
                    and (len(line) - len(line.rstrip("\\"))) % 2 == 1
                    and stop < end
                ):
                    nl2 = s.find("\n", stop + 1)
                    stop = end if nl2 == -1 or nl2 > end else nl2
                    line = s[i:stop]
                # And the line is matched with its continuations removed, as
                # bash and zsh match it: a body line `EO\<nl>F` is EOF and ends
                # the body (ClaudeDotFiles #393, #398).
                line = _without_cont(line)
            probe = line.lstrip("\t") if dash else line
            if probe == delim:
                if self.notes:
                    self.term_at.add(i)
                self._finish_body(body_start, i, quoted, executed, op)
                return stop + 1 if stop < end else end
            i = stop + 1 if stop < end else end
        # unterminated
        self._finish_body(body_start, end, quoted, executed, op)
        return end

    def _finish_body(self, a, b, quoted, executed, op):
        self._note_heredoc(a, b, quoted, executed)  # for argv_literal only
        if executed and self.notes:
            self.fed.append((op, a, b, quoted))
        if executed and not quoted:
            self.hot.append((a, b))
        self._mark(a, b, CODE if executed else HIDDEN)
        if executed:
            self._scan(a, b)
        elif not quoted:
            self._subst_only(a, b)

    def _subst_only(self, a, b):
        """In an inert but UNQUOTED heredoc body, $(...) and `...` still run.

        Verified against bash 3.2: `cat > f <<EOF` with `$(git clean -fd)` in the
        body runs git at redirection time. Dropping the whole body hides a real
        execution, which is why this is not simply skipped.
        """
        s, i = self.src, a
        while i < b:
            if s[i] == "\\":
                i += 2
                continue
            # bash reads the body's continuations out first: `$\<nl>(` runs.
            a2 = self._spells(i, "$(", b) if s[i] == "$" else -1
            if a2 > 0 and self._spells(i, "$((", b) < 0:
                k = _match_paren(s, a2 - 1, b)
                self._run_in_body(i, a2, k)
                i = k + 1
                continue
            if s[i] == "`":
                k = s.find("`", i + 1)
                k = b if k == -1 or k > b else k  # clamped to the body
                self._run_in_body(i, i + 1, k)
                i = k + 1
                continue
            i += 1

    def _run_in_body(self, opener, a, k):
        """The command [a, k) of a substitution in an inert heredoc body, its
        delimiters at `opener` and `k`. It runs, so it is code. It is also a
        command of its own, so both delimiters cut the segment views: two on
        one line, `$(gh issue create )$( --repo o/r)`, were read as one forged
        command, and bash runs them as two (ClaudeDotFiles #393). And this
        scan finds a body's substitutions more simply than bash's parser does,
        so the literal view gives each of their words a reason, as it gives
        one to any command an executed heredoc's expansion may rewrite."""
        self._mark(a, k, CODE)
        self._scan(a, k)
        self.cuts.update((opener, k))
        if self.notes:
            for p in range(a, k):
                self.why.setdefault(
                    p, "command substitution in an unquoted heredoc body"
                )

    # ------------------------------------------------- strings run as shell code
    #
    # THE ONE FINDER (ClaudeDotFiles #113, #376, #52). Every view that reads a
    # handed string asks _code_strings, and differs only in the class
    # attributes above. Its hard cases are settled by the bash oracle
    # (scripts/oracle/corpus_unwrap.py, u27 onward).
    def _raw_segments(self, bash=False):
        """The segments argv_segments cuts, before it drops the empty ones:
        (text, end, sep), `end` the position of the character that ended the
        segment (n at the end of the input) and `sep` that character, or "\\n"
        for a hidden newline or a cut, "" at the end. With `bash`, without the
        backslashes bash removes inside double quotes before $ and a backtick
        (self.dq_esc), which shlex would keep."""
        out, cur, i = [], [], 0
        s = self.src
        while i < self.n:
            if i in self.cont:
                i += 2
                continue
            k = self.cls[i]
            if k == HIDDEN:
                if s[i] == "\n" or i in self.cuts:
                    out.append(("".join(cur), i, "\n"))
                    cur = []
                i += 1
                continue
            if k == DATA:
                if not (bash and i in self.dq_esc):
                    cur.append(s[i])
                i += 1
                continue
            c = s[i]
            if c in ";|&()\n":
                out.append(("".join(cur), i, c))
                cur = []
                i += 1
                continue
            cur.append(c)
            i += 1
        out.append(("".join(cur), self.n, ""))
        return out

    def _vectors(self):
        """Each segment's words: (end, readings, piped). `readings` holds the
        words bash reads, then the CR-split ones when they differ (_cr_split);
        `piped` is True when a | sends the segment's output to the next one.

        Beside them, self._hvecs holds the readings the finder hands on. For
        the literal view and --unresolved (each on a Surface with notes) a
        backslash bash removes inside double quotes before $ or a backtick
        is gone from them (self.dq_esc): a string handed to a shell is what
        bash passes, so `bash -c "x \\$Y"` hands on `x $Y`, whose $Y the
        inner shell expands (ClaudeDotFiles #456 review, #457). For every
        other view they are the readings themselves, shlex's, as before."""
        if self._vecs is None:
            raw = self._raw_segments()
            hraw = self._raw_segments(bash=True) if self.notes and self.dq_esc else raw
            self._vecs, self._hvecs = [], []
            for j, (text, end, _sep) in enumerate(raw):
                seg = text.strip(BLANKS)
                if not seg:
                    continue
                readings = _readings(seg)
                if readings:
                    self._vecs.append((end, readings, _piped(raw, j)))
                    hseg = hraw[j][0].strip(BLANKS)
                    self._hvecs.append(
                        readings if hraw is raw else (_readings(hseg) or readings)
                    )
        return self._vecs

    def _code_strings(self, vectors):
        """For each vector, the command strings it hands to a shell: from its
        own words (_handed), and, when it is a shell reading a pipe, what the
        commands before it in the pipeline may print (_printed)."""
        # The words the finder reads: for the literal view bash's, double-
        # quoted escapes removed (see _vectors); `vectors` is always
        # self._vectors().
        hand = self._hvecs if vectors is self._vecs else [r for _e, r, _p in vectors]
        own = [[w for t in readings for w in self._handed(t)] for readings in hand]
        fed = [[] for _ in vectors]
        for v, upstream in self._pipe_fed(vectors):
            for u in upstream:
                for toks in hand[u]:
                    fed[v].extend(_printed(toks, u == v - 1))
        # What only a pipe gave, by the end of the segment reading it: the
        # literal view reads those only from a pipeline it read (_pipe_read).
        self._fed_only = {
            vectors[v][0]: set(fed[v]) - set(own[v]) for v in range(len(vectors))
        }
        return [_unique(own[v] + fed[v]) for v in range(len(vectors))]

    def _pipe_fed(self, vectors):
        """(v, upstream) for each vector v that is a shell reading the output
        of the pipeline before it, `upstream` that pipeline's indices."""
        out, start = [], 0
        for v, (_e, readings, piped) in enumerate(vectors):
            if v > start and any(self._feeds(t) for t in readings):
                out.append((v, range(start, v)))
            if not piped:
                start = v + 1
        return out

    def _handed(self, toks):
        """The command strings one argument vector hands to a shell from its
        own words, dequoted: the word a shell runs after its -c (_c_reading),
        whitespace or not, so `bash -c reboot` and `bash -c '{git,push}'` are
        read, and both bash's word and zsh's where their readings of the
        options differ, or the words fish or csh take as their own -c values
        (C_WALKS); eval's arguments joined with spaces as eval joins them; a
        here-string fed to a command that runs its stdin; and, after any
        runner (a shell after -c, or ssh or a variable where those count),
        each later word holding whitespace. That last reading errs toward
        seeing: it also reads a positional after the -c string, and a string
        after a shell that is only named (the oracle's OVERREAD cases).

        EVERY RUNNER in the vector is read, not the first alone, and the
        strings are joined (ClaudeDotFiles #481 review): a runner's name
        among another command's arguments, a container or a user named bash
        or fish, must not hide the shell after it, in either order."""
        if self.depth <= 0:
            return []
        out = []
        if self._feeds(toks):
            for i, w in enumerate(toks):
                if w == "<<<" and i + 1 < len(toks):
                    out.append(toks[i + 1])
                elif w.startswith("<<<") and len(w) > 3:
                    out.append(w[3:])
        for r in self._runner_indices(toks, _command_index(toks)):
            out.extend(self._handed_at(toks, r))
        return out

    def _handed_at(self, toks, r):
        """The command strings the runner at toks[r] runs from the words
        after it (see _handed)."""
        out = []
        name, rest = toks[r].rsplit("/", 1)[-1], toks[r + 1 :]
        if name == "eval":
            if rest:
                out.append(" ".join(rest))
        elif name not in C_SHELLS or _c_follows(toks, r):
            # ssh's -c names a cipher, so only a shell or a variable that may
            # hold one runs the word after it. Where fish's or csh's walk is
            # sure, it knows the string an option holds (`fish '-cgit push'`
            # hands on `git push`), so an option word is not read again
            # whole; where it is unsure, every option word is read too.
            scripts, unsettled = _c_reading(toks, r)
            out.extend(scripts)
            settled = name in C_WALKS and not unsettled
            out.extend(
                w
                for w in rest
                if any(ch.isspace() for ch in w)
                and not w.startswith("<<<")
                and not (settled and w.startswith("-"))
            )
        return out

    def _feeds(self, toks):
        """Does this command run its stdin as shell code? Its command word, by
        the last part of its path, is one of FEEDS."""
        k = _command_index(toks)
        return k < len(toks) and toks[k].rsplit("/", 1)[-1] in self.FEEDS

    def _runner_index(self, toks, k, string=True):
        """The index of the first word that may run a later word as a
        command string (_runner_indices), or -1."""
        found = self._runner_indices(toks, k, string)
        return found[0] if found else -1

    def _runner_indices(self, toks, k, string=True):
        """The indices of the words that may run a later word as a command
        string, in order. The command word counts when it is a runner by the
        last part of its path, or a bare variable where VAR_RUNS; a later word
        when it is a runner by its bare name (`docker exec c sh -c`), or by
        its path after a prefix (`sudo -u root /bin/bash`), or before the
        option that hands it a string (`xargs /bin/sh -e -c`, see
        _c_follows).

        A later word named fish, csh or tcsh counts only where its own walk
        sees it take a string, when `string` asks who runs one (ClaudeDotFiles
        #481 review): in `docker exec fish sh -c '...'` and `sudo -u fish bash
        -c '...'` it names a container or a user, and the shell after it
        runs. Without `string` (NestedSurface._feeds asks who reads a stdin)
        it counts where it is one of FEEDS, as `timeout 60 fish <<EOF` feeds
        fish and `sudo -u root tcsh <<EOF` feeds tcsh."""
        out, prefixed = [], False
        for i, w in enumerate(toks):
            name = w.rsplit("/", 1)[-1]
            if i == k:
                runs = name in self.RUNNERS or (self.VAR_RUNS and _is_var(w))
            elif name in C_WALKS:
                runs = name in self.RUNNERS and (
                    _c_follows(toks, i)
                    if string
                    else name in self.FEEDS
                    and (w == name or prefixed or _c_follows(toks, i))
                )
            else:
                runs = name in self.RUNNERS and (
                    w == name or prefixed or _c_follows(toks, i)
                )
            if runs:
                out.append(i)
            prefixed = prefixed or name in PREFIXES
        return out

    def _escaped(self, i):
        """Is the character at i escaped by a code-level backslash? An odd
        run of backslashes before it says so: `\\$HOME` is text. Not asked in
        an unquoted heredoc body a shell reads (self.hot), where the outer
        shell removes that backslash before the inner one reads the body."""
        j = i - 1
        while j >= 0 and self.src[j] == "\\" and self.cls[j] == CODE:
            j -= 1
        return (i - 1 - j) % 2 == 1

    def _may_hand(self):
        """A cheap test that is true whenever _code_strings could find a
        string, so a command that cannot hand one over pays for no tokenising:
        `bash scripts/x.sh > out 2>&1` is the common case. It reads the words
        with quotes and backslashes removed and split at every blank and
        operator, which only ever splits a word bash keeps whole, so the last
        part of a runner's path survives it. A string comes from a pipe or a
        here-string into a shell, from eval, from the word after a shell's -c,
        or from a runner's word holding whitespace, which needs a quote, a
        backslash or a whitespace character that is not a blank. An option
        holding c or C, or any long one, may hand a string on: fish takes one
        after -C, --command and --init-command, or a prefix of either."""
        text = self.src.replace("\\\n", "")
        spaced = any(c in "'\"\\" or (c.isspace() and c not in BLANKS) for c in text)
        for q in "'\"\\`":
            text = text.replace(q, "")
        piped = "|" in text or "<<<" in text
        for op in ";|&()<>":
            text = text.replace(op, " ")
        words = text.split()
        spaced = spaced or any(
            w[:1] == "-" and (w[:2] == "--" or "c" in w or "C" in w) for w in words
        )
        runner = shell = False
        for w in words:
            name = w.rsplit("/", 1)[-1]
            if name in self.RUNNERS or (self.VAR_RUNS and w.startswith("$")):
                if spaced or name == "eval":
                    return True
                runner = True
            shell = shell or name in self.FEEDS
        return piped and (runner or shell)

    def _children(self):
        """end position -> the Surfaces, of this class, of each command string
        the segment ending there hands to a shell."""
        if self._kids is None:
            self._kids = {}
            if self.depth > 0 and self._may_hand():
                vectors = self._vectors()
                for (end, _r, _p), found in zip(vectors, self._code_strings(vectors)):
                    if found:
                        self._kids[end] = [
                            type(self)(s, depth=self.depth - 1) for s in found
                        ]
        return self._kids

    # ----------------------------------------------------------- unresolvable
    #
    # THE THIRD STATE, for what cannot be resolved from the string at all: the
    # name arrives from a variable, the script is fetched over the network,
    # xargs builds the argument list out of stdin. There were three honest
    # options: call them executed (fail closed), call them data (fail open,
    # which is what left the hole), or say so and let each guard decide. This
    # is the third. Failing closed loses on cost: it makes `./deploy.sh`,
    # `make deploy` and `python3 x.py` suspects on every call, and a guard that
    # denies ordinary work gets switched off, a total loss of protection.
    #
    # The line is drawn at the shell grammar. It does not speculate about what
    # a named executable does (see the u26 decision above).
    def unresolved(self):
        """Reason slugs, in the order found: `expansion` (a parameter
        expansion, or a command substitution by $(...) or backticks, that the
        shell will run), `process-substitution`, `brace-expansion` (an
        unquoted `{a,b}` or `{1..3}`: `{git,push,--force}` runs a push),
        `xargs`, `ambiguous-script` (a shell whose options bash and zsh read
        differently, so they run different words as its -c string, both of
        which the views read: `zsh -coerrexit 'cmd' true` runs cmd in zsh,
        and bash reads `true`; see _c_scripts; or fish or csh given an option
        outside its walk's allow-list before one that may hand it a string,
        so which word it runs is not known),
        `<shell>-read-as-bash` (`fish-read-as-bash`, `csh-read-as-bash`,
        `tcsh-read-as-bash`: a string handed to a shell of another grammar,
        which the views read with bash's rules; see OTHER_GRAMMAR), and
        `shell-fed-non-literal` (a shell reading a pipe whose
        text the views do not hold, as `curl ... | bash`: a pipe into a shell
        counts as read only on the literal view's allow-list, and only where
        what its source prints is a string the views read; see _feed_unread).
        An escaped `\\$` or backtick is text, except in an unquoted heredoc
        body a shell reads (self.hot): the outer shell removes the backslash
        and the inner one expands what is left, so there every $ and backtick
        counts, quoted or escaped (ClaudeDotFiles #457). A command string's
        own reasons count too, so a string handed to a shell that holds an
        expansion or a brace expansion is reported. Each string is read as
        bash dequotes it, as the literal view reads it: inside double quotes
        the backslash before $ or a backtick is gone (self.dq_esc), so
        `X=push; eval "git \\$X --force"` hands on `git $X --force`, which
        runs the push."""
        found = []

        def add(reason):
            if reason not in found:
                found.append(reason)

        s = self.src
        hot = {p for a, b in self.hot for p in range(a, b)}
        for i in range(self.n):
            if i in self.cont:
                continue
            if not (i in hot and s[i] in "$`") and (
                self.cls[i] != CODE or self._escaped(i)
            ):
                continue
            p = self._past_cont(i + 1, self.n)
            nxt = s[p] if p < self.n else ""
            if s[i] == "$" and nxt:
                q = self._past_cont(p + 1, self.n)
                if not (nxt == "(" and q < self.n and s[q] == "("):
                    add("expansion")  # $((...)) is arithmetic, and resolves
            elif s[i] == "`":
                add("expansion")
            elif s[i] in "<>" and nxt == "(" and self.cls[p] == CODE:
                add("process-substitution")
        # The scan marks brace expansions only when notes are taken, a handed
        # string is read as bash dequotes it only on a Surface with notes
        # (_vectors), and the literal view's segments need them too
        # (_feed_unread, _handed_expansion), so one is built where any can
        # matter: for a command holding a brace, a pipe into a shell, or a
        # string handed to a shell.
        vectors = self._vectors()
        fed = self._pipe_fed(vectors)
        noted = self
        if not self.notes and (
            "{" in s or fed or (self.depth > 0 and self._may_hand())
        ):
            noted = type(self)(s, notes=True, depth=self.depth)
        if noted._children() and noted._handed_expansion():
            add("expansion")
        if "{" in s and "brace expansion" in noted.why.values():
            add("brace-expansion")
        for _e, readings, _p in vectors:
            if any(w.rsplit("/", 1)[-1] == "xargs" for t in readings for w in t):
                add("xargs")
        # Where bash and zsh take different words as a shell's -c string,
        # the finder reads both (_c_reading), and which one runs is a fact
        # about the shell, not the string. A string handed to fish or csh is
        # read with bash's rules, which are not the ones that run it.
        for _e, readings, _p in vectors:
            for t in readings:
                for r in self._runner_indices(t, _command_index(t)):
                    if _c_reading(t, r)[1]:
                        add("ambiguous-script")
                    name = t[r].rsplit("/", 1)[-1]
                    if name in OTHER_GRAMMAR and self._handed_at(t, r):
                        add(name + "-read-as-bash")
        if fed and noted._feed_unread():
            add("shell-fed-non-literal")
        for kids in noted._children().values():
            for kid in kids:
                for reason in kid.unresolved():
                    add(reason)
        return found

    # ------------------------------------------------------------------ views
    def masked_surface(self):
        """Command-position view, CHARACTER FOR CHARACTER with the input.

        Data and hidden spans become spaces; newlines stay newlines so grep
        stays line-oriented. The length is preserved on purpose: a caller may
        locate a token here and then index the RAW command at the same offset to
        read the text this view blanked.
        """
        out, s = [], self.src
        for i in range(self.n):
            ch = s[i]
            out.append(ch if self.cls[i] == CODE else ("\n" if ch == "\n" else " "))
        return "".join(out)

    def executed_surface(self):
        """masked_surface plus code-level backslash-newline joining, so an
        argument on a continued line sits beside its subcommand. Each command
        string the segment hands to a shell follows it, as that string's own
        executed surface on lines of its own (#113)."""
        kids = self._children()
        out, i, s = [], 0, self.src
        while i < self.n:
            if i in self.cont and self.cls[i] == CODE:
                i += 2  # continuation: join the lines
                continue
            for kid in kids.get(i, ()):
                out.append("\n" + kid.executed_surface() + "\n")
            ch = s[i]
            out.append(ch if self.cls[i] == CODE else ("\n" if ch == "\n" else " "))
            i += 1
        for kid in kids.get(self.n, ()):
            out.append("\n" + kid.executed_surface())
        return "".join(out)

    def segments(self):
        """Split on ; && || | & and subshell parens, outside quotes.

        Quoted text is kept VERBATIM rather than blanked. A caller that needs to
        know WHICH ref a push names must be able to read it out of
        `git push origin "main"`; blanking would silently disarm that check.
        What quoting buys here is that the separators inside a quoted span are
        not separators - `git commit -m '(cd sub && git clean -fd)'` stays one
        segment describing a commit, not three commands.

        A COMMAND STRING HANDED TO A SHELL follows the segment handing it over,
        as segments of its own (#113). Callers judge a segment by what sits in
        command position, which is how check-dangerous-git.sh tells
        `git push --force` from `echo git push --force`. Left inside
        `bash -c "git push --force"`, the push sits in an argument and `bash`
        in command position, which is the evasion still working; as its own
        segment it is where every caller already looks.
        """
        kids = self._children()
        out, cur, tails, i = [], [], [], 0
        s = self.src

        def end(at=-1):
            # The segment, then the line after each continuation inside
            # double quotes in it, as a segment of its own (see below), then,
            # where a code segment ends at `at`, the segments of each command
            # string it hands to a shell.
            out.append("".join(cur))
            out.extend("".join(cur[t:]) for t in tails)
            del cur[:]
            del tails[:]
            for kid in kids.get(at, ()):
                out.extend(kid.segments())

        while i < self.n:
            if i in self.cont:
                # Removed, as bash removes it, in code or in double quotes:
                # `--for\<nl>ce` is --force. A space here made it two words
                # (ClaudeDotFiles #393). Inside double quotes the line after
                # it is ALSO kept as a segment, as a newline in quoted text
                # always was: the quotes may not be the shell's. In
                # `echo "$(echo ')' # \<nl>git push ...)"` this classifier ends
                # the substitution at the quoted ), so the push reads as quoted
                # text, and zsh runs it (ClaudeDotFiles #399).
                if self.cls[i] == DATA:
                    tails.append(len(cur))
                i += 2
                continue
            k = self.cls[i]
            if k == HIDDEN:
                # Never reaches the shell. Its newlines still separate, so the
                # line after a heredoc body starts a fresh segment, and so do
                # a body substitution's delimiters (self.cuts).
                if s[i] == "\n" or i in self.cuts:
                    end(i)
                i += 1
                continue
            if k == DATA:
                # A newline inside a quoted span still ends the segment: the
                # readers on the other side of this are line-oriented, and a
                # multi-line commit body split across segments is harmless
                # (no fragment of it starts with a command name).
                if s[i] == "\n":
                    end()
                else:
                    cur.append(s[i])
                i += 1
                continue
            c = s[i]
            if c in ";|&()\n":
                end(i)
                i += 1
                continue
            cur.append(c)
            i += 1
        end(self.n)
        return [x.strip() for x in out if x.strip()]

    def argv_segments(self):
        """Each executed segment as an argument vector.

        For a guard that has to read an ARGUMENT, not just spot a command: the
        file a `git commit -F` names, the ref a push sends, the body handed to
        `gh pr merge`. Splitting is the same code/data judgement segments()
        makes, with one difference: a newline INSIDE a quoted span stays in the
        segment, because the argument it belongs to (a PR body, a commit
        message) spans lines and has to arrive whole. A backslash-newline is
        removed where bash removes it, outside quotes and inside double
        quotes, so `--for\\<nl>ce` is the one word --force (ClaudeDotFiles
        #393: it was a space, which made it two).

        Tokenising the segment is stdlib shlex in POSIX mode, which is only
        asked to dequote words once this classifier has decided where the
        segment is, and splits only where bash does (_words: a CR is part of
        its word). An unbalanced segment (a `"$(` whose substitution was split
        off as its own command) falls back to words split at the same blanks:
        the flags are still readable, and the guard degrades rather than stops.
        A segment that reads differently with its CRs as blanks gives both
        readings (_cr_split). Each command string the segment hands to a shell
        follows it, as its own vectors (#113).
        """
        kids = self._children()
        result = []
        for end, readings, _piped in self._vectors():
            result.extend(readings)
            for kid in kids.get(end, ()):
                result.extend(kid.argv_segments())
        return result

    def argv_literal(self):
        """argv_segments, each segment paired with a REASON its words may not
        be the ones bash passes, or "" when they are. Opt-in and additive.

        For a guard that must know a VALUE, not guess it: the repo a create
        files on, read from words that an expansion could add to or a cut
        could take from. A segment has a reason when it holds, outside single
        quotes, a parameter expansion ($X, "${A[@]}", ${X:+...}), a command,
        process or arithmetic substitution, a backtick, brace or pathname
        expansion, $'...' or $"..." quoting, quoting shlex cannot read (its
        whitespace fallback), or a US or RS byte, which is replaced with `?` so
        it cannot forge a word or a segment. A command inside a substitution
        in an unquoted heredoc body that no shell reads has one too
        (_run_in_body). Tilde expansion is not a reason: it makes one word,
        never a flag.

        Its own loop, not a flag on argv_segments, so the view every other
        guard reads stays byte for byte as it was. It reads three things as
        bash does where argv_segments does not, so a literal segment is not cut
        short: an escaped separator (`a\\;b`) is part of its word; the & of
        `2>&1`, `>&2`, `&>` and the | of `>|` belong to a redirection; and a
        backtick ends a segment the way `(` does, so a command inside one is a
        segment of its own, and the segment it cut from is given a reason.

        A command string handed to a shell (UNWRAPPING) is read as the shell
        will read it, by the one finder, with the default views' answers (an
        ssh string stays data): its segments follow the segment that hands it
        over, each with its own reason (ClaudeDotFiles #456). See _literal for
        its place in the normalised text.
        """
        return self._literal()[1]

    def _literal(self):
        """(text, segments): the command's normalised text (see _normalized)
        and argv_literal's segments, each command string handed to a shell
        read as the shell will read it.

        A handed string's own normalised text takes the place, in the text, of
        the one word it came from, so a tripwire counting commands in the text
        counts each once, as the shell reads it: `bash -c 'gh issue "create"'`
        reads `bash -c gh issue create`, though the string as written held no
        such words. The word is looked for after the runner in the segment
        handing the string over, then after the command word in each segment
        piping into it. Where no one word holds the string (eval joining
        several, echo printing its unquoted words), its text follows the
        command's on a line of its own, unless it reads the same either way:
        then the command's text already holds it.

        What a pipe prints into a shell is read only where it is text this
        classifier read (_pipe_read), and a heredoc body a shell runs only
        under one rule for both routes, direct or through cats
        (_unread_bodies). Anything else is left unread: it gives no segment,
        and replaces no word (ClaudeDotFiles #456 review)."""
        if not self.notes:
            return Surface(self.src, notes=True, depth=self.depth)._literal()
        out, segs, raw, terms = self._frame()
        s = self.src
        # What this view leaves unread, then the segments and handed
        # strings, in order.
        unread = self._unread_bodies(out, segs, raw, terms)
        attached = self._attached(out)
        result, words, swaps, tail = [], {}, {}, []
        for j, ((toks, reasons), (seg, _end, _sep, _why, where)) in enumerate(
            zip(segs, out)
        ):
            if where and any(a <= where[0] < b for a, b in unread):
                continue  # in a heredoc body left unread, and so its strings
            if toks:
                result.append((", ".join(reasons), toks))
                spans = self._word_spans(seg, where)
                # Only where this splitting agrees with shlex's, word for
                # word, can a word be named by its position.
                if [w for w, _a, _b in spans] == toks:
                    words[j] = (toks, spans, set())
            printed = False  # what the pipeline into j prints, once asked
            for end, kid in attached.get(j, ()):
                # What only a pipe gave is read only from a pipeline the
                # allow-list admits, and only as the whole of what its source
                # prints: echo's words, which bash reads as one line, never
                # one of them alone. Otherwise none of it is presented as read.
                if kid.src in self._fed_only.get(end, ()):
                    if printed is False:
                        printed = _pipe_read(j, segs, raw, terms)
                    if kid.src != printed:
                        continue
                ktext, ksegs = kid._literal()
                result.extend(ksegs)
                if ktext != kid.src:
                    hit = self._handed_word(kid.src, j, words, raw)
                    if hit:
                        swaps[hit[0]] = (hit[1], hit[2] + ktext)
                    else:
                        tail.append(ktext)
        text, p = [], 0
        while p < self.n:
            if p in swaps:
                last, t = swaps[p]
                text.append(t)
                p = last + 1
                continue
            if p not in self.drop:
                text.append(s[p])
            p += 1
        text = "".join(text) + "".join("\n" + t for t in tail)
        for byte in "\x1d\x1e\x1f":  # GS, RS and US, which the output frames
            text = text.replace(byte, "?")
        return text, result

    def _frame(self):
        """The literal view's own segments, read once on a Surface with
        notes and shared by _literal and _feed_unread: (out, segs, raw,
        terms). `out` holds each segment as (text, end, separator, reasons,
        the position of each character), `segs` its (words, reasons), `raw`
        its (text, end, separator), and `terms` the segments that are a
        heredoc's terminator line, which runs nothing."""
        if self._frm is not None:
            return self._frm
        out, cur, at, why, i = [], [], [], [], 0
        s = self.src
        in_tick = False

        def end_segment(sep):
            # (text, end, separator, reasons, the position of each character)
            out.append(("".join(cur), i, sep, why[:], at[:]))
            del cur[:]
            del at[:]
            del why[:]

        while i < self.n:
            k = self.cls[i]
            # A backtick's reason is placed below, on the segment outside it,
            # never on the command inside it.
            if k != HIDDEN and i in self.why and s[i] != "`" and self.why[i] not in why:
                why.append(self.why[i])
            if k == HIDDEN:
                if s[i] == "\n" or i in self.cuts:
                    end_segment("\n")
                i += 1
                continue
            if i in self.cont:
                # Removed, as bash removes it: `o/r\<nl>x` is one word, o/rx,
                # and so is "o/r\<nl>x". A backslash that is itself escaped
                # is in self.esc below, and continues nothing.
                i += 2
                continue
            if k == DATA:
                cur.append(s[i])
                at.append(i)
                i += 1
                continue
            c = s[i]
            if i in self.esc:
                cur.append(c)
                at.append(i)
                i += 1
                continue
            if c == "`":
                # The segment a backtick cuts, on either side, is not what bash
                # runs: the opening one loses its tail, and the text after the
                # closing one continues an outer command.
                if not in_tick:
                    if "command substitution" not in why:
                        why.append("command substitution")
                    end_segment(c)
                else:
                    end_segment(c)
                    why.append("command substitution")
                in_tick = not in_tick
                i += 1
                continue
            # A redirection's & or | (2>&1, >&2, &>, >|) only beside a < or >
            # that is itself unquoted, unescaped code. After `x\>` or '>' it is
            # a real separator, and what follows is another command. Beside
            # means as bash reads it, past a continuation: `2>\<nl>&1` is 2>&1.
            b, a = self._kept_before(i), self._past_cont(i + 1, self.n)
            if (
                c == "&"
                and (
                    (s[b : b + 1] in ("<", ">") and self._bare(b))
                    or (s.startswith(">", a) and self._bare(a))
                )
            ) or (c == "|" and s[b : b + 1] == ">" and self._bare(b)):
                cur.append(c)
                at.append(i)
                i += 1
                continue
            if c in ";|&()\n":
                end_segment(c)
                i += 1
                continue
            cur.append(c)
            at.append(i)
            i += 1
        end_segment("")
        # Every literal segment's words and reasons.
        segs = []
        for seg, _end, _sep, reasons, _where in out:
            text, toks = seg.strip(BLANKS), []
            if text:
                toks, read = _words(text)
                if not read:
                    reasons.append("quoting shlex cannot read")
                if _cr_split(text, toks):
                    reasons.append("a CR byte in a word")
                if any("\x1e" in t or "\x1f" in t for t in toks):
                    toks = [t.replace("\x1e", "?").replace("\x1f", "?") for t in toks]
                    reasons.append("a US or RS control byte")
            segs.append((toks, reasons))
        raw = [(t, e, sep) for t, e, sep, _w, _a in out]
        # A heredoc's terminator line runs nothing: the allow-list skips it.
        terms = {v for v, o in enumerate(out) if o[4] and o[4][0] in self.term_at}
        self._frm = (out, segs, raw, terms)
        return self._frm

    def _attached(self, out):
        """Literal segment -> [(end, kid)]: each string the finder hands to a
        shell goes with the literal segment holding the end of the segment
        the finder found it in (_segment_at)."""
        attached = {}
        for end, found in self._children().items():
            j = _segment_at(out, end)
            attached.setdefault(j, []).extend((end, kid) for kid in found)
        return attached

    def _handed_expansion(self):
        """For unresolved(), on a Surface with notes: does a segment that
        hands a string to a shell hold a parameter expansion inside double
        quotes? The OUTER shell expands it before the string is read, so
        the inner shell reads text no view holds, and a value holding a
        quote, a separator or a backslash changes what it runs. The inner
        reading sees only the stand-in `$X`, which misses it twice: inside
        the string's own quotes, `bash -c "cd \\"$DIR\\""`, where a DIR of
        `x"; git push --force; "` runs a push; and after a backslash the
        outer shell keeps, `bash -c "git \\\\$X"`, which the inner reading
        takes as an escaped `\\$X` (ClaudeDotFiles #457). Judged per
        segment, so a positional or a redirection target in one counts
        too, which errs toward reporting."""
        out = self._frame()[0]
        for j in self._attached(out):
            for p in out[j][4]:
                if self.cls[p] == DATA and self.why.get(p) == "parameter expansion":
                    return True
        return False

    def _feed_unread(self):
        """For unresolved(), on a Surface with notes: does a shell in this
        call read a pipe whose text the views do not hold, as in `curl ... |
        bash` or `printf reboot | bash`? (ClaudeDotFiles #457)

        THE ALLOW-LIST is the literal view's own (_feed_read): the source is
        echo or printf by that name printing its words as written
        (_literal_text), or cat by that name whose only other words are one
        heredoc or one here-string (_only_heredoc, _herestring_text); only
        bare cats stand between it and the shell; no command of the pipeline
        has a reason, a NAME=value prefix or a command or builtin prefix, and
        the shell reads its stdin as its script; and every other command of
        the call is a literal cd or a git command, so nothing in it can
        redefine echo, printf or cat. Then what the source prints must be
        text the views hold: a heredoc body, which the scan reads in place,
        or else a string the finder hands to that shell that is the whole
        of what echo, printf or the here-string prints. A word printf
        prints without whitespace is handed to no shell, so `printf reboot |
        bash` is reported, and rightly: the inner shell may expand it, and
        `printf '{git,push,--force}' | bash` runs a push.

        Each shell is found both ways, in the default views' segments, which
        --unresolved has always read, and in this view's, which split where
        bash does. One the default views find that is no shell reading a
        pipe here is reported, failing closed."""
        out, segs, raw, terms = self._frame()
        handed = {}
        for j, kids in self._attached(out).items():
            handed[j] = {kid.src for _end, kid in kids}
        vectors = self._vectors()
        shells = {_segment_at(out, vectors[v][0]) for v, _u in self._pipe_fed(vectors)}
        shells.update(
            j
            for j, (toks, _r) in enumerate(segs)
            if self._feeds(toks) and _upstream(j, raw)
        )
        seg_at = {p: j for j, o in enumerate(out) for p in o[4]}
        for j in sorted(shells):
            up = _upstream(j, raw)
            if not up or not self._feeds(segs[j][0]):
                return True
            src, skip = segs[up[0]][0], set(terms)
            if _only_heredoc(src):
                bodies = [
                    (a, b) for op, a, b, _q in self.fed if seg_at.get(op) == up[0]
                ]
                if len(bodies) != 1:
                    return True
                a, b = bodies[0]
                skip.update(v for v, o in enumerate(out) if o[4] and a <= o[4][0] < b)
            else:
                text = _literal_text(src)
                if text is None:
                    text = _herestring_text(src)
                if text is None or text not in handed.get(j, ()):
                    return True
            if not _feed_read(up + [j], segs, skip):
                return True
        return False

    def _unread_bodies(self, out, segs, raw, terms):
        """The heredoc bodies a shell runs that the literal view leaves
        unread, as (start, end) ranges (ClaudeDotFiles #456 review). ONE RULE
        for both routes, fed to the shell directly (`bash <<EOF`) or printed
        into it by a cat through bare cats: a body is read as the shell's
        script only when its delimiter is quoted, or unquoted with no $,
        backtick or backslash anywhere in the body, and the call-wide
        allow-list holds (_call_clean: every segment other than the route's,
        the body's own and the terminator line is a literal cd or a git
        command). The direct shell must read the body as its script
        (_shell_ok); the cat route passes _feed_read. In an unquoted body the
        outer shell expands $(...) and backticks, inside quotes too, and
        removes backslashes, so such a body is not the text the shell reads,
        and it is left unread rather than modelled."""
        seg_at = {p: j for j, o in enumerate(out) for p in o[4]}
        unread = []
        for op, a, b, quoted in self.fed:
            j = seg_at.get(op)
            own = {v for v, o in enumerate(out) if o[4] and a <= o[4][0] < b}
            literal = quoted or not any(c in "$`\\" for c in self.src[a:b])
            if j is None or not literal:
                ok = False
            elif self._feeds(segs[j][0]):
                ok = _shell_ok(*segs[j], heredoc=True) and _call_clean(
                    {j} | own | terms, segs
                )
            else:
                pipe, ok = [j], _only_heredoc(segs[j][0])
                while ok and _piped(raw, pipe[-1]):
                    k = pipe[-1] + 1
                    pipe.append(
                        next(v for v in range(k, len(raw)) if raw[v][0].strip(BLANKS))
                    )
                    if self._feeds(segs[pipe[-1]][0]):
                        break
                ok = (
                    ok
                    and len(pipe) > 1
                    and self._feeds(segs[pipe[-1]][0])
                    and _feed_read(pipe, segs, own | terms)
                )
            if not ok:
                unread.append((a, b))
        return unread

    def _word_spans(self, seg, where):
        """One literal segment's words, split where bash splits them: at each
        unquoted, unescaped blank. -> (value, first position, last position)
        for each, its value read as bash reads it (self.drop removed). `seg`
        holds the segment's characters and `where` their positions."""
        spans, word = [], []
        for ch, p in zip(seg, where):
            if ch in BLANKS and self.cls[p] == CODE and p not in self.esc:
                if word:
                    spans.append(word)
                    word = []
            else:
                word.append(p)
        if word:
            spans.append(word)
        return [
            ("".join(self.src[p] for p in w if p not in self.drop), w[0], w[-1])
            for w in spans
        ]

    def _handed_word(self, string, j, words, raw):
        """The one word a handed string came from, and not yet given to
        another: in literal segment j after its runner (a here-string's word
        included), else in a segment piping into j after its command word.
        -> (first position, last position, the `<<<` glued before it or "")
        or None. `words` maps a segment to its (words, spans, taken)."""
        found = []
        if j in words:
            toks = words[j][0]
            k = _command_index(toks)
            r = self._runner_index(toks, k)
            found.append((j, (r if r >= 0 else k) + 1))
        u = j - 1
        while u >= 0 and (not raw[u][0].strip(BLANKS) or _piped(raw, u)):
            if u in words:
                found.append((u, _command_index(words[u][0]) + 1))
            u -= 1
        for u, first in found:
            _toks, spans, taken = words[u]
            for w in range(first, len(spans)):
                value, a, b = spans[w]
                for glued in ("", "<<<"):
                    if w not in taken and value == glued + string:
                        taken.add(w)
                        return a, b, glued
        return None


class NestedSurface(Surface):
    """The opt-in view for a guard that judges what reaches a shell, here or
    on another machine (ClaudeDotFiles #376). It asks the one finder Surface
    does, with wider answers to its three questions, and only here:

      * ssh, fish, csh and tcsh count as shells: ssh's command strings are
        code (fish's and csh's -c strings are code in every view), and so is
        a heredoc, a here-string or a pipeline fed to any of them;
      * a variable in command position may hold a shell, so its strings are
        code too;
      * a command feeds its stdin to a shell when a runner follows a wrapper's
        options (`sudo -u root bash <<EOF`, `timeout 60 ssh h <<EOF`).

    argv_nested() gives each argument vector with the index of its command
    word, followed by those of each command string it hands to a shell.
    """

    # The shells of another grammar read their stdin as code too, so a body
    # fed to `timeout 60 csh` or `sudo -u root tcsh` is read (ClaudeDotFiles
    # #481 review). It reads `grep -n tcsh <<EOF` too, failing closed.
    FEEDS = SHELLS | REMOTE_SHELLS | OTHER_GRAMMAR

    # Words whose later arguments may be a command string: the shells except
    # `.` and `source`, which take a file, those of another grammar, and ssh.
    RUNNERS = (SHELLS - {".", "source"}) | OTHER_GRAMMAR | REMOTE_SHELLS
    VAR_RUNS = True

    def argv_nested(self):
        """Each argument vector as (command index, words), followed by the
        vectors of each command string it hands to a shell, as deep as those
        strings nest (_code_strings, with this class's answers). A variable,
        or a path anywhere but after a prefix or before a -c, is an argument:
        `git commit -m "$MSG" -m "..."` and `cat ~/.config/fish "..."` hand
        nothing to a shell."""
        kids = self._children()
        out = []
        for end, readings, _piped in self._vectors():
            out.extend((_command_index(toks), toks) for toks in readings)
            for kid in kids.get(end, ()):
                out.extend(kid.argv_nested())
        return out

    def _feeds(self, toks):
        """Surface's answer, and also a runner after a wrapper's options,
        found the way _code_strings finds one."""
        return (
            Surface._feeds(self, toks)
            or self._runner_index(toks, _command_index(toks), string=False) >= 0
        )


class RemoteSurface(NestedSurface):
    """The executed surface for a guard that judges where output lands
    (ClaudeDotFiles #456): what runs here, or on the machine ssh reaches,
    prints back into the caller's transcript. Only --exec-remote builds one,
    and no other view changes with it.

    It reads every string the nested view reads as code, and ssh's whole
    command string too: the words after ssh, joined with spaces, as ssh joins
    them before the remote shell reads them. The nested view reads only an
    ssh word holding a blank, which misses `ssh box 'ls|head'`, and it takes
    ssh as the runner, which misses the -c string of `ssh box bash -c
    'ls|head'` that the default views read. ssh's own options and destination
    lead the joined string; a reader matching patterns, as this view's one
    reader does, is not misled by them, and one reading command words would
    be."""

    def _handed(self, toks):
        """NestedSurface's strings, and after each ssh the words after it
        joined, when one of them holds what a second reading changes (a
        whitespace character, a separator, a quote or a backslash, none of
        which a word holds unquoted). Otherwise the joined words read as they
        already do, and _may_hand, which looks only for quoting, need not
        look further."""
        out = NestedSurface._handed(self, toks)
        if self.depth > 0:
            for i, w in enumerate(toks):
                rest = toks[i + 1 :]
                if w.rsplit("/", 1)[-1] == "ssh" and any(
                    ch.isspace() or ch in "|&;()'\"\\" for t in rest for ch in t
                ):
                    out.append(" ".join(rest))
        return out


def _command_index(toks):
    """The index of a segment's command word, past the prefixes and
    assignments before it, or len(toks) when there is none."""
    k = 0
    while k < len(toks) and (toks[k] in PREFIXES or _is_assign(toks[k])):
        k += 1
    return k


def _segment_at(out, end):
    """The literal segment holding position `end`, where one of the default
    views' segments ends: the first literal segment ending at or after it,
    else the last."""
    return next((j for j, o in enumerate(out) if o[1] >= end), len(out) - 1)


def _piped(raw, j):
    """Does the | that ended raw segment j send its output on? A || is no
    pipe; |& is one, and so is a | that continues past a newline."""
    if raw[j][2] != "|":
        return False
    for text, _end, sep in raw[j + 1 :]:
        if text.strip(BLANKS):
            return True
        if sep not in ("&", "\n"):
            return False
    return False


def _printed(toks, last):
    """What a command upstream of a shell may print into it, as command
    strings: each argument holding whitespace (`printf '%s' 'git clean -fd'`,
    or text a grep or tr passes through), and, when it is `echo` right before
    the shell, its arguments joined as echo prints them, so the unquoted
    `echo git push --force | bash` is read too."""
    k = _command_index(toks)
    args = toks[k + 1 :]
    out = [w for w in args if any(ch.isspace() for ch in w)]
    if last and k < len(toks) and toks[k].rsplit("/", 1)[-1] == "echo":
        while args and len(args[0]) > 1 and args[0][0] == "-":
            if set(args[0][1:]) - set("neE"):
                break
            args = args[1:]
        if args:
            out.append(" ".join(args))
    return out


def _c_reading(toks, r):
    """The command strings the runner at toks[r] may run after its -c, and
    whether its reading is unsettled: (scripts, disagree). Empty when it
    takes none: a shell with no option handing it a string (_c_follows), or
    a runner that is not a shell (eval, ssh), save a variable, which may
    hold a shell. Every reading's words are read where they differ
    (_c_scripts), so the finder fails closed on the reading it cannot
    settle from the string (ClaudeDotFiles #457 review)."""
    name = toks[r].rsplit("/", 1)[-1]
    if name in C_SHELLS:
        if not _c_follows(toks, r):
            return [], False
    elif not _is_var(toks[r]):
        return [], False
    return _c_scripts(toks, r)


def _c_follows(toks, i):
    """Does the shell at toks[i] take a command string, read as that shell
    reads its options? fish and csh by their own walks (C_WALKS): a string
    found, or a walk left unsettled by an option outside its allow-list
    with an option that may hand it one still after it (_c_option_follows).
    Without that, an unknown option is no sign of a string, or
    `grep -rn ~/.config/fish -e 'op read x'` would run grep's pattern. Any
    other runner by _c_flag_follows."""
    walk = C_WALKS.get(toks[i].rsplit("/", 1)[-1])
    if walk is None:
        return _c_flag_follows(toks, i)
    scripts, sure = walk(toks, i)
    return bool(scripts) or (not sure and _c_option_follows(toks, i))


def _c_scripts(toks, r):
    """(scripts, disagree) for the shell at toks[r]: the word bash runs as
    its -c string and, when it is another, the word zsh runs, read the
    one way the views cannot choose between from the string.

    THE SHELLS READ AN OPTION CLUSTER DIFFERENTLY, as bash 3.2 and zsh 5.9
    read one. bash gives each o or O in a cluster the next
    word as its value, in order. zsh gives an o the rest of its cluster
    when there is any, and the next word only when o ends the cluster; its
    O takes no value at all. So the two agree only where every cluster
    walked holds no O and no o before its last letter: `-co errexit cmd`
    runs cmd in both. `zsh -coerrexit 'cmd' true` runs cmd, where bash
    reads `true` (and refuses the command), and `zsh -cO extglob cmd` runs
    extglob, where bash runs cmd. A shell named by its path, or `sh`, may
    be either, so the name decides nothing.

    fish and csh are known by their names, and each reads its options its
    own way (C_WALKS), so theirs is the one reading: unsettled only where
    the walk met an option it does not know (ClaudeDotFiles #481). Then it
    fails closed: beside what the walk found before that option, bash's and
    zsh's words are read, and every value an option that may hand a string
    carries after the shell, in every form either shell reads (_c_values),
    so `fish --bogus '-cgit push'` still hands on `git push`. A variable
    may hold any of these shells, so every reading counts there."""
    bash = _c_script(toks, r, _option_values)
    zsh = _c_script(toks, r, _zsh_option_values)
    walk = C_WALKS.get(toks[r].rsplit("/", 1)[-1])
    if walk is not None:
        scripts, sure = walk(toks, r)
        if not sure:
            scripts += [w for w in (bash, zsh) if w is not None]
            scripts += _c_values(toks, r + 1)
        return _unique(scripts), not sure
    found = [w for w in (bash, zsh) if w is not None]
    if _is_var(toks[r]):
        for other in C_WALKS.values():
            found.extend(other(toks, r)[0])
    return _unique(found), bash != zsh


# fish's options, as fish 4.8.1 reads them (every letter and every long name
# checked). A letter in FISH_VALUED takes the rest of its cluster
# as its value, or the next word when it ends the cluster, as getopt reads
# one: `fish -cecho` runs echo, `fish -dc x` gives -d the value c. c and C
# take a command string; -c may be given more than once, and fish runs every
# -C string, then every -c string, in order.
FISH_FLAGS = set("hilnNPv")
FISH_VALUED = set("cCdDfop")
# Each long name, and the letter of the short option it is where it takes a
# value ("" where it takes none). A value follows `=` or is the next word,
# and getopt takes any prefix that names one option: `--comm`, `--c` and
# `--init` work, `--i` and `--in` are refused as unknown.
FISH_LONG = {
    "command": "c",
    "init-command": "C",
    "debug": "d",
    "debug-output": "o",
    "debug-stack-frames": "D",
    "features": "f",
    "profile": "p",
    "profile-startup": "p",
    "help": "",
    "interactive": "",
    "login": "",
    "no-config": "",
    "no-execute": "",
    "print-debug-categories": "",
    "print-rusage-self": "",
    "private": "",
    "version": "",
}


def _fish_walk(toks, r):
    """(scripts, sure): the command strings fish at toks[r] takes from its
    options, by the allow-list above. fish stops reading options at the
    first word that is no option, `-` or `--` included, as `fish ./x.fish
    -c cmd` hands -c to the script. A letter or a long name it does not
    list, a prefix naming no one option, or a value given to a flag leaves
    the walk unsure, and it stops there: fish 4.8.1 refuses such an option
    and runs nothing, and what another version would do is not known, so
    _c_scripts reads every option value after it (_c_values)."""
    out, i = [], r + 1
    while i < len(toks):
        w = toks[i]
        if len(w) < 2 or w[0] != "-" or w == "--":
            return out, True
        if w.startswith("--"):
            name, eq, value = w[2:].partition("=")
            hits = [n for n in FISH_LONG if n == name] or [
                n for n in FISH_LONG if n.startswith(name)
            ]
            if len(hits) != 1:
                return out, False
            letter = FISH_LONG[hits[0]]
            if not letter:
                if eq:
                    return out, False
                i += 1
                continue
            if not eq:
                i += 1
                if i >= len(toks):
                    return out, True
                value = toks[i]
            if letter in ("c", "C"):
                out.append(value)
            i += 1
            continue
        for j in range(1, len(w)):
            ch = w[j]
            if ch in FISH_FLAGS:
                continue
            if ch not in FISH_VALUED:
                return out, False
            value = w[j + 1 :]
            if not value:
                i += 1
                if i >= len(toks):
                    return out, True
                value = toks[i]
            if ch in ("c", "C"):
                out.append(value)
            break
        i += 1
    return out, True


# csh's options, as /bin/csh and /bin/tcsh read them on macOS (both are tcsh
# there; every letter checked). Each c in a cluster takes the NEXT word
# as its command string, whatever follows it in the cluster: `csh -cf cmd`
# runs cmd, `csh -c -f cmd` runs -f, `csh '-ccmd'` takes no string from the
# cluster. Given twice, the last one runs. b ends the options after its
# cluster. Those two apart, these are the letters it takes, none with a
# value. tcsh accepts l only as its one option, so this reads past it,
# erring toward seeing.
CSH_FLAGS = set("defFilmnqstvVxX")


def _csh_walk(toks, r):
    """(scripts, sure): the command strings csh or tcsh at toks[r] reads
    in its options, by the allow-list above. It stops at the first word
    that is no option, or `-`; `--help` or `--version` as the first word
    runs nothing. Any other word starting with `--`, or a letter it does not
    list, leaves the walk unsure, and it stops there: tcsh refuses it, and
    _c_scripts reads every option value after it (_c_values)."""
    out, i = [], r + 1
    if i < len(toks) and toks[i] in ("--help", "--version"):
        return out, True
    while i < len(toks):
        w = toks[i]
        if len(w) < 2 or w[0] != "-":
            return out, True
        if w.startswith("--"):
            return out, False
        last = False
        for ch in w[1:]:
            if ch == "c":
                i += 1
                if i < len(toks):
                    out.append(toks[i])
            elif ch == "b":
                last = True
            elif ch not in CSH_FLAGS:
                return out, False
        if last:
            return out, True
        i += 1
    return out, True


# THE WALKS for the shells of another grammar (OTHER_GRAMMAR), by name.
C_WALKS = {"fish": _fish_walk, "csh": _csh_walk, "tcsh": _csh_walk}


def _c_script(toks, r, values):
    """The word a shell at toks[r] runs as its command string, in one
    shell's reading of its options: the first word after its first
    short-option cluster holding `c` that is neither an option nor an
    option's value, past `--`, as bash parses `bash -c -x 'cmd'`, `sh -o
    pipefail -c cmd` and `bash -co pipefail cmd`. `values` says how many of
    the words after a cluster are its values, the cluster holding c
    included (_option_values for bash, _zsh_option_values for zsh). None
    when there is none."""
    i = r + 1
    while i < len(toks) and not (
        toks[i].startswith("-") and not toks[i].startswith("--") and "c" in toks[i][1:]
    ):
        i += 1
    if i >= len(toks):
        return None
    i += 1 + values(toks[i])
    while i < len(toks):
        w = toks[i]
        if w == "--":
            return toks[i + 1] if i + 1 < len(toks) else None
        if len(w) > 1 and w[0] in "-+":
            i += 1 + (0 if w.startswith("--") else values(w))
            continue
        return w
    return None


def _option_values(cluster):
    """bash's reading: how many of the words after a short-option cluster
    are its values, one for each o or O in it, as bash reads `-ox pipefail`
    and `-oO pipefail extglob` (ClaudeDotFiles #457)."""
    return sum(1 for ch in cluster[1:] if ch in "oO")


def _zsh_option_values(cluster):
    """zsh's reading of the same: one when the cluster's first o is its last
    letter, else none, since an o before the end takes the rest of the
    cluster and an O is a flag (see _c_scripts)."""
    letters = cluster[1:]
    first = letters.find("o")
    return 1 if first >= 0 and first == len(letters) - 1 else 0


def _pipe_read(j, segs, raw, skip):
    """What the pipeline before literal segment j prints into it, where that
    is text the literal view read (ClaudeDotFiles #456 review), else None:
    its source a plain echo or printf (_literal_text), and the whole pipeline
    on the allow-list (_feed_read). `segs` holds each literal segment's
    (words, reasons), `raw` its (text, end, separator), and `skip` the
    segments that run nothing (heredoc terminator lines)."""
    up = _upstream(j, raw)
    text = _literal_text(segs[up[0]][0]) if up else None
    return text if text is not None and _feed_read(up + [j], segs, skip) else None


def _upstream(j, raw):
    """The literal segments of the pipeline that pipes into segment j, in
    order: each non-empty one before j whose output reaches the next.
    Empty when no pipe reaches j."""
    up, u = [], j - 1
    while u >= 0 and (not raw[u][0].strip(BLANKS) or _piped(raw, u)):
        if raw[u][0].strip(BLANKS):
            up.append(u)
        u -= 1
    up.reverse()
    return up


def _feed_read(pipe, segs, skip):
    """THE ALLOW-LIST for text piped into a shell (ClaudeDotFiles #456
    review). `pipe` holds the literal segments from the source, already
    judged by its own rule, to the shell, and `skip` the segments that are
    no command of the call beside it: the fed text's own (a heredoc body's)
    and heredoc terminator lines. The text is read only when:
      * every command between the source and the shell is a bare cat, with
        no word and no redirection;
      * no command of the pipeline has a reason, and the shell reads its
        stdin as its script, as written (_shell_ok);
      * every other segment of the whole call is a literal `cd <path>` or a
        git command (_call_clean).
    Anything else anywhere in the call, a function, an alias, enable, hash,
    export, source or ., eval, a string handed to a shell, or any other
    command, could make echo, printf or cat print something else, or the
    shell run something else, so the feed is left unread. A list of what is
    allowed fails closed on a spelling nobody listed; a list of what is not
    failed open on each one. Where these guards run, cat is /bin/cat, echo
    and printf are shell builtins, and no alias is defined, so the
    environment adds nothing this list must cover."""
    if any(segs[u][0] != ["cat"] or segs[u][1] for u in pipe[1:-1]):
        return False
    if segs[pipe[0]][1] or not _shell_ok(*segs[pipe[-1]]):
        return False
    return _call_clean(set(pipe) | set(skip), segs)


def _call_clean(inside, segs):
    """THE CALL-WIDE HALF of the allow-list (ClaudeDotFiles #456 review): is
    every segment of the call outside `inside` (the route's, the fed text's
    own, the heredoc terminator lines) a literal `cd <path>` or git command?
    Anything else could change what the route prints or runs."""
    for v, (toks, reasons) in enumerate(segs):
        if v in inside or not toks:
            continue
        if reasons:
            return False
        if toks[0] == "git":
            continue
        if toks[0] == "cd" and len(toks) == 2 and not toks[1].startswith("-"):
            continue
        return False
    return True


def _only_heredoc(toks):
    """cat by that name whose only other word is one heredoc operator with
    its delimiter: no file, no option, and no other redirection, since the
    last stdin redirection is the one cat reads."""
    if toks[:1] != ["cat"]:
        return False
    rest = toks[1:]
    if len(rest) == 2:
        return rest[0] in ("<<", "<<-")
    return (
        len(rest) == 1
        and rest[0].startswith("<<")
        and rest[0] not in ("<<", "<<-")
        and not rest[0].startswith("<<<")
    )


def _literal_text(toks):
    """What this command prints, where that is its words as written, else
    None: echo by that name with no option but -n, or printf by that name
    given only a format holding no %. No word may hold a backslash (zsh's
    echo, and bash's with -e, read escapes) or a < or > (a redirection sends
    the text elsewhere). A path or another name is another program, whose
    output is not known here."""
    if not toks:
        return None
    words = toks[1:]
    if any("\\" in w or "<" in w or ">" in w for w in words):
        return None
    if toks[0] == "echo":
        while words and words[0] == "-n":
            words = words[1:]
        return None if words and words[0].startswith("-") else " ".join(words)
    if toks[0] == "printf" and len(words) == 1 and "%" not in words[0]:
        return words[0]
    return None


def _herestring_text(toks):
    """What cat by that name prints when its only other words are one
    here-string: the here-string's word, else None. As in _literal_text, the
    word may hold no backslash, < or >. For --unresolved only; the literal
    view reads no here-string on a cat (ClaudeDotFiles #457)."""
    if toks[:1] != ["cat"]:
        return None
    rest = toks[1:]
    if len(rest) == 2 and rest[0] == "<<<":
        word = rest[1]
    elif len(rest) == 1 and rest[0].startswith("<<<") and len(rest[0]) > 3:
        word = rest[0][3:]
    else:
        return None
    return None if any(ch in word for ch in "\\<>") else word


def _shell_ok(toks, reasons, heredoc=False):
    """Does this shell run its stdin as its script, as written? No reason, no
    NAME=value, command or builtin prefix, and after its name only clusters
    of -e, -u, -x, -v and -s: no script file, no -c, and no login or other
    long option that reads a file first. With `heredoc`, exactly one heredoc
    operator stands among them too, the stdin it reads, the last stdin
    redirection being the one a command reads."""
    k = _command_index(toks)
    if reasons or any(_is_assign(w) or w in ("command", "builtin") for w in toks[:k]):
        return False
    rest = toks[k + 1 :]
    if heredoc:
        ops = [i for i, w in enumerate(rest) if w.startswith("<<") and w[2:3] != "<"]
        if len(ops) != 1:
            return False
        i = ops[0]
        rest = rest[:i] + rest[i + (2 if rest[i] in ("<<", "<<-") else 1) :]
    return all(
        w == "-" or (len(w) > 1 and w[0] == "-" and set(w[1:]) <= set("euxvs"))
        for w in rest
    )


def _unique(items):
    """items without repeats, in their first order."""
    seen, out = set(), []
    for x in items:
        if x not in seen:
            seen.add(x)
            out.append(x)
    return out


def _c_flag_follows(toks, i):
    """A short-option cluster holding `c` comes anywhere after toks[i], as in
    `sh -c`, `bash -lc` or `sh -e -o pipefail -c`: a command string follows.
    Any later word counts, so an option that takes a value cannot hide it."""
    return any(
        w.startswith("-") and not w.startswith("--") and "c" in w[1:]
        for w in toks[i + 1 :]
    )


def _c_option_follows(toks, i):
    """An option that may hand fish or csh a command string comes anywhere
    after toks[i]: a short-option cluster holding c or C, or a long option
    whose name is a prefix of --command or --init-command (fish's)."""
    for w in toks[i + 1 :]:
        if w.startswith("--"):
            name = w[2:].partition("=")[0]
            if name and any(n.startswith(name) for n in ("command", "init-command")):
                return True
        elif w.startswith("-") and ("c" in w[1:] or "C" in w[1:]):
            return True
    return False


def _c_values(toks, start):
    """Every value an option that may hand fish or csh a command string
    carries among toks[start:], in every form: after the first c or C among
    a short-option cluster's letters (the run of letters after its dash),
    the rest of the cluster (fish's reading) and the next word (csh's, and
    fish's where the letter ends the cluster); after a prefix of --command
    or --init-command, the text after `=`, else the next word. For a walk
    left unsure, where which form the shell reads is not known
    (_c_scripts): reading every one fails closed."""
    out = []
    for j in range(start, len(toks)):
        w = toks[j]
        nxt = toks[j + 1 : j + 2]
        if w.startswith("--"):
            name, eq, value = w[2:].partition("=")
            if name and any(n.startswith(name) for n in ("command", "init-command")):
                out.extend([value] if eq else nxt)
        elif w.startswith("-"):
            for k in range(1, len(w)):
                if not (w[k].isascii() and w[k].isalpha()):
                    break
                if w[k] in "cC":
                    if w[k + 1 :]:
                        out.append(w[k + 1 :])
                    out.extend(nxt)
                    break
    return out


def _is_var(tok):
    """A word that is nothing but a parameter expansion: `$x` or `${...}`."""
    if tok.startswith("${") and tok.endswith("}"):
        return len(tok) > 3
    name = tok[1:]
    return (
        tok.startswith("$")
        and bool(name)
        and (name[0].isalpha() or name[0] == "_")
        and all(ch.isalnum() or ch == "_" for ch in name)
    )


def _normalized(surface):
    """The command's characters as bash reads them, for a tripwire that must
    see text no argument vector keeps (a heredoc body another program reads,
    the string eval or bash -c runs). Quote delimiters, quoting backslashes
    and backslash-newlines are removed; comments and heredoc bodies are kept
    as written, since what reads a body is not known. A command string
    handed to a shell is read again, as the shell reads it, in place of its
    word (Surface._literal). US, RS and GS become `?`. Opt-in: argv_literal's
    mode prints it ahead of the segments."""
    return surface._literal()[0]


def _without_cont(text):
    """text with each backslash-newline removed, where the backslash is not
    itself escaped: `EO\\<nl>F` is EOF, `a\\\\<nl>` keeps its newline."""
    out, j, n = [], 0, len(text)
    while j < n:
        if text[j] == "\\" and j + 1 < n:
            if text[j + 1] != "\n":
                out.append(text[j : j + 2])
            j += 2
            continue
        out.append(text[j])
        j += 1
    return "".join(out)


def _words(seg, blanks=BLANKS):
    """A segment's dequoted words, split where bash splits them: at BLANKS
    only. -> (words, read), read False when shlex could not read the quoting
    and the words are seg split at the blanks, its quotes left in.

    shlex.split, but with shlex's whitespace narrowed to bash's: by default it
    also splits at a CR, which bash keeps inside the word. `blanks` widens it
    again, for the CR-split reading (_cr_split)."""
    import shlex

    lex = shlex.shlex(seg, posix=True)
    lex.whitespace = blanks
    lex.whitespace_split = True
    lex.commenters = ""
    try:
        return list(lex), True
    except ValueError:
        for b in blanks:
            seg = seg.replace(b, " ")
        return [w for w in seg.split(" ") if w], False


def _readings(seg):
    """A segment's readings: its words as bash splits them, then, where an
    unquoted CR changes them, the words split at it too. Fail closed on a CR:
    a guard that judges either reading sees both (_cr_split)."""
    toks = _words(seg)[0]
    readings = [toks] if toks else []
    alt = _cr_split(seg, toks)
    if alt:
        readings.append(alt)
    return readings


def _cr_split(seg, toks):
    """The words of seg as shlex read them before ClaudeDotFiles #393, split at
    a CR too, when that differs from toks; else None.

    bash and zsh keep a CR inside its word, and the views read it so. But what
    a program does with `read<CR>` or `--reveal<CR>` is not known here, so a
    guard must not take the CR as proof that the word is something else. Only
    an unquoted, unescaped CR changes the reading, so a CR in quotes, an
    escaped one, or one in a heredoc body no shell reads, gives None."""
    if "\r" not in seg:
        return None
    alt = _words(seg, BLANKS + "\r")[0]
    return alt if alt and alt != toks else None


def _is_assign(tok):
    if "=" not in tok:
        return False
    name = tok.split("=", 1)[0]
    return (
        bool(name)
        and (name[0].isalpha() or name[0] == "_")
        and all(ch.isalnum() or ch == "_" for ch in name)
    )


def _match_paren(s, i, end):
    """i points at '('. Return index of the matching ')'."""
    depth = 0
    while i < end:
        if s[i] == "(":
            depth += 1
        elif s[i] == ")":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return end


def _split_top(line):
    out, cur, q = [], [], ""
    for c in line:
        if q:
            cur.append(c)
            if c == q:
                q = ""
            continue
        if c in "'\"":
            q = c
            cur.append(c)
            continue
        if c in "|&;":
            out.append("".join(cur))
            cur = []
            continue
        cur.append(c)
    out.append("".join(cur))
    return out


def main(argv):
    import sys

    mode = argv[1] if len(argv) > 1 else "--exec"
    # Bytes in, bytes out. A command may carry any encoding at all, and a
    # UnicodeDecodeError here would take the calling guard down with it;
    # surrogateescape round-trips every byte sequence unchanged.
    raw = sys.stdin.buffer.read().decode("utf-8", "surrogateescape")
    if mode == "--argv-nested":
        surface = NestedSurface(raw)
    elif mode == "--exec-remote":
        surface = RemoteSurface(raw)
    else:
        surface = Surface(raw, notes=(mode == "--argv-literal"))
    if mode == "--mask":
        out = surface.masked_surface()
    elif mode == "--segments":
        out = "\n".join(surface.segments()) + "\n"
    elif mode in ("--exec", "--exec-remote"):
        out = surface.executed_surface()
    elif mode == "--argv":
        # US between arguments, RS after each segment: neither can occur in a
        # command a person typed, and both survive bash `read -d`.
        out = "".join("\x1f".join(t) + "\x1e" for t in surface.argv_segments())
    elif mode == "--argv-nested":
        # As --argv, each segment led by the index of its command word.
        out = "".join(
            str(k) + "\x1f" + "\x1f".join(t) + "\x1e" for k, t in surface.argv_nested()
        )
    elif mode == "--argv-literal":
        # The normalised text, a GS, then each segment with its reason as the
        # first field, empty when literal. One reading gives both.
        text, segs = surface._literal()
        out = text + "\x1d" + "".join("\x1f".join([r] + t) + "\x1e" for r, t in segs)
    elif mode == "--unresolved":
        # One reason per line, empty when everything resolved. EMPTY IS THE
        # SAFE ANSWER HERE, which is why this view must never fall back to
        # echoing its input the way the others do.
        reasons = surface.unresolved()
        out = ("\n".join(reasons) + "\n") if reasons else ""
    else:
        sys.stderr.write(
            "usage: shsurface.py [--exec|--exec-remote|--mask|--segments|--argv"
            "|--argv-nested|--argv-literal|--unresolved]\n"
        )
        return 2
    sys.stdout.buffer.write(out.encode("utf-8", "surrogateescape"))
    return 0


if __name__ == "__main__":
    import sys

    sys.exit(main(sys.argv))
