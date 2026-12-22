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
# One command, no shell syntax: nothing chained, piped, substituted or redirected.
case "$cmd" in *';'*|*'|'*|*'&'*|*'$'*|*'`'*|*'>'*|*'<'*|*'\n'*|*'\\'*) refuse ;; esac
# Brace expansion would make words the checks below never see; quotes and tabs would hide them.
case "$cmd" in *'{'*,*'}'*|*'{'*..*'}'*) refuse ;; esac
words=$(printf '%s' "$cmd" | tr -d "\"'" | tr '\t' ' ')
printf '%s' "$cmd" | grep -Eq '^(gh (pr (view|list|checks|diff)|issue (view|list)|run (view|list))|git (log|show|diff|status|branch|rev-parse|ls-files))( |$)' || refuse
# Flags that write, run or reach elsewhere.
printf '%s' " $words " | grep -Eq ' (-c|-o|-X|-f|-F|-D|-d|-m|-M|-w|--output(=[^ ]*)?|--exec(=[^ ]*)?|--web|--method(=[^ ]*)?|--field|--raw-field|--delete|--move|--copy|--set-upstream-to(=[^ ]*)?|--edit-description|--ext-diff|--textconv) ' && refuse
# The same ones abbreviated, as git accepts them, and a value stuck to -o.
printf '%s' " $words " | grep -Eq ' (-o[^ ]+|--(ou|ext-|textc|exe|we)[a-z-]*(=[^ ]*)?) ' && refuse
# \`git branch\` only lists: a name after it would make a branch.
printf '%s' "$words" | grep -q '^git branch' && { printf '%s' "$words" | grep -Eq '^git branch( +(-a|-r|-v|-vv|--all|--remotes|--list|--show-current|--verbose|--merged|--no-merged))* *$' || refuse; }
printf '%s' "$words" | grep -Eq '(^| )(--hostname|--repo|-R)' && { printf '%s' "$words" | grep -Eq '(--hostname[ =]github\.com|(--repo|-R)[ =](https://github\.com/)?[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)( |$)' || refuse; }
exit 0
