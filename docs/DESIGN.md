# Bots design system

Code: `mods/bots/kit.js` (tokens, components), `color.js` (contrast), `time.js` (times). See it: the gallery.

## Tokens

| Token | Values | Use |
|---|---|---|
| `TEXT` | xs 11, sm 12, md 13, lg 15 | meta, secondary, body, title. No other sizes. |
| `SPACE` | xs 4, sm 8, md 12, lg 16, xl 24 (`hair` 2) | 4 px grid. `hair` only between stacked rows. |
| `RADIUS` | sm 6, md 8, lg 12, full | rows, chips; buttons, fields, menus; cards, popovers; pills. |
| `HEIGHT` | sm 24, md 28, lg 32, row 32, row2 44 | controls; a composer's field; rows (sm: dense, nested). |
| `ICON` | sm 12, md 14, lg 16 | |
| `MOTION` | fast 120 ms, slow 180 ms | a control changing; something arriving or folding. |

Colour comes from `theme()`, through `tones(t)`: `ink`, `sub`/`faint` (beside it, meta), `accent` (focus,
on), `attention` (needs you), `warn`, `danger`, `ok`, `busy`. The kit moves a theme colour toward the text
colour until it reads (text 4.5:1, rings and marks 3:1); don't write `t.dim` or a hex value for text.

## Which component

| Need | Use |
|---|---|
| The one thing this view is for / other / quiet actions | `button` `primary` (one per view) / `secondary` / `ghost` |
| Opens a destructive step / does it | `danger` / `destroy` |
| An icon alone; floating "Latest ↓" | `iconButton` (label = tooltip and name); `pill` |
| On or off; pick things in a list | `toggle` (applied at once); `checkbox`; `set(on, cx, event)` has Shift for ranges |
| 2 to 4 short choices | `segmented` (a radio group: one Tab stop, arrows move; Enter does nothing) |
| 5 or more, long or grouped choices | `dropdown` (with `{header}` items); `popMenu` when the label isn't one choice (`keepOpen` to pick several) |
| Actions on a thing | `menu(items)` (nav.js): it hangs from the control that asked (`hangMenu`). `danger` items are drawn last, behind a rule |
| A field; writing a message | `textField` (pass `focused`) under `field(t, caption, …)`; `composer` |
| One thing in a list; a group of rows | `listRow` (`meta`, `accessory`, `trailing`, `reserve`, `onMenu`); `sectionHeader`, `stack` (where nothing scrolls) |
| Chat: a turn's header, a tool call, an item change | `stepRow` (`leading` face, `after` chips; `say` when `text` is an element) |
| Chat: mail, scheduled run, result, error | `note` (header, wrapped body, footnote; `onPress`), `chip` |
| Chat: what the person said; a room's answer; tabs | `message` (`own` + `caption`, `faint`; `action`), `tab` |
| Something to decide in a chat | `card`, `tone`: attention (permission), warn (limit), danger, info (result) |
| Not there yet / nothing / failed / stale | `stateOf` then `loadingState`, `emptyState`, `errorState`, `errorBanner` |
| Done, and can be undone | `showToast` + `toastRow(t, state)` as the column's last child (it covers nothing); commit a delayed delete in `onGone` |
| A form or a question | `dialogFrame` with `state: dialogState(cx)` from `init`: body scrolls, foot stays; `fit` for popups sized to content; `hero`, `tools`, `top`, `aside` |

States come with the component: `disabled` dims, `loading` keeps the width; neither takes a press. The
focus ring shows for the keyboard only. `show` forces a look and is for the gallery.

A `listRow` or `stepRow` with no `onPress`/`onMenu` is a plain element: no Tab stop, no hover. Ids inside menus,
dropdowns and segmented choices are by place (`id-0`), so equal keys are fine. A chat draws each part of a turn
as its own row (the reader's place is kept by row), never one `message` around them; the space between rows is
the view's wrapper's, as kit components carry no outer margin. The focus colour means focus only.

## Keys: nothing runs unmarked

No key runs something the person can't see marked. Whether it is on screen is asked **when the key arrives**,
from the last layout; what can't be worked out does not run. The components keep this; a view does its part.

- A control the pointer focused has no ring, so its first Enter, Space, menu key or arrow only draws it.
- A control out of sight is scrolled to and nothing runs. `dialogFrame` does this for its body and second pane;
  its head, top row and foot run while they fit the window.
- A view's own scrolling list: `track_scroll(scroll)` on an area that shrinks (`flex_1().min_h(0)`), its children
  through `inView(id, scroll, rows, {gap, pad})` (`column()` collects the rows with their names and heights). **The area adds no gap or vertical padding** (or no key runs in
  it). **One control row per child**, rows that sit together as a nested list, never a `stack`. A child higher
  than the area never runs by key: split it (a long message's actions are a child of their own). A list whose
  rows come, go or move gives `keys`, one name per row: the row keeps its element, its focus and its height. A list that redraws often
  gives `tall(i)` for rows styled to a fixed height (not measured) and `press: false` on rows that open at
  once. Every extra control in a row is a Tab stop and about half a row's cost: prefer the row's own `keys`
  (the sidebar folds a bot with Right and Left).
- A menu has one light (`menu.at`): the pointer takes it and, leaving, puts it out; keys move it; it stays with
  its item when items come and go. Enter runs only a lit item on screen. A list is never higher than the window
  and is drawn again when the window changes, so make each `menuState` once, in `init` (it watches the size).
  A bare `menuList` shown again: set `menu.at = -1`.
- A dialog takes the keyboard when it opens and Tab goes round inside it. `dialogState(cx, {focus: field})`
  starts in a field; after you remove the focused control, call `state.start.focus()`.
- A `fit` dialog has no height of its own: in a short window the overlay's limit comes out of the body.
- gpui answers window sizes, press places and `on_size_change` in window px, scroll handles and styles in the
  mod's px: divide the first by `settings().zoom` before comparing.

## Do / don't

- Do give a row or header one primary action; put the rest behind a menu.
- Don't let a dialog open the dialog that takes its place: `run("bots.<command>")` and let the lasting copy
  (main.js) open it. What a view opened by a closing dialog reads never arrives.
- Do ask first only when it cannot be undone. Otherwise act and offer Undo.
- Do say what failed, with a retry, where the thing was.
- Do cut long text with `cut(el)`. **Never `truncate()`, `overflow_hidden()` or `line_height()` on text:** gpui
  cuts Vietnamese accents inside a Button, or blanks a list's first rows.
- Do keep a menu trigger at the window's foot on `anchor: "bottom_left"`.
- Don't animate what happens often: hover, selection, typing, switching chats, rows arriving.
- Don't use `h_flex().on_click` for a control: only `Button` gets Tab, Enter, Space.
- Don't put a handler on an element without an `id` around a control: gpui drops its focus at the next draw.
- Don't give `max_h` to `overflow_y_scrollbar()` (it won't scroll: use `overflow_y_scroll()`), or a
  percentage `max_w` to text in a row (it wraps letter by letter).

Known limits: a list is walked with Tab, not arrows. A text field's ring needs `focused` from the view. A grouped
menu is one column (7 agents + models + efforts: about 590 px). There is no toggle chip (use a `sm` button with a
check or circle icon) and no code box (a mono `div` in a `card`). The keys rule does not reach a view's own
buttons, a kit control in a scrolling area that isn't `inView`, or Enter in a field scrolled away (the field's own
event). In an `inView` list without `keys`, a row added above the focused one moves it to a new place, and the
focus is lost. Rows that are list rows of their own do not slide open and shut.
The keyboard is left nowhere, and Tab does nothing, when the focused control goes away (give it to the panel first,
as home.js does with `bodyFocus`) and when a host popup or dialog closes.

A control's menu is the view's own, so that the keyboard comes back to the control. A view that opens menus keeps
`hangState(cx, spare)` from init and calls `hangIn` first in render (`menuIn` before a command it hears opens one:
all views of the window share the module); `menu(items)` then draws the list under the
button, row or icon button whose press or key is running (`from`: another's id, where that one goes away with the
pointer). A pick that leads to a second menu opens it in the same place. When the control went away with the pick,
`spare` takes the keyboard. A menu asked by anything else (a command, a control the kit didn't make) is still the
host's popup. A view that moves the keyboard itself after a pick (a name field) calls `hangLet`, or the menu's
control takes it back. `menuState(cx, {resizes: false})` in a popup, which would leave its timer stranded.

## The pointer: every click counts

- Never add or remove a focus style, a wrapper or a handler because a control was pressed: gpui drops the click of
  an element that changes between press and release (`ringed` declares an empty focus style instead).
- A press on a control in a row is the control's: the row's `onDown` is not told. A control the kit didn't make,
  in a draggable row, stops its own mouse-down.
- A drag is the button held: end it on any release the window hears (`on_window_mouse_up`), on a move with no
  button, and when the pointer leaves the window.
- After a change to a screen, run the live check on the isolated app (a real click on every control once): the
  fake host of the tests sees none of the above.

Cost per redraw, kit / today's hand-made row, at 60 and 240 rows (script + build, ms): one line with a menu
6.2 / 4.0 and 25.7 / 13.2; two lines with a button 10.7 / 6.1 and 43.5 / 26.5; a plain step 2.6 / 1.4 and
7.9 / 3.8. The extra is the states, ring, keys and names for a screen reader. Run to run this moves by about
20%, and more on a busy machine: compare the two columns of one sitting, not sittings.

## Dialogs: the keyboard goes back

The host says nothing when an overlay closes and leaves the keyboard nowhere. So:

- A command reaches every copy of the mod, sidebar and views alike. So a confirmation is `sureDialog`: its answer
  names what it is for and the dialog's own id, and only the copy that asked (`answered`) acts. Never keep the
  target in a field for the answer to pick up.
- Open every dialog through `nav.js` (it notes the control that asked: `stepOut`). Ask before something destructive
  with `confirmDialog`, not the app's `confirm` mod: that one is silent when cancelled.
- In the dialog, `dismiss()` when nothing else takes over (Cancel, X, Esc, saved); plain `close()` when it leads
  somewhere (a new bot's chat, a room, the next dialog). A view hearing `back` calls `comeBack(cx)`.
- A row that is gone gives the keyboard to the row beside it. A field replaced by a key (rename) calls `handBack`.
- Esc is bound in the dialog's and menu's key context, and the frame itself holds the keyboard, so Esc is heard
  from blank room too. A click beside a dialog closes it without a word; nothing is moved then.

## Screens (`screens.js`)

Find, a bot's automations and its chats are dialogs of their own. `findview.js`, `autoview.js` and `chatsview.js`
draw from plain data; `screens.js` reads it and leads their controls somewhere.

- A screen with steps of its own gives `dialogFrame` an `onEscape`, else Esc on a button closes the whole dialog.
- A press's `cx` is dead once the press is answered: work that goes on uses the `cx` of `cx.spawn`, or none
  (`deleteNow` draws again itself).
- Automations and chats are as high as their rows: `dialogFrame` with `fit: bodyRoom(chrome)` and a `floor`, so that
  reading and searching don't move the dialog. A form holds all the room (`floor = fit`).
- Deletes are undone from a line in the same place (`undo.js`): a dialog's foot, or under Home's automations.
- Ctrl+K is bound in the sidebar's and the view's key context only, never app wide: terminals use it. Closing Find hands the
  keyboard back to the field being typed in (`holdPlace`, kit.js; the host reports focus only while
  the window is active).
- A deleted bot has its Undo line under the Bots list; `heightOf` (side.js) counts it, folded too.

## Times (`time.js`)

`ago` "5m" (list edges), `span` "2m 5s", `time` "5:46 PM", `past` "yesterday 5:46 PM", `upcoming` "Thu 9:00
AM", `dayName` "Today", `dayTime` "Nov 24, 5:46 PM". `clock` (24 h) only for what still uses it.

## Gallery

`node tests/gallery/setup.mjs <isolated app home> [--page controls|lists|states|overlays|chat|accents|live|perf]
[--rows <kind>-<count>|1|2|3] [--dark] [--zoom 1.5]`, for an app with its own HERDR_APP_HOME, never yours. Accents:
`--page accents --rows 1..3`, take a shot, then `node tests/gallery/accents.mjs <shot> <app log> <zoom>`; run it
at 1, 1.25 and 1.5 after touching any text. Cost: `--page perf --rows kit-240` (also hand, kit2, hand2, step,
hstep) with `HERDR_APP_BENCH=<file>`. Under `tests/`, so not packaged.

## Migration, one screen at a time

Named by function (lines move). After each, check light and dark at both widths. `ui.js`'s `button`, `small`,
`iconButton`, `pills`, `FADE`, `QUICK`, `hhmm` go when their last user has moved.

| # | Screen: where | Old pattern | Component |
|---|---|---|---|
| 1 | dialogs.js `field`, `frame`, `head` | hand-made field, shell | `textField`, `dialogFrame` |
| 1 | `renderNew` | colored header, pill walls, skill chips | `hero`, `field`, `dropdown`, `segmented`, `button`, `chip` |
| 1 | `renderTemplates` | own head, two panes, category pills | `tools`, `top`, `aside`, `dropdown`, `listRow`, `field` |
| 1 | `renderMenu`, nav.js `menu` | no keyboard | `menuList`, `menuHeight` |
| 1 | `renderAsk`, `renderSnooze`, `renderGroup`, `renderReview` | own footers, rows | `dialogFrame`, `listRow` |
| 1 | `renderHand`, `renderImport`; `clock`, `whenLabel` | pills, rows; own times | `dropdown`, `listRow`; `time`, `upcoming` |
| 2 | side.js `renderSidebar` (head, search, rail, empty, no match) | icon divs, search box | `iconButton`, `textField`, `emptyState` |
| 2 | `plainRow`, `botRow`, `groupRow`, `folderRow`, `sub`, `moreLine`, `nested` | hand rows, `ROW`/`SUB` | `listRow` (`dense`, `indent`), `sectionHeader`; `heightOf` follows 44/24 |
| 2 | `card`, `hovered` (hover card), `marked` (search hits), `renameField` | hand-made | `card`; `listRow` title element + `say`; `textField` in the row's place |
| 2 | `hhmm`, `AMBER` | own | `time`, `tones().warn` |
| 3 | home.js `homeTab`: `header`, `itemRow`, box, search, empty | hand rows, hex box | `sectionHeader`, `listRow`, `checkbox`, `textField`, `emptyState` |
| 3 | `homeTab`: picks bar, stale keep/cancel | hand bar | `card` or `composer`-style bar, `button` |
| 3 | `homeTab`: workers (`stopWorker`), automations, suggestions | rows, headers | `listRow`, `sectionHeader`, `card` |
| 3 | `itemTab` (head, links `linkTarget`, activity), `questionLine`, `sendBar` | hand-made | `button`, `message`, `stepRow`, `card`, `composer` |
| 3 | `side` (`tabPill`, "#d97706"); `hhmm`, `dayTime` | pills; own times | `segmented` with badge; `time`, `past` |
| 4 | panel.js `strip`, `topBar`, `barButton` (room.js too) | tabs, bar divs | `tab`, `iconButton`, ghost `button` |
| 4 | `renderBot`: first run, paused banner, "Back to chat" | hand-made | `emptyState`, `errorBanner`/`card`, `button` |
| 4 | `chat`: `bubble`, turn head and pages, item notes, memory, results, mail, worker | hand rows | `message` (own), `stepRow`, `note`, `chip` |
| 4 | `chat`: `card` (permission, trust, limit), offers, `lost` | hand cards | `card`, `button`, `errorBanner` |
| 4 | `chat`: earlier/newer, "Latest ↓", "Try again", loading | `small`, pills | `button`, `pill`, `loadingState` |
| 4 | composer: `group` (model menu), folder, chip, stop, send | own popover | `composer`, `popMenu` (`keepOpen`, `maxHeight`), `iconButton` |
| 4 | ui.js `setupCard`, `awaited`, `guard` | own states | `card`, `loadingState`, `errorState` |
| 5 | files.js `settingsTab` (`onOff`, `row`, pills, delete) | pills | `toggle`, `segmented`, `dropdown`, `textField`, `danger` |
| 5 | `memoryTab` (`tabs`), `soulTab`, `editor`; `dayOf`, `hhmm` | pills, save bar | `segmented`, `listRow`, `composer`, toast; `dayName`, `time` |
| 6 | room.js `renderRoom`: permission buttons, composer | hand-made | `card`, `composer`, `message` |
| 6 | main.js `renderList`, `confirm`; `botMenu`, `folderMenu` and the other menus | own list, asks first | `listRow`; `showToast` where undo works; `menuList` |
| 6 | pictures.js `picker`; runs.js `clock` | own | `segmented`, `button`; `time` |

Not in scope: the separate `bots-agents` and `bots-spaces` mods (they share no code with `bots`).
