#!/bin/sh
# Look around's guard (a Claude Code PreToolUse hook for Bash): the run may only read. It lets
# through read-only gh commands, one plain command each, and refuses everything else (git too: the
# look runs in the bot's own home, which is no repository, and git has many ways to write) with the words the run is told to expect. Exit 2 refuses; exit 0 allows.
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
# Brace expansion would make words the checks below never see.
case "$cmd" in *'{'*,*'}'*|*'{'*..*'}'*) refuse ;; esac
# The shell expands after these checks (a file name can become a flag): outside quotes, only characters
# that stay as they are written. Quoted text ('*.js', "review-requested:@me") is left alone by it.
bare=$(printf '%s' "$cmd" | sed -E "s/'[^']*'|\"[^\"]*\"/Q/g")
printf '%s' "$bare" | LC_ALL=C grep -q '[^A-Za-z0-9 _./:=@,+%-]' && refuse
# (zsh reads =name as the path of the program.)
case " $bare" in *' ='*) refuse ;; esac
words=$(printf '%s' "$cmd" | tr -d "\"'")
printf '%s' "$cmd" | grep -Eq '^gh (pr (view|list|checks|diff)|issue (view|list)|run (view|list))( |$)' || refuse
# Flags that write, open a browser, go on for ever or reach elsewhere.
printf '%s' " $words " | grep -Eq ' (-c|-o|-X|-f|-F|-D|-d|-m|-M|-i[^ ]*|--(output|web|watch|interval|fail-fast|method|field|raw-field|allow-escape-sequences)(=[^ ]*)?) ' && refuse
# -w opens a browser and -R names another repository, also inside a cluster like -cw.
printf '%s' " $words " | grep -Eq ' -([A-Za-z]+[Rw]|w|R[^ ])[^ ]* ' && refuse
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
