# What still differs from Orca's bots

Written 2026-11-24, after rebuilding the mod against three audits of Orca's source
(stablyai/orca: `src/renderer/src/components/bots`, `src/shared/bots`, `src/main/bots`).

## Brought over in 0.3.0 (Orca up to 2026-12-22)

Bot folders, Home's item search, *Cancel* on an item row, handing an item on, several questions
with Skip and one Send, *Delivered* on an answer, rings on folded faces, the usage-limit mark, the
memory upkeep time, closing quiet chats, rechecking a bare wait, and the guard on closing an item.

## Not built

- **Folders:** an icon or color of your own, picking several bots at once, and dragging while
  sorted by anything but *Manual* (the menus work in every sort). The rail (narrow sidebar) lists
  bots without their folders.
- ***Delivered*** shows only for an answer handed over at once; one that waited in the queue and
  went later carries no mark.

- **@bot from an ordinary agent chat, and a Bots section in the command palette.** A mod can't add
  to a terminal's input or to Herdr's palette.
- **The bot's badge on a workspace in Spaces.** That list is Herdr's own mod.
- **Groups:** threads, the group's items panel, automations that run in a room, members on other
  computers.
- **Generated pictures.** They need an image-making agent (codex, grok or agy).
- **Composer:** a room's box has no queue and no `/` commands, and `@` there names members only.
  A dropped or pasted file reaches the agent as its path (the chat shows a picture or a chip).
- **Item comments:** image grid and viewer, file and skill pickers, Retry / Discard on a failed send
  (the text comes back to the box with a note).
- **Live pull-request state** on link chips and worker rows needs `gh`; coded, never run.
- **Memory:** the weekly "salvage" offers and the re-add guard of Orca's pilot format.
- **Skills:** "Link a project"; skills are Claude Code's (`.claude/skills`) only.
- **Tools:** no credential store, sign-in or health checks. `tools.json` is plain: keep secrets out.
- **Workers** run on Claude Code only.
- **First screen** with setup steps; finding bots of OpenClaw, Hermes or OpenBot on this computer.
- **Sleep:** a two-minute wait after a long gap between ticks stands in for Orca's wake handling.
- **Drag:** a line shows where the row lands and the row dims; no floating copy, no slide.
- **Motion:** the view fades and rises in and fades out, the right panel's content slides in, the
  sidebar's lists and Home's sections slide open, dialogs fade in. New chat messages and reordered
  rows do not animate.
- Anything that needs Orca's cloud: connectors, webhooks, event triggers, "Who can ask", share
  links, other computers, mobile, voice.

## A reply while it is written

A chat, and a group room, show it as it grows for Claude Code (`mods/bots/stream.js`) and OpenCode
(`mods/bots/opencode.js`, and only with Node.js); other agents' replies arrive whole. What follows is
Claude Code's. It grows by finished lines, looked for every 200 ms and drawn at most once a second. A
reply that repeats words already said in the same turn gets no preview, and neither does one whose hook
runs late. A preview stands where the message it answers is, above anything sent after it.
In a chat a finished reply stays previewed until the saved one is drawn, and the session file is read
for it for up to 90 s after the chat turns idle (then every 60 s, as anything else). One cut off before
Claude saved it goes five seconds after the conversation says it was cut off (Interrupted, an error, a
later asking), and after five minutes if nothing says so (five seconds, or thirty for a finished one,
once the chat's terminal is gone). A preview not looked at for five seconds
(another chat was shown) is dropped, unless it was still being written. In a room it is the newest
message of each asking, and stays until the room posts it or its turn is settled; it can stay above the
next reply until then. The saved message is drawn as the preview's own element; a reply of several
blocks hands it to the first. The room posts only the last 16,000 characters of a reply, so a longer one
gets shorter as it is posted.

## Different on purpose

- **Where you are in a chat** is kept for the last 12 chats and rooms looked at; older ones open at
  their end. Following the newest ends only by your own hand: a turn of the wheel, or the view moved
  up while the mouse button is down over the conversation (the scrollbar, a selection). The mod can't
  see the scrollbar being dragged, so it looks ten times a second.
- **Show earlier** draws one frame of the added rows before your place is put back: a scroll area can
  only be moved after the layout that added them.
- A reader up in a chat longer than one read (its newest 400 lines) keeps what was above, up to 3000
  items; past that the oldest ones above the reader, or the ones between them and the newest read,
  give way, and a line says where.
- A reader up is drawn about 240 rows around their place, so a draw stays quick; **Show newer** and
  **Latest ↓** reach the rest. One very long turn shows 240 of its steps and notes on the way at a
  time, the next or the earlier ones by a press; its answer is always shown.
- **Look around is switched off** (since 0.2.0), until its read-only guard has had another security check.
- **Memory upkeep is off until turned on** (Orca: on). Each run uses the owner's plan.
- **The hover card opens from a bot's picture**, not its whole row, and an item row shows a plain
  tooltip: nothing here could confirm that a press passes through a hover card.
- **Move up / Move down** stay in a row's menu beside dragging.
- **At most six hand-offs under one post** in a group, then the room waits for the owner.
- **Deleting a bot moves its folder** to `~/.herdr/bots-removed` (Orca leaves it where it was).
- A bot acts by writing files in its home (`items/`, `automations/`, `outbox/`, `workers/`,
  `requests/`) instead of calling a CLI; the mod keeps `items.md`, `bots.md` and `projects.md` for it.

## A bridge for ACP agents, not used yet

`mods/bots/drivers.js` and `mods/bots/bridge.cjs` drive an agent that speaks ACP for one chat. No screen
uses them yet; only the tests do. They must not be wired in before these are mended:

- A bridge suspended for over 15 s wakes after another has taken over, and both run. On Windows a
  message can then go twice, since two simultaneous renames of one file can both succeed.
- A lock file whose content is not a number blocks the chat.
- Close pressed while a new bridge waits for the lock does not end the agent.
- Stop pressed in that wait is lost if the agent can't start.

## Never seen for real on this computer

- 0.4.0, before its last small fixes, was run twice in the real Herdr app (0.1.21), on Windows, with
  stand-in agents. Not seen in those runs or since: real key presses,
  how smooth it is on a visible screen, and a real Claude Code or OpenCode inside the window. Nothing of 0.4.0 was run in the app on macOS or Linux.
- Hover and drag of the pointer (the tests called the same handlers); clicks were real in those runs.
- A usage limit (read with Orca's patterns for Claude Code's line), `gh`, OpenCode past its free
  limit, oh-my-pi (no model set), and a worker in a git project past Claude Code's "trust this
  folder?" question. The mod answers it for the bot's own folder and for workers in projects open
  as a space; any other folder still waits for the owner.
