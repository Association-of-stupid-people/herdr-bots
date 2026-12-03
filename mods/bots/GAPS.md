# Herdr Bots vs Orca Bots: feature by feature

Orca's source checked: `stablyai/orca` at `25b645b1` (2026-12-03): `src/renderer/src/components/bots/**`,
`components/native-chat/**`, `components/automations/**`, `components/settings/bots/**`, `src/main/bots/**`,
`src/shared/bots/**`, `src/shared/native-chat/**`.

The rule: everything in Orca's Bots that runs on the owner's own computer is in this mod and follows Orca's
labels, layout and behaviour. A gap may stay only when it needs Orca's hosted server (or another device paired
through it), or when a Herdr mod cannot do it; each such row says why.

Status:
- **Same**: built as in Orca.
- **Same, adapted**: built, with a difference forced by Herdr (said in Notes).
- **Needs server**: not built; it depends on Orca's cloud or another paired device.
- **Mod limit**: not built; a Herdr mod has no API for it (the API text is quoted).

Herdr's mod API, for the quotes below: `~/.config/herdr-app/AGENTS.md`, `herdr.d.ts`, `gpui-kit.d.ts`.

## 1. Bots in the sidebar

| Orca feature | Status | In the mod | Notes |
|---|---|---|---|
| Bots section: title, fold, Search, Bot options, Collapse/Expand all, "New bot or group" menu | Same | `side.js` `renderSidebar` | |
| New menu: New bot, New group, Browse templates, Import a bot (from a package, a folder, another app) | Same | `main.js` `newMenu` | "From a link…" needs server (share links live on Orca Cloud). |
| Bot row: 32 px picture, name (bold when unread), unread dot, short time, second line, full-height fold strip, tips count | Same | `side.js` `botRow` | |
| Second line priority (paused, asking, needs you, usage limit, doing now, workers, last said, waits, purpose), Up next count | Same | `side.js` `lineOf` | "Runs on {host}" / "Disconnected": needs server (other computers). |
| Picture badges: needs you, usage gauge, paused, muted | Same | `side.js` `face` | |
| Hover card on the row: picture, status, purpose, last message, Needs you list, Review, Open Home | Same, adapted | `side.js` `botRow` (HoverCard) | Orca's close-on-press grace is not reproducible: gpui-kit's HoverCard has no controllable open state. |
| Row menu: Rename, Bot settings…, Pause/Resume, Copy path, Mark read/unread, Mute/Unmute notifications, Delete bot…, with icons and separators | Same | `main.js` `botMenu`, `nav.js` `menu` | The mod adds Hand a space to it…, Move up/down. |
| Inline rename (double-click) | Same | `side.js`, `main.js` | |
| Drag to reorder (Manual sort) | Same, adapted | `main.js` drag handlers | A line shows where it lands and the row dims; no floating copy (no drag-image API). |
| Options: Sort by (Manual, Agent activity, Recent, Name), Hide sleeping bots, Hide paused bots, Hide sleeping workers, headings, filter count badge | Same | `main.js` `optionsMenu` | Host filter: needs server. |
| Search: highlight, purpose snippet, No matches, "{n} paused matches · Show", keys | Same | `side.js`, `main.js` | |
| Folded section: face preview, +N | Same | `side.js` `preview` | |
| Narrow rail of pictures | Same | `side.js` | |
| Empty state "Your AI teammate" | Same | `side.js` | |
| Nested chats under a bot: active highlight, bold unread, time that turns into ⋯, origin icons, status, workers under their chat, "{n} stopped", Show N older / Hide older | Same | `side.js` `chatRow`, `workerRow` | |
| Group rows: face cluster, unread, needs you, latest line, Manage members, Delete group | Same | `side.js` `groupRow` | |
| Command palette: bots and groups (Cmd+J source) | Same, adapted | `palette.js`, `mod.json` | Herdr's palette takes static entries from `mod.json` ("`palette` in `mod.json` adds entries each time the command palette opens"); the mod rewrites them when bots change: New bot, Browse bot templates, New group, Bots, Open {bot}. No purpose snippet or row drawing (entries are titles only). |
| Feature tip "Your AI teammate" (3 pages) | Same | `tips.js` | Shown once when there is no bot. |
| @bot from an ordinary agent's chat | Mod limit | | Herdr terminals are real terminals; a mod cannot add to a terminal's input. |
| Bot badge on a workspace in Spaces | Mod limit | | Spaces is Herdr's own mod; the mod ships clones (`bots-spaces`) only for closing the bot view. |
| Activity inbox bot rows | Mod limit | | Herdr has no Activity inbox; Home's Needs you and the sidebar dots stand in. |

## 2. A bot's chat

| Orca feature | Status | In the mod | Notes |
|---|---|---|---|
| Native chat for each agent: Claude Code, Codex, OpenCode, oh-my-pi, Grok, openclaude, opencode2 | Same | `store.js`, `transcript.js` (readers) | Other installed agents run as their terminal screen, as in Orca's "Answer in terminal" agents. |
| Terminal view of the same chat | Same | panel top bar "Terminal" | |
| User bubble, long-message fold | Same | `transcript.js` | |
| Assistant markdown, code blocks with language and Copy code | Same | `transcript.js` | |
| Hover actions: Copy message, timestamp, Fork from this response, Rewind to here | Same | `transcript.js`, `main.js` `forkChat` | |
| "Worked for {d}" quiet turn fold | Same | `panel.js` | |
| Tool lines: icon, verb pairs, "Tried to …", file chips; tool runs "{n} tool calls" | Same | `transcript.js` | |
| Command output card, diff card, turn diff rollup, task list (TodoWrite), thinking ("Thought for {d}") | Same | `transcript.js` | |
| Subagent run cards | Same | `transcript.js` | |
| Images in messages, gallery; Pasted text attachments | Same | `transcript.js` | |
| Notices: Message not sent, Stopped before it was sent, compaction, Forked from, provider errors | Same | `transcript.js` | |
| Follow only at the bottom, Jump to latest, New marker, Load earlier messages | Same | `panel.js`, `main.js` | |
| Find in chat | Same | `transcript.js` | |
| Message rail | Same | `transcript.js` | |
| Approval card (Approve once, Always, Decline), Answered receipt; question card (several questions); worker approvals dock | Same | `transcript.js`, `main.js` `slow` | Answered by keys sent to the agent's terminal. |
| Context meter ring with hover card | Same | `composer.js`, `transcript.js` | |
| Usage limit card: limit hit, Back at, Continue, Copy error, auto-continue setting | Same | `transcript.js`, `main.js` `continueLimited` | |
| Bot request cards (Asked / Handed to / Not sent to), import cards, memory and item rows, new bot offer card | Same | `transcript.js`, `mail.js` | |
| Paused banner with Resume | Same | `panel.js` | |
| Chat tabs: Home Chat, side chats, close, rename (double-click), right-click menu, + menu (New Home Chat, New {agent} Chat, Session History) | Same | `panel.js` `strip`, `main.js` `plusMenu` | |
| Chat auto-title from the first message; Set Title… | Same | `chats.js` `autoTitle` | |
| Chats tab: search chats and workers, rows with preview, New tag, ⋯, worker fold, older, empty/skeleton/error | Same | `chats.js` `chatsTab` | Full-text search reads Claude session files; other agents match titles and previews. |
| Session History (closed chats, reopen) | Same | `chats.js` `renderHistory` | |
| Fork / copy a chat | Same | `store.js` `forkChat`, `main.js` `forkChat` | Claude: the session copied under a new id (cut at the message). Other agents: a new chat seeded with the transcript. |
| Chat menu: Open, Set Title…, Fork, Copy Session ID, Delete chat (Home has none) | Same | `chats.js` `chatMenuItems` | |
| Selection "Add to chat" quote | Same | `quotes.js`, `chatx.js` | As in Orca, the quote goes into the draft as `> ` text. Only the agent's replies are selectable. |
| Chat right-click menu: Copy, Add to chat, Paste, Find in chat, Hand off to agent, Continue in terminal, Set Title…, Copy Session ID, Close tab | Same | `chatx.js` `chatContextMenu` | |
| Continue in terminal (Resume in CLI), Ctrl/Cmd+Shift+J | Same | `chatx.js` `continueInTerminal` | Opens a Herdr tab with the agent resuming a fork of the session. |
| Hand off to another agent (from the limit card, menu or `/handoff`), "Switched from X to Y" row | Same, adapted | `handoff.js` | A Herdr bot has one agent: the hand-off switches the bot's agent and sends Orca's hand-off text as the first message. |
| Chat appearance: text size, code size, width, contrast; Ctrl/Cmd +/−/0 | Same, adapted | `appearance.js` | "Match terminal interface" and font family are not offered: a mod cannot pick fonts beyond the theme's. Contrast can only soften. |
| Account usage dialog (`/usage`, gauge in the bar) | Same, adapted | `usage.js` | Claude Code and Codex read from their local sign-in files. On macOS Claude keeps the token in the Keychain, which a mod cannot read, so the dialog says so. |
| MCP tray (`/mcp`): servers, states, Sign in, Reconnect, Manage MCP servers | Same, adapted | `mcptray.js` | No per-server on/off switch: Herdr's tool list has no "off" flag, so a tool is removed instead. |
| Side-chat pill, `/side` and `/btw` | Same | `sidechat.js`, `composer.js` | |
| Goal mode: Goal chip, banner, Clear goal, Show full goal | Same, adapted | `goal.js` | The banner reads Claude's goal messages; other agents get the chip and the command. Pause goal is not offered: in Orca it is only for goals Orca runs itself, not an agent's own `/goal`. |

## 3. The composer

| Orca feature | Status | In the mod | Notes |
|---|---|---|---|
| Pills: Image #N (thumbnails, Remove attachment, Not kept / Attach again), @file, Pasted text, skills, bots | Same | `composer.js` | |
| `@` menu: bots (Right arrow for chats), skills, files and folders, Loading files… | Same | `composer.js`, `composer-data.js` | |
| `/` menu: per-agent commands with Orca's descriptions, skills, empty states | Same | `composer-data.js` | |
| Attach file (picker), drop files, paste image (macOS and Windows), long paste | Same | `composer.js`, `create.js` | |
| Drop veil "Drop to attach to this message" | Mod limit | | No drag-over event: AGENTS.md documents only "`.on_drop((event, cx) => …)` on a plain layout element receives external files as `event.paths`". Dropping works. |
| Drafts per chat, kept across restarts | Same | `composer.js` `swapDraft` | |
| Queue: {n} queued, Steer, Edit, Delete, reorder, Interrupt & send, Send now, Clear all, Show full message, +N more; Cmd/Ctrl+Enter alternate with preview; queue/steer default setting | Same | `composer.js`, `composer-data.js` | |
| Esc / Stop, Stopping… | Same | `composer.js` | |
| Up arrow recall | Same | `composer.js` `recall` | |
| Model combobox (search, descriptions), effort, permission mode (Ask, Accept edits, Approve for me, Full access, Plan), More chat controls when narrow | Same | `composer.js` | |
| "New {agent} Chat" (a side chat on another agent) | Same, adapted | `composer.js`, `main.js` `switchAgent` | A Herdr bot has one agent: picking another agent switches the bot (with Orca's confirm). |
| Composer notices | Same | `composer.js` | |
| Dictation | Mod limit | | A mod has no microphone API (nothing in `herdr.d.ts` records audio), so there is no audio to transcribe. |

## 4. Home: items, Needs you, suggestions, workers

| Orca feature | Status | In the mod | Notes |
|---|---|---|---|
| Header: picture with status dot, name, live line (Running {automation}, Idle · next …, tomorrow, narrow form), filter, gear, More menu | Same | `home.js` `side` | |
| Filter: Needs you only, by chat; chips, Remove filter, Clear filters, empty states | Same | `home.js` | |
| Sections: Needs you, In progress, Waiting, Planned, Snoozed, Stale, Closed; headers with hover actions, "N · M new" | Same | `home.js`, `rows.js` | |
| Needs you rows by kind (approval with tool and command, question, sign-in), cap 5 + Show N more, approvals never folded, all-clear line | Same | `items.js`, `rows.js` | Connector sign-in and access-request kinds: needs server. |
| Item rows: glyph/checkbox, #N, title, age, unseen dot, hover Done/Snooze/More, hover card | Same | `rows.js` `itemRow` | |
| Selection pill, Move to…, Waiting note, Stale Cancel all | Same | `home.js`, `main.js` | |
| Snooze: presets, Pick a time with calendar and times, Back | Same | `snooze.js` | |
| Item view: back, stepper, chords, title clamp, status menu, snoozed strip, links, description, fields, deleted state, creation date | Same | `itemview.js` | |
| Activity: comment cards, event sentences, worker started/finished, Waiting-on card, Show earlier, No comments yet. | Same | `itemview.js` | |
| Quick replies: numbered keycaps, Suggested, Other…, keys; several questions with ✓ lines, Change, "{N} of {M} answered", Sending…; held answers kept on disk | Same | `itemview.js` | |
| Comment box: attach, image pills, file pills, long paste, `@` and `/` pickers, Sending… / Not sent. with Retry and Discard, image grid and viewer, Answered card | Same | `pickers.js`, `itemview.js` | |
| Link chips: PR/issue with live state (gh), worker with Stop, automation "Waits for" with Cancel, chat, file, web; +N popover | Same | `itemview.js` | Slack and Linear link kinds: needs server (connectors). |
| Suggestions: fold, counts, source icon, open link, Start, Dismiss, look steps | Same | `rows.js`, `home.js` | Slack/Linear sources: needs server. |
| Workers: rows with elapsed time, progress, hover card, statuses, Stop; PR state | Same | `rows.js` `workerRow`, `work.js` | Workers run on Claude Code. |
| Hand to bot: dialog with New bot…, filter, has-it-now tag, move note | Same, adapted | `hand.js` | Entry point is the bot's menu: Herdr's Spaces menu belongs to Herdr. |

## 5. Automations

| Orca feature | Status | In the mod | Notes |
|---|---|---|---|
| Home section: fold, +, rows by state, live next, hover card, Pause/Resume, ⋯ menu and right-click, delete confirm with Don't ask again, run queued toast, empty hint, trouble rows kept when folded | Same | `autos.js` | |
| Wait rows (Cancel waiting for {name}), Look around row states, Tidy memory row | Same | `autos.js` | |
| Editor: name, prompt, templates, Schedule (Hourly/Daily/Weekdays/Weekly, Custom cron, Once), Runs in (new / Home Chat / group room), Let {name} react, Agent, Precheck, Timeout, Missed-run grace, Enabled | Same, adapted | `autos-edit.js`, `cron.js` | Agent: Claude Code (results are read from Claude transcripts). |
| Event triggers ("When something happens…"), Send results to a channel / Linear issue | Needs server | | Events arrive through Orca Cloud webhooks and connectors. |
| Automations page: search, filters, columns, detail with health, recent runs, prompt, won't-fire note; run page with output, Rerun, Newer/Older | Same, adapted | `autos-page.js` | Opens as a dialog. No spend/tokens cell: the mod records no usage. |
| Runs in a group room | Same | `runs.js`, `groups.js` `postAutomation` | |

## 6. Creating a bot

| Orca feature | Status | In the mod | Notes |
|---|---|---|---|
| New bot dialog: tinted band, 64 px tile with pencil badge and picture popover, bare name (64), Identity (1000, counter from 800), agent launch picker with Chat default, Template button, Ctrl/Cmd+Enter, parts chips with popovers and per-skill switches | Same, adapted | `newbot.js`, `agentpick.js` | The band is stacked tinted strips (elements have no gradient). |
| Unsaved draft guard | Same, adapted | `newbot.js` | Clicks beside it and the X ask first; Esc closes without asking (an overlay gives a mod no hook on Esc). |
| Import nudge "We found N bots in {app}" | Same | `newbot.js`, `importsrc.js` | |
| Proposal from a bot prefills the dialog | Same | `newbot.js` | |
| Templates: 24 templates, 13 skills, categories with icons, search with `/`, rows with Use, double-click, keys, Needs setup, publisher line, What it does first, Comes with, narrow mode, last template remembered | Same, adapted | `tpldialog.js`, `templates.json` | Category headings scroll with the list (no sticky positioning in the kit). "From a link": needs server. |
| Picture picker: 112 px carousel with slide, keys, swatches + custom colour, outfit grid, Upload/paste/drop with Orca's limits, intake line with Undo | Same, adapted | `pictures.js`, `imaging.js` | No "Drop to use" veil (no drag-over event, see §3). |
| Generate a picture (codex, grok, antigravity) | Same | `avatargen.js` | |
| First screen: pulsing picture, setup steps with Details, "Getting to know your setup…", install / sign-in strips, Couldn't finish setting up + Agent settings + Try again | Same | `firstrun.js` | Linear row: needs server. |
| Import from another app: OpenClaw, Hermes, OpenBot scan; source picker; Came from this bot / Update; export steps; drop folders and files; agent and picture pickers | Same | `importsrc.js`, `importdlg.js` | |
| Bot packages: export to a file, import from a file or folder | Same, adapted | `work.js` `exportBot`, `create.js` | Orca shares packages by link only (needs server); the mod writes and reads the same kind of package as a file. |
| Share by link, receive a shared bot, Stop sharing, Shared links | Needs server | | Links are uploaded to and served by Orca Cloud (`/v1/bot-packages`, `/v1/bot-shares`). |

## 7. Settings, Soul, Memory

| Orca feature | Status | In the mod | Notes |
|---|---|---|---|
| Settings root + subpages with crumb, inset cards, switches, selects, value chips, counts | Same | `settings.js`, `controls.js` | |
| Card: picture button, inline name (64) | Same | `settings.js` | |
| Agent and model; Permissions (Same as chats, per-agent modes); Computer (Folder, Copy path); Active; Items › Stale after; Notifications (Mute, three switches); Delete bot… | Same | `settings.js` | Computer's Orca account line: needs server. Deleting moves the folder to `~/.herdr/bots-removed` (Orca leaves it). |
| Enable bots; Ask before a new Home Chat | Same | `settings.js` | |
| Look around page (how often, weekdays, look for, last looked, Look now); Memory upkeep page (how often, last tidied, Review, Tidy now, auto-off after 10 failures) | Same | `settings.js`, `work.js` | Both start off; Orca starts them on (each run uses the owner's plan). |
| Tidy-up review dialog (Learned from chats, Tidied, Merged, Undo, Open history) | Same | `dialogs.js` `renderReview` | |
| Soul editor: SOUL.md card, Saved/Saving…/Unsaved, Read \| Edit, Open as file, counts, autosave, disk change notice, leave guard | Same | `soul.js` | |
| Memory: count badge, quick add, duplicate notice, MEMORY.md card with bar, click-to-edit, dates and sources, history with diffs and Undo, topic files | Same | `memui.js`, `memory.js` | |
| Re-add guard (lines a tidy-up moved out) and the keep guard | Same | `memory.js` | |
| Memory salvage offers | Same, adapted | | Orca runs them only for bots in its "memory pilot" format; this mod never used that format, so there is nothing to salvage. |
| Tools: own and inherited, state (Won't start, Not confirmed, Needs sign-in), Check again, Edit details (URL/command, headers, args, env, Show/Hide), paste a config, applied to every agent | Same, adapted | `toolsui.js`, `tools.js`, `store.js` | Secrets are kept in a per-bot file outside the bot's folder; Orca seals them with the OS store and a local relay process, which a mod cannot run (no long-lived process or listener). |
| Tool OAuth sign-in | Same, adapted | `toolauth.js` | Discovery, client registration and PKCE as Orca; the owner pastes the address back (no loopback listener). Tokens renew when an agent starts, since there is no relay process. |
| Skills: own skills with agent labels, Open folder, Link a project (search, checkboxes, counts), remove | Same | `skillsui.js` | |
| Connectors (Slack, GitHub app, Linear triggers, webhooks), Who can ask, access requests, Composio events | Needs server | | Their events reach Orca Cloud and are polled from there; "Who can ask" is policy over that inbound traffic. GitHub work as the owner uses the local `gh`, which the mod uses for PR state. |
| Add apps catalog: search, categories, brand marks, Add by URL, variable forms, adding/signing/failed states | Same | `apps.js`, `appdata.js`, `appkit.js` | Composio apps show a letter tile: their logos are web images a mod cannot draw. |
| Google: own Desktop client file, guided setup, several accounts, per-service readiness, disconnect, accounts per bot, Gmail/Calendar triggers | Same, adapted | `google.js`, `googleui.js`, `google-cli.sh` | Sign-in ends by pasting the address the browser lands on: a mod cannot listen on a loopback port. Tokens live in `~/.herdr/bots-state/google/`. |
| Composio tools with the owner's key: catalog, per-bot user, sign-in, Manage | Same | `composio.js`, `composioui.js` | |
| Linear with a pasted API key | Same | `apps.js` `linearStep` | |
| Other computers (Runs on, host picker, remote members), mobile, server bots | Needs server | | Need another machine or phone paired through Orca's server runtime. |

## 8. Groups and bot-to-bot mail

| Orca feature | Status | In the mod | Notes |
|---|---|---|---|
| New group / Manage members dialog, name suggestion, validation, Delete group, created-but-couldn't-open Retry | Same | `dialogs.js` `renderGroup` | |
| Room header: faces, Members popover with statuses, gear, menu, empty state | Same | `groupitems.js` `header` | |
| Threads: New thread in {name}, rename, own transcripts | Same | `groups.js`, `room.js` | |
| Group Items panel: merged items, per-bot filter, Needs you only, Clear filters, empty states | Same | `groupitems.js` | |
| Turns: member's full session expandable, Worked for, Stop, Reply, Starting… / Queued / Delivery unconfirmed / Not started / Member removed | Same | `room.js` | |
| Peer lines: asked, told, read an update, followed up | Same | `groups.js` `peerText` | |
| Load earlier messages, Loading group…, Jump to latest | Same | `room.js` | |
| Owner attachments and images, automation posts | Same | `room.js` | |
| Composer: @ mentions, @everyone, Replies picker | Same | `room.js` | |
| Approvals dock: {Bot} · Needs you, member picker, approval card | Same | `room.js` | |
| Hand-offs by @Name in a reply | Same, adapted | `groups.js` `tick` | At most six hand-offs under one post, then the room waits for the owner. |
| Stop the room or one member, "Stop could not be confirmed." | Same | `main.js` `stopRoom` | |
| Mail: status / question / handoff, answers returned, new chat per request, room-root mail | Same | `mail.js`, `groups.js` | A bot writes `outbox/*.json` instead of calling Orca's CLI; same result. |
| Typed refusals with Orca's advice | Same | `mail.js` | |
| Paused and usage-limit holds, replay guard, unanswered question notices | Same | `mail.js` | |
| Remote members on other computers | Needs server | | Peer mail between computers goes through Orca's paired runtime. |

## 9. Running in the background

| Orca feature | Status | In the mod | Notes |
|---|---|---|---|
| One runner keeps bots going: schedules, mail, workers, journal, usage limits, idle agents | Same | `main.js` `keepGoing` | |
| Wake after sleep | Same, adapted | `main.js` `keepGoing` | A long gap between ticks waits two minutes before anything scheduled starts (no OS wake event for mods). |
| Notifications: needs you, finished, couldn't finish; per-bot mute | Same | `chats.js` `ping` | |

## Never seen in a live window on this computer

The work above was checked with `herdr-app check` (loads and renders the mod), by rendering each view and dialog
in scratch copies with sample data, and by node tests of the logic. Presses, hovers, drags and key handling were
not tried in a live Herdr window, nor runs of agents other than Claude Code.
