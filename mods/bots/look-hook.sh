#!/bin/sh
# Look around's guard (a Claude Code PreToolUse hook for Bash): the run may only read. It lets
# through the read-only gh and git commands Orca allows, as one plain command each, and refuses
# everything else with the words the run is told to expect. Exit 2 refuses; exit 0 allows.
# The tools below, also when whoever runs this has a PATH without them (Git for Windows).
PATH="/usr/bin:/bin:$PATH"
input=$(cat)
cmd=$(printf '%s' "$input" | tr '\n' ' ' | sed -nE 's/.*"command"[[:space:]]*:[[:space:]]*"(([^"\\]|\\.)*)".*/\1/p' | sed 's/\\"/"/g')
refuse() { echo "Looking around can only read. Suggest this as a next step instead." >&2; exit 2; }
[ -n "$cmd" ] || refuse
# One command, no shell syntax: nothing chained, piped, substituted, redirected or commented out
# (a comment would show the checks words the command never gets).
# No backslash at all: what is left of the JSON's escapes (\t, \r, \u0009) is one, and hides a space.
case "$cmd" in *';'*|*'|'*|*'&'*|*'$'*|*'`'*|*'>'*|*'<'*|*'#'*|*'\'*) refuse ;; esac
printf '%s' "$cmd" | LC_ALL=C grep -q '[[:cntrl:]]' && refuse
# Brace expansion would make words the checks below never see; quotes and tabs would hide them.
case "$cmd" in *'{'*,*'}'*|*'{'*..*'}'*) refuse ;; esac
words=$(printf '%s' "$cmd" | tr -d "\"'")
printf '%s' "$cmd" | grep -Eq '^(gh (pr (view|list|checks|diff)|issue (view|list)|run (view|list))|git (log|show|diff|status|branch|rev-parse|ls-files))( |$)' || refuse
# Flags that write, run or reach elsewhere.
printf '%s' " $words " | grep -Eq ' (-c|-o|-X|-f|-F|-D|-d|-m|-M|--output(=[^ ]*)?|--exec(=[^ ]*)?|--web|--method(=[^ ]*)?|--field|--raw-field|--delete|--move|--copy|--set-upstream-to(=[^ ]*)?|--edit-description|--ext-diff|--textconv) ' && refuse
# The same ones abbreviated, as git accepts them, and a value stuck to -o.
printf '%s' " $words " | grep -Eq ' (-o[^ ]+|--(ou|ext-|textc|exe|we)[a-z-]*(=[^ ]*)?) ' && refuse
# `git branch` only lists: a name after it would make a branch.
printf '%s' "$words" | grep -q '^git branch' && { printf '%s' "$words" | grep -Eq '^git branch( +(-a|-r|-v|-vv|--all|--remotes|--list|--show-current|--verbose|--merged|--no-merged))* *$' || refuse; }
# gh: -w opens a browser and -R names another repository, also inside a cluster like -cw.
case "$words" in gh\ *) printf '%s' " $words " | grep -Eq ' -([A-Za-z]+[Rw]|w|R[^ ])[^ ]* ' && refuse ;; esac
# `git diff` reads any file on disk with --no-index, or by itself for a path outside the project: no
# absolute path, none that leads up, no pattern the shell could turn into "..".
case "$words" in git\ *)
  printf '%s' " $words " | grep -Eq ' --no-in[a-z-]*(=[^ ]*)? ' && refuse
  set -f
  for w in $words; do case "$w" in /*|'~'*|[A-Za-z]:*|..|../*|*/..|*/../*|.[*?[]*|*/.[*?[]*) refuse ;; esac; done ;;
esac
# Every repository and host named, and every URL, is github.com's.
repo='^((https://)?github\.com/)?[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
set -f
want=
for w in $words; do
  case "$want" in
    repo) printf '%s' "$w" | grep -Eq "$repo" || refuse; want=; continue ;;
    host) [ "$w" = github.com ] || refuse; want=; continue ;;
  esac
  case "$w" in
    -R|--repo) want=repo ;;
    --hostname) want=host ;;
    --repo=*) printf '%s' "${w#--repo=}" | grep -Eq "$repo" || refuse ;;
    --hostname=*) [ "${w#--hostname=}" = github.com ] || refuse ;;
    https://github.com/*) ;;
    *://*|//*) refuse ;;
  esac
done
[ -z "$want" ] || refuse
exit 0
