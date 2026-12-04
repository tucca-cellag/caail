#!/usr/bin/env bash
# shellcheck shell=bash
#
# Shell front end for scripts/lib/shsurface.py, the ONE bash-surface classifier
# every PreToolUse guard in hooks/ shares. Source it, then ask for the view you
# need. See shsurface.py for what the views mean and why the classifier exists.
#
# THE CONTRACT IS FAIL-OPEN, AND IT IS ABSOLUTE.
#   Every helper here returns 0 and prints SOMETHING usable. If python3 is
#   absent, the library file has been moved, the classifier throws, the
#   classifier exits 0 having printed nothing (emptied, or cut before its
#   `__main__` block: ClaudeDotFiles #352), or the command is unparseable, the caller gets its
#   input back UNCHANGED, which is exactly the string the guards judged before
#   they adopted this. A guard then degrades to its old accuracy; it does not
#   crash, and it does not stop guarding. A classifier that could brick `bash`
#   would be a worse bug than every false denial it prevents.
#
# THE LATENCY BUDGET IS REAL. These run on every Bash tool call. One python3
# fork is ~25 ms, so a caller must put its cheap string tripwire FIRST and ask
# for a view only once the command already looks interesting. Never call two
# helpers on one command: ask for the single view you need.
#
# bash 3.2 (what macOS ships) is the target. No associative arrays, no ${x,},
# no `coproc`, no `|&`, no `;;&`.

# Where the classifier lives. Resolved relative to THIS file so a worktree or a
# CI checkout finds its own copy, with $HOME as the fallback for the case where
# the caller was reached through a symlink. Overridable so a suite can point at
# a copy under test.
SHSURFACE_NL='
'

#
# String manipulation, not `$(cd ... && pwd)`. Sourcing happens on EVERY Bash
# tool call in every session, and those two subshells measured ~10 ms of the
# ~20 ms it took to source this file at all: more than the classifier itself
# costs on a plain command.
if [ -z "${SHSURFACE_PY:-}" ]; then
  case "${BASH_SOURCE[0]}" in
    */*) SHSURFACE_PY="${BASH_SOURCE[0]%/*}/shsurface.py" ;;
    *) SHSURFACE_PY="shsurface.py" ;;
  esac
  [ -r "$SHSURFACE_PY" ] || SHSURFACE_PY="$HOME/.claude/scripts/lib/shsurface.py"
fi

# _shsurface_ran <command> <view>: status 0 when <view> is the classifier's
# real answer for <command>, and not the silence of one that never ran (ClaudeDotFiles #352).
#
# Exit 0 is not that proof. An emptied shsurface.py, or one cut before its
# `if __name__ == "__main__":` block, is valid python that never calls main(),
# so it exits 0 having printed nothing. That empty view must never reach the
# guards, which would judge an empty command and let it through.
#
# A view with text in it came from a classifier that ran. An empty one is
# ambiguous, because --segments and --argv are legitimately empty for a
# comment-only command, so it is settled by asking for --mask. That view maps
# every character to one character and keeps newlines as newlines, so it is
# empty only for a command made of nothing but newlines, which has nothing to
# judge either way. Empty, not an exact length match: bash counts ${#x} in the
# locale's characters, so under LC_ALL=C a multibyte character in a quoted
# span (one blank in the mask) makes the lengths differ, and a working
# classifier would read as a broken one.
#
# The second fork happens only for an empty view of a command with text in it:
# a comment-only command when the classifier works, every such call when it
# does not, which is the degraded state anyway.
_shsurface_ran() {
  [ -n "$2" ] && return 0
  [ -n "${1//$SHSURFACE_NL/}" ] || return 0
  [ -n "$(printf '%s' "$1" | python3 "$SHSURFACE_PY" --mask 2>/dev/null)" ]
}

# shsurface_view <--exec|--mask|--segments> <command-string>
shsurface_view() {
  local mode="$1" src="$2" out
  # FAST PATH, and it is the common one: no fork at all. Code can only differ
  # from data where one of these characters appears, so a command carrying none
  # of them IS its own executed surface, its own mask and its own single
  # segment. `git status --short` and `npm run build` take this path; anything
  # quoted, continued, commented, grouped, substituted or heredoc'd does not.
  # Worth the eight lines: it takes ~21 ms of python startup off every plain
  # command in every session, on a hook that runs on every Bash tool call.
  # Two shapes need no such character to change the views (#113), so they
  # fork too: eval runs its arguments as a command string, so
  # `eval git push --force` reads that push as a segment of its own; and a
  # shell named as a word runs the word after its -c, so `bash -c reboot` does.
  # fish and csh count (#481), and fish also takes a string after -C, after
  # --command and --init-command, and after any prefix of those, so an option
  # holding a C, or any long one, counts as well as one holding a c. The
  # second test is wider than the classifier's (any such option after a
  # space, beside a shell's name), which only costs a fork. A CR counts as a
  # space here, since the classifier also reads words split at one.
  local fast=1
  case $src in
    *[\'\"\`\\\#\<\;\|\&\(\)\$]* | *"$SHSURFACE_NL"* | *eval*) fast=0 ;;
  esac
  if [ "$fast" = 1 ]; then
    case " $src" in
      *[[:space:]/]bash[[:space:]]* | *[[:space:]/]sh[[:space:]]* | \
        *[[:space:]/]zsh[[:space:]]* | *[[:space:]/]ksh[[:space:]]* | \
        *[[:space:]/]dash[[:space:]]* | *[[:space:]/]ash[[:space:]]* | \
        *[[:space:]/]fish[[:space:]]* | *[[:space:]/]csh[[:space:]]* | \
        *[[:space:]/]tcsh[[:space:]]*)
        case $src in *[[:space:]]-*[cC]* | *[[:space:]]--*) fast=0 ;; esac
        ;;
    esac
  fi
  if [ "$fast" = 1 ]; then
    # The segment view trims, so the fast path has to trim too, or a caller
    # gets a leading space here and not there.
    if [ "$mode" = "--segments" ]; then
      src="${src#"${src%%[![:space:]]*}"}"
      src="${src%"${src##*[![:space:]]}"}"
    fi
    printf '%s' "$src"
    return 0
  fi
  [ -r "$SHSURFACE_PY" ] || {
    printf '%s' "$src"
    return 0
  }
  command -v python3 >/dev/null 2>&1 || {
    printf '%s' "$src"
    return 0
  }
  if out=$(printf '%s' "$src" | python3 "$SHSURFACE_PY" "$mode" 2>/dev/null) \
    && _shsurface_ran "$src" "$out"; then
    printf '%s' "$out"
  else
    printf '%s' "$src"
  fi
  return 0
}

# Command-position view, byte-for-byte the same length as the input: an offset
# taken here indexes the ORIGINAL string. Quoted spans, comments and inert
# heredoc bodies become spaces; newlines are preserved.
shsurface_mask() { shsurface_view --mask "$1"; }

# The executed surface: shsurface_mask plus backslash-newline joining, so an
# argument on a continued line sits beside its subcommand, and each command
# string handed to a shell (`bash -c "..."`, eval, `echo ... | bash`) read as
# code on lines of its own after it (#113). Not length-preserving. The mask
# above keeps that quoted text blanked, since it must keep the input's length.
shsurface_exec() { shsurface_view --exec "$1"; }

# The remote executed surface, opt-in (ClaudeDotFiles #456), for a guard that
# judges where output lands: shsurface_exec, with every string the nested view
# reads as code read as code (ssh's, a variable's, a body fed to fish), and
# ssh's whole command string, its words joined as ssh joins them. What ssh runs
# prints back here. No other view changes with it.
#
# No fast path: callers ask for this only after a cheap tripwire has fired.
# Fail-open keeps the contract above: with no classifier, or one that printed
# nothing, the command comes back unchanged.
shsurface_exec_remote() {
  local src="$1" out
  if [ -r "$SHSURFACE_PY" ] && command -v python3 >/dev/null 2>&1 \
    && out=$(printf '%s' "$src" | python3 "$SHSURFACE_PY" --exec-remote 2>/dev/null) \
    && _shsurface_ran "$src" "$out"; then
    printf '%s' "$out"
  else
    printf '%s' "$src"
  fi
  return 0
}

# Zero or more reason slugs, one per line, naming what this command does that
# CANNOT be resolved from the string: `expansion`, `process-substitution`,
# `brace-expansion`, `xargs`, `ambiguous-script`, `fish-read-as-bash`,
# `csh-read-as-bash`, `tcsh-read-as-bash`, `shell-fed-non-literal`.
# Empty means everything the shell will run is visible in the views above.
# Opt-in: no guard reads it yet.
#
# THE FAIL-OPEN DIRECTION IS INVERTED HERE, and getting it backwards would be
# the worst bug in this file. Every helper above hands back its INPUT when the
# classifier is unavailable, so a guard degrades to its old accuracy. Doing that
# here would report every command as unresolvable, and a guard that had opted in
# would start denying everything the moment python3 went missing. So this one
# fails to EMPTY: no classifier means nothing is KNOWN to be unresolvable.
#
# The fast path answers empty without forking for a command carrying none of
# the shell metacharacters: it has no expansion, no process substitution and no
# pipe. Except xargs, which builds a command line from its stdin with none, a
# brace, which may be a brace expansion: `{git,push,--force}` runs a push, and
# a shell named beside an option that may hand it a string, whose cluster bash
# and zsh may read differently: `zsh -coerrexit reboot true`
# (ambiguous-script), or whose grammar is not bash's: `fish -c reboot`
# (fish-read-as-bash). That last test is the view fast path's, wider than the
# classifier's, which costs only a fork.
shsurface_unresolved() {
  local src="$1" out
  case $src in
    *[\'\"\`\\\#\<\;\|\&\(\)\$]*) : ;;
    *"$SHSURFACE_NL"*) : ;;
    *xargs* | *'{'*) : ;;
    *[[:space:]]-*[cC]* | *[[:space:]]--*)
      case " $src" in
        *[[:space:]/]bash[[:space:]]* | *[[:space:]/]sh[[:space:]]* | \
          *[[:space:]/]zsh[[:space:]]* | *[[:space:]/]ksh[[:space:]]* | \
          *[[:space:]/]dash[[:space:]]* | *[[:space:]/]ash[[:space:]]* | \
          *[[:space:]/]fish[[:space:]]* | *[[:space:]/]csh[[:space:]]* | \
          *[[:space:]/]tcsh[[:space:]]*) : ;;
        *) return 0 ;;
      esac
      ;;
    *) return 0 ;;
  esac
  [ -r "$SHSURFACE_PY" ] || return 0
  command -v python3 >/dev/null 2>&1 || return 0
  if out=$(printf '%s' "$src" | python3 "$SHSURFACE_PY" --unresolved 2>/dev/null); then
    printf '%s' "$out"
  fi
  return 0
}

# One shell segment per line, split at code-level `; | & ( )` and at newlines.
# Quoted text is kept verbatim, because a caller asking which ref a push names
# has to read `main` out of `git push origin "main"`. Each command string a
# segment hands to a shell follows it as segments of its own (#113), so
# `bash -c "git push --force"` puts that push in command position.
shsurface_segments() { shsurface_view --segments "$1"; }

# Argument vectors: each executed segment as its dequoted words, words joined
# by US (\037) and each segment terminated by RS (\036). For a guard that must
# read an argument's VALUE (the file `git commit -F` names, the ref a push
# sends), which a mask cannot give it: the mask blanks exactly the quoted text
# such a value lives in. Each command string a segment hands to a shell follows
# it as vectors of its own, as in shsurface_segments.
#
# No fast path: callers ask for this only after a cheap tripwire has fired.
# Fail-open keeps the contract above: with no classifier, or one that printed
# nothing, the whole command comes back as ONE segment of ONE word, which names
# no subcommand, so a guard reading argv finds nothing to judge and degrades
# instead of misfiring.
shsurface_argv() {
  local src="$1" out
  if [ -r "$SHSURFACE_PY" ] && command -v python3 >/dev/null 2>&1 \
    && out=$(printf '%s' "$src" | python3 "$SHSURFACE_PY" --argv 2>/dev/null) \
    && _shsurface_ran "$src" "$out"; then
    printf '%s' "$out"
  else
    printf '%s\036' "$src"
  fi
  return 0
}

# The nested view, opt-in (ClaudeDotFiles #376): shsurface_argv's vectors, each
# led by the index of its command word (past the prefixes and assignments
# before it) as its first field, and followed by the vectors of every command
# string it hands to a shell, as deep as they nest. The same finder as
# shsurface_argv's (#113), with wider answers: ssh counts as a shell, so its
# command strings are code here; so is a heredoc, here-string or pipeline fed
# to ssh, fish or csh (their -c strings are code in every view, #481); so are
# the strings after a variable in command position, which may hold a shell;
# and a shell or ssh after a wrapper's options feeds its stdin.
#
# Fail-open keeps the contract above: with no classifier, or one that printed
# nothing, the whole command comes back as one segment of one word, led by -1,
# which is no command index.
shsurface_argv_nested() {
  local src="$1" out
  if [ -r "$SHSURFACE_PY" ] && command -v python3 >/dev/null 2>&1 \
    && out=$(printf '%s' "$src" | python3 "$SHSURFACE_PY" --argv-nested 2>/dev/null) \
    && _shsurface_ran "$src" "$out"; then
    printf '%s' "$out"
  else
    printf -- '-1\037%s\036' "$src"
  fi
  return 0
}

# The command's normalised text (quote delimiters, quoting backslashes and
# backslash-newlines removed, heredoc bodies and comments kept), a GS (\035),
# then argument vectors as shsurface_argv gives them, each segment led by a
# REASON field: empty when its words are the ones bash will pass, otherwise why
# they may not be. Additive and opt-in, for a guard that must read a value and
# not guess it. argv_literal in shsurface.py lists the reasons, and the places
# it reads a segment as bash does where shsurface_argv does not. Each command
# string handed to a shell follows its segment, as shsurface_argv's do, and in
# the text it is read again in place of its word (ClaudeDotFiles #456).
#
# Fail-open keeps the contract above, in a shape a caller can tell apart: with
# no classifier, or one that printed nothing, the text is empty and the whole
# command comes back as ONE segment whose reason is `unavailable`, its US and
# RS bytes replaced with `?`. A guard that needs literal words can then
# refuse, and name the cause.
shsurface_argv_literal() {
  local src="$1" out rs=$'\036' us=$'\037'
  if [ -r "$SHSURFACE_PY" ] && command -v python3 >/dev/null 2>&1 \
    && out=$(printf '%s' "$src" | python3 "$SHSURFACE_PY" --argv-literal 2>/dev/null) \
    && _shsurface_ran "$src" "$out"; then
    printf '%s' "$out"
  else
    src=${src//$rs/?}
    src=${src//$us/?}
    printf '\035unavailable\037%s\036' "$src"
  fi
  return 0
}
