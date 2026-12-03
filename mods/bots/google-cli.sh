#!/bin/sh
# Google for this bot: Gmail, Calendar, Drive, Docs, Sheets and Contacts, as its owner's Google account.
# Made by Herdr Bots (google.js writes this file into the bot's skills/google folder; do not edit it, it is rewritten).
# Needs only sh, curl, sed, awk and base64. The owner's sign-in is kept outside this folder; a token is renewed here when it ends.
#
#   sh google.sh [--account EMAIL] <service> <command> ...      sh google.sh help
umask 077
STORE="@STORE@"
ALLOWED="@ALLOWED@"
DEFAULT="@DEFAULT@"

die() { printf '%s\n' "$*" >&2; exit 1; }
field() { sed -n "s/^$2=//p" "$1" | head -n 1; }
setfield() { { grep -v "^$2=" "$1" 2>/dev/null; printf '%s=%s\n' "$2" "$3"; } > "$1.tmp" && mv "$1.tmp" "$1"; }
fname() { printf %s "$1" | sed 's/[^A-Za-z0-9._+-]/_/g'; }
jstr() { printf %s "$1" | awk 'BEGIN{ORS=""} {gsub(/\\/,"\\\\"); gsub(/"/,"\\\""); gsub(/\t/,"\\t"); gsub(/\r/,""); if (NR>1) printf "\\n"; print}'; }
b64d() { d=$(printf %s "$1" | tr '_-' '/+'); case $((${#d} % 4)) in 2) d="$d==";; 3) d="$d=";; esac; printf %s "$d" | base64 -d 2>/dev/null || printf %s "$d" | base64 -D 2>/dev/null; }
b64u() { base64 | tr -d '\n=' | tr '+/' '-_'; }
# Secrets go to curl as a config on stdin (-K -), never on its command line where ps shows them.
cq() { printf %s "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
bearer() { printf 'header = "Authorization: Bearer %s"\n' "$(cq "$1")"; }

ACCOUNT=""
if [ "$1" = "--account" ]; then ACCOUNT="$2"; shift 2; fi
[ -n "$ACCOUNT" ] || ACCOUNT="$DEFAULT"
[ -n "$ACCOUNT" ] || die "No Google account is chosen for this bot. Ask your owner to pick one in Herdr (the bot's Tools, Google)."
if [ "$ALLOWED" != "*" ]; then
  case " $ALLOWED " in *" $ACCOUNT "*) ;; *) die "You can't use $ACCOUNT. Your Google accounts: ${ALLOWED:-none}. Ask your owner to add it in Herdr.";; esac
fi
FILE="$STORE/$(fname "$ACCOUNT").env"

token() {
  [ -f "$FILE" ] || die "$ACCOUNT isn't connected on this computer. Ask your owner to connect it in Herdr."
  now=$(date +%s); exp=$(field "$FILE" expires); acc=$(field "$FILE" access)
  if [ -n "$acc" ] && [ "${exp:-0}" -gt $((now + 120)) ]; then printf %s "$acc"; return 0; fi
  ref=$(field "$FILE" refresh)
  [ -n "$ref" ] || die "Google access for $ACCOUNT ended. Ask your owner to reconnect it in Herdr."
  out=$(printf 'data-urlencode = "refresh_token=%s"\ndata-urlencode = "client_id=%s"\ndata-urlencode = "client_secret=%s"\n' "$(cq "$ref")" "$(cq "$(field "$FILE" client_id)")" "$(cq "$(field "$FILE" client_secret)")" \
    | curl -sS -m 30 -K - https://oauth2.googleapis.com/token -d grant_type=refresh_token)
  acc=$(printf %s "$out" | sed -n 's/.*"access_token": *"\([^"]*\)".*/\1/p' | head -n 1)
  if [ -z "$acc" ]; then
    e=$(printf %s "$out" | sed -n 's/.*"error": *"\([^"]*\)".*/\1/p' | head -n 1)
    case "$e" in invalid_grant|invalid_client|unauthorized_client|deleted_client) die "Google access for $ACCOUNT ended ($e). Ask your owner to reconnect it in Herdr.";; esac
    die "Couldn't reach Google to renew $ACCOUNT's sign-in. Try again in a moment."
  fi
  ei=$(printf %s "$out" | sed -n 's/.*"expires_in": *\([0-9]*\).*/\1/p' | head -n 1)
  setfield "$FILE" access "$acc"; setfield "$FILE" expires $((now + ${ei:-3600}))
  printf %s "$acc"
}
# get URL [--data-urlencode k=v ...]    send METHOD URL [JSON]
get() { t=$(token) || exit 1; u=$1; shift; bearer "$t" | curl -sS -m 60 -K - -G "$u" "$@"; echo; }
send() { t=$(token) || exit 1; if [ -n "$3" ]; then bearer "$t" | curl -sS -m 60 -K - -X "$1" "$2" -H "Content-Type: application/json" -d "$3"; else bearer "$t" | curl -sS -m 60 -K - -X "$1" "$2" -H "Content-Length: 0"; fi; echo; }
# opt NAME DEFAULT args...: the value after --NAME in the remaining words
opt() { n=$1; d=$2; shift 2; while [ $# -gt 0 ]; do if [ "$1" = "--$n" ]; then printf %s "$2"; return; fi; shift; done; printf %s "$d"; }

GM="https://gmail.googleapis.com/gmail/v1/users/me"
CAL="https://www.googleapis.com/calendar/v3"
DRV="https://www.googleapis.com/drive/v3"

svc=$1; cmd=$2
[ $# -ge 2 ] && shift 2
case "$svc" in
help|"") cat <<'HELP'
sh google.sh [--account EMAIL] <service> <command> ...
  accounts                                 the Google accounts you may use
  gmail search QUERY [MAX]                 Gmail search syntax; prints each message's From, Subject, Date and snippet
  gmail read ID                            one message: headers and its text
  gmail draft TO SUBJECT BODY              saves a draft (add --thread ID to reply in a thread)
  gmail send TO SUBJECT BODY               sends mail: only when your owner told you to
  gmail labels | archive ID | trash ID | modify ID --add LABEL --remove LABEL
  calendar calendars                       the calendars
  calendar events [--calendar ID] [--from ISO] [--to ISO] [--max N]
  calendar create --summary S --start ISO --end ISO [--calendar ID] [--description D] [--attendees a@x,b@y]
  calendar delete EVENT_ID [--calendar ID]
  drive search TEXT [MAX] | list [FOLDER_ID] | info ID | read ID   (read: Docs, Sheets and Slides as text, other files as they are)
  docs read ID | append ID TEXT
  sheets read ID RANGE | write ID RANGE JSON_ROWS | append ID RANGE JSON_ROWS      (JSON_ROWS: [["a","b"],["c","d"]])
  contacts search NAME                     people by name: contacts, people you emailed, the company directory
  api METHOD URL [JSON]                    any Google API call with your token
Times are RFC 3339 with an offset (2025-03-01T09:00:00-05:00). Output is Google's JSON.
HELP
;;
accounts) printf '%s\n' "${ALLOWED:-}"; printf 'default: %s\n' "$DEFAULT";;
api) send "$cmd" "$1" "$2";;
gmail) case "$cmd" in
  search) ids=$(get "$GM/messages" --data-urlencode "q=$1" --data-urlencode "maxResults=${2:-10}" | sed -n 's/.*"id": *"\([^"]*\)".*/\1/p')
    [ -n "$ids" ] || { echo "No messages."; exit 0; }
    for id in $ids; do get "$GM/messages/$id" --data-urlencode format=metadata --data-urlencode metadataHeaders=From --data-urlencode metadataHeaders=Subject --data-urlencode metadataHeaders=Date | tr '\n' ' ' | sed 's/  */ /g'; echo; done;;
  read) body=$(get "$GM/messages/$1" --data-urlencode format=full); printf '%s\n' "$body" | grep -E '"(name|value)":|"snippet"|"mimeType"' | tr '\n' ' ' | sed 's/  */ /g'; echo
    printf '%s\n' "$body" | sed -n 's/.*"data": *"\([^"]*\)".*/\1/p' | while read -r part; do b64d "$part"; echo; done;;
  draft|send) to=$1; subj=$2; text=$3; thread=$(opt thread "" "$@")
    enc="=?UTF-8?B?$(printf %s "$subj" | base64 | tr -d '\n')?="
    raw=$(printf 'To: %s\r\nSubject: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n%s' "$to" "$enc" "$(printf %s "$text" | base64)" | b64u)
    msg="{\"raw\":\"$raw\"${thread:+,\"threadId\":\"$thread\"}}"
    if [ "$cmd" = send ]; then send POST "$GM/messages/send" "$msg"; else send POST "$GM/drafts" "{\"message\":$msg}"; fi;;
  labels) get "$GM/labels";;
  archive) send POST "$GM/messages/$1/modify" '{"removeLabelIds":["INBOX"]}';;
  trash) send POST "$GM/messages/$1/trash";;
  modify) id=$1; shift; add=$(opt add "" "$@"); rem=$(opt remove "" "$@")
    send POST "$GM/messages/$id/modify" "{\"addLabelIds\":[${add:+\"$add\"}],\"removeLabelIds\":[${rem:+\"$rem\"}]}";;
  *) die "gmail: search, read, draft, send, labels, archive, trash, modify. Try: sh google.sh help";;
  esac;;
calendar) case "$cmd" in
  calendars) get "$CAL/users/me/calendarList";;
  events) c=$(opt calendar primary "$@"); from=$(opt from "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$@")
    if [ -n "$(opt to "" "$@")" ]; then to=$(opt to "" "$@"); get "$CAL/calendars/$(printf %s "$c" | sed 's/@/%40/g')/events" --data-urlencode "timeMin=$from" --data-urlencode "timeMax=$to" --data-urlencode singleEvents=true --data-urlencode orderBy=startTime --data-urlencode "maxResults=$(opt max 25 "$@")"
    else get "$CAL/calendars/$(printf %s "$c" | sed 's/@/%40/g')/events" --data-urlencode "timeMin=$from" --data-urlencode singleEvents=true --data-urlencode orderBy=startTime --data-urlencode "maxResults=$(opt max 25 "$@")"; fi;;
  create) c=$(opt calendar primary "$@"); att=""
    for a in $(opt attendees "" "$@" | tr ',' ' '); do att="$att${att:+,}{\"email\":\"$a\"}"; done
    send POST "$CAL/calendars/$(printf %s "$c" | sed 's/@/%40/g')/events?sendUpdates=all" "{\"summary\":\"$(jstr "$(opt summary "" "$@")")\",\"description\":\"$(jstr "$(opt description "" "$@")")\",\"start\":{\"dateTime\":\"$(opt start "" "$@")\"},\"end\":{\"dateTime\":\"$(opt end "" "$@")\"},\"attendees\":[$att]}";;
  delete) c=$(opt calendar primary "$@"); send DELETE "$CAL/calendars/$(printf %s "$c" | sed 's/@/%40/g')/events/$1?sendUpdates=all";;
  *) die "calendar: calendars, events, create, delete. Try: sh google.sh help";;
  esac;;
drive) case "$cmd" in
  search) q=$(printf %s "$1" | sed "s/\\\\/\\\\\\\\/g; s/'/\\\\'/g"); get "$DRV/files" --data-urlencode "q=fullText contains '$q' and trashed = false" --data-urlencode "pageSize=${2:-20}" --data-urlencode "fields=files(id,name,mimeType,modifiedTime,webViewLink)";;
  list) get "$DRV/files" --data-urlencode "q='${1:-root}' in parents and trashed = false" --data-urlencode "pageSize=50" --data-urlencode "fields=files(id,name,mimeType,modifiedTime,webViewLink)";;
  info) get "$DRV/files/$1" --data-urlencode "fields=id,name,mimeType,modifiedTime,owners,webViewLink,size";;
  read) mt=$(get "$DRV/files/$1" --data-urlencode "fields=mimeType" | sed -n 's/.*"mimeType": *"\([^"]*\)".*/\1/p')
    case "$mt" in application/vnd.google-apps.document|application/vnd.google-apps.presentation) get "$DRV/files/$1/export" --data-urlencode "mimeType=text/plain";;
      application/vnd.google-apps.spreadsheet) get "$DRV/files/$1/export" --data-urlencode "mimeType=text/csv";;
      *) get "$DRV/files/$1" --data-urlencode alt=media;; esac;;
  *) die "drive: search, list, info, read. Try: sh google.sh help";;
  esac;;
docs) case "$cmd" in
  read) get "$DRV/files/$1/export" --data-urlencode "mimeType=text/plain";;
  append) send POST "https://docs.googleapis.com/v1/documents/$1:batchUpdate" "{\"requests\":[{\"insertText\":{\"endOfSegmentLocation\":{},\"text\":\"$(jstr "$2")\"}}]}";;
  *) die "docs: read, append. Try: sh google.sh help";;
  esac;;
sheets) SH="https://sheets.googleapis.com/v4/spreadsheets/$1/values/$(printf %s "$2" | sed 's/ /%20/g; s/!/%21/g')"
  case "$cmd" in
  read) get "$SH";;
  write) send PUT "$SH?valueInputOption=USER_ENTERED" "{\"values\":$3}";;
  append) send POST "$SH:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS" "{\"values\":$3}";;
  *) die "sheets: read, write, append. Try: sh google.sh help";;
  esac;;
contacts) case "$cmd" in
  search) P="https://people.googleapis.com/v1"
    get "$P/people:searchContacts" --data-urlencode "query=$1" --data-urlencode "readMask=names,emailAddresses,phoneNumbers"
    get "$P/otherContacts:search" --data-urlencode "query=$1" --data-urlencode "readMask=names,emailAddresses"
    get "$P/people:searchDirectoryPeople" --data-urlencode "query=$1" --data-urlencode "readMask=names,emailAddresses" --data-urlencode "sources=DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE";;
  *) die "contacts: search. Try: sh google.sh help";;
  esac;;
*) die "Unknown service $svc. Try: sh google.sh help";;
esac
