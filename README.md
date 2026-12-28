# Herdr Bots

A mod for the [Herdr](https://herdr.dev) desktop app that brings [Orca](https://github.com/stablyai/orca)'s **Bots** to Herdr: named agents that each have a *soul*, a *memory*, a *task board* and *schedules*.

- A bot is Claude Code (or OpenCode, or another agent) kept running in the background, with its own folder in `~/.herdr/bots/<slug>/`.
- Each bot has a Home (items board, automations, workers), a Soul, a Memory and Settings, as in Orca.
- Bots can tidy their memory, run on a schedule, hand work to workers and talk to each other in group rooms.
- Templates and mascots come from Orca (MIT, see [License](#license)).

<p align="center">
  <img src="docs/screenshots/home.png" alt="A bot's view: the chat in the middle, its Home on the right with items and automations" width="900">
</p>

> Status: built against Herdr **0.1.18**; 0.4.0, before its last small fixes, was run in the Herdr app **0.1.21** on Windows with stand-in agents, not yet with a real Claude Code or OpenCode inside the window. See [docs/GAPS.md](docs/GAPS.md) for what still differs from Orca.

## New in 0.4.0

- **A new chat.** Tool calls are cards you can open, with diffs. Permission requests, questions and plans are answered above the message box (Claude Code 2.1.152 or newer, and OpenCode); a long command or plan can be allowed only after its end has been on screen.
- **Replies are shown while they are written** (the same two).
- **The message box:** attach files and pictures, `@` for bots, items, chats and files, `/` for commands, a queue for what you send while a bot works (reorder, edit, send now, remove) and a context meter (Claude bots).
- **Find** (Ctrl+K in a bot's view): bots, chats, items and actions, with or without Vietnamese accents. **All chats…** searches them and renames them; a Claude chat can also be forked from a message or exported.
- **Automations** are edited in plain words, with their next runs and a history of past ones.
- **Agent and model** are picked from what is found on your machine: Claude Code, Codex, OpenCode, omp or Command Code, each said to be ready, not signed in, broken or missing.
- **OpenCode bots** chat like Claude ones. They need OpenCode 2 or newer.
- **What a bot may do is kept by the app**, not by a file the bot can write. Lowering a bot's mode asks first when it has workers, and ends what runs with more than that.
- Settings, Memory, Soul, the sidebar, Home and the dialogs were rebuilt: everything is reachable by keyboard, unsaved words are kept, and a memory or soul file changed on disk offers both texts.

## Folders, items and upkeep

- **Bot folders** in the sidebar. **+ → New folder**, or **Move to folder…** in a bot's or group's menu; drag rows in and out, and folders among bots (in the *Manual* sort). Right-click a folder to add to it, rename, move or delete it; deleting one keeps its bots. A folded folder shows its bots' faces and what needs you. Search looks inside.
- **Items:** search in Home (arrow keys and Enter), *Cancel* on a row under the pointer, hand an item to another bot or take it over, several questions answered or skipped with one **Send**, and *Delivered* on an answer the agent was handed.
- **Steady reading:** a chat or room follows new messages only while you are at its end. Scrolled up, you are left where you are: when something new arrives a *Latest ↓* pill (*Needs your answer ↓* when a permission or trust card waits) takes you back. A chat already read opens at once, where you left it. The **×** on a side chat closes it (reopen it from the bot's **⋯** menu; an agent whose chat is only its terminal screen loses what was on it); *Delete chat…* in its right-click menu asks first. **Stop** stays beside **Send** while a bot works.
- **Upkeep:** quiet side chats close by themselves and can be reopened; an item that only waits is checked again; a bot can't close an item that still has a worker, a wait or an open pull request; memory upkeep runs at a time of day you choose.
- A usage limit stands out in amber, with when the bot goes on.

## Screenshots

The bot in these pictures ("Scout") is a made-up demo bot. They were taken with 0.3.0; the screens have been rebuilt since.

| | |
| --- | --- |
| **Home**: items board by status, and automations<br><img src="docs/screenshots/home.png" width="440"> | **An item**: activity, the bot's question, a reply box<br><img src="docs/screenshots/item.png" width="440"> |
| **Soul**: who the bot is and how it talks<br><img src="docs/screenshots/soul.png" width="440"> | **Memory**: one line per fact, editable<br><img src="docs/screenshots/memory.png" width="440"> |
| **Settings**: agent, model, permissions, memory upkeep<br><img src="docs/screenshots/settings.png" width="440"> | **Templates**: Orca's bot templates, ready to start from<br><img src="docs/screenshots/templates.png" width="440"> |

## What is in this repo

| Path | What it is |
| --- | --- |
| `mods/bots/` | The mod itself (views, runtime, mascots, templates). |
| `mods/bots-agents/`, `mods/bots-spaces/` | Copies of Herdr's own `agents` and `spaces` sidebar mods with one change: picking an agent or space closes a bot's view, even when it is the one already focused. |
| `layouts/main-bots.json` | A layout cloned from Herdr's `main`, with a Bots list in the sidebar and a place for a bot's view over the work area. |
| `install.sh`, `install.ps1`, `install.cmd` | Copy (or link) all of the above into your Herdr app home: macOS / Linux / Git Bash, and Windows. |
| `scripts/package.sh` | Builds the release downloads (`.zip`, `.tar.gz`, `SHA256SUMS`). |
| `tests/` | `node --test tests/` (Node 22.15+), with fakes for the Herdr runtime. |
| `sync.sh` | For maintainers: copies your live setup back into this repo. |

## Requirements

- The Herdr desktop app (`herdr-app`) with herdr-core (`hc`), on macOS or Windows. Start Herdr once so `~/.config/herdr-app` exists. The installer cannot install Herdr.
- [Claude Code](https://claude.com/claude-code) (`claude`), signed in. Bots run on it by default. The installer can install it for you.
- On Windows: Git for Windows, for its Unix tools (`sh`, `cp`, `tail`, ...). The installer can fetch a private copy, without admin rights.
- Optional: `git` for your projects; OpenCode 2 or newer, Codex, oh-my-pi (`omp`) or Command Code for bots on those agents (Command Code needs Node.js 22); Node.js so that an OpenCode reply is shown while it is written; `gh` for pull-request state on workers.

## Install

You need one file from the [Releases page](https://github.com/Association-of-stupid-people/herdr-bots/releases): no git, npm or Node. Unpack it (keep the folder if you use `--link`), then run the installer inside.

| System | Download | Run |
| --- | --- | --- |
| macOS, Linux | `herdr-bots-<version>.tar.gz` | `./install.sh` |
| Windows | `herdr-bots-<version>.zip` | double-click `install.cmd` |

From a clone: `git clone https://github.com/Association-of-stupid-people/herdr-bots.git`, then the same commands.

On Windows, pass switches to `install.cmd` (`.\install.cmd -Check`). Running `.\install.ps1` directly is refused by the default execution policy; if you want the script itself, use `powershell -ExecutionPolicy Bypass -File .\install.ps1 -Check`.

| `install.sh` | `install.cmd` | What it does |
| --- | --- | --- |
| (none) | (none) | Copy the mods and the layout; run again to update. In a terminal it asks before installing anything missing. |
| `--check` | `-Check` | Changes nothing. Lists each dependency as ok or missing, with how to get it; exits 1 if a required one is missing. |
| `--with-deps` | `-WithDeps` | Install what is missing, asking first. |
| `--yes` | `-Yes` | The same, answering yes. |
| `--no-deps` | `-NoDeps` | Never ask about or install anything. |
| `--link` | `-Link` | Link instead of copying, so edits in this folder show up at once. |
| `--uninstall` | `-Uninstall` | Remove the mods and the layout. |

What is detected, and what can be installed:

| Needed | Looked for | With `--with-deps` |
| --- | --- | --- |
| Herdr app home | `~/.config/herdr-app`, or `HERDR_APP_HOME` | no: start Herdr once |
| `hc` | `PATH`, `~/.local/bin`, `%LOCALAPPDATA%\Programs\herdr-core` | no: ships with Herdr |
| `claude` | `PATH`, `~/.local/bin` | [Anthropic's native installer](https://code.claude.com/docs/en/setup); then run `claude` once to sign in. The installer never touches your credentials. |
| Git for Windows | `git` on `PATH`, `%ProgramFiles%\Git`, `%LOCALAPPDATA%\Programs\Git`, `%LOCALAPPDATA%\herdr-bots\git`, `%ProgramFiles(x86)%\Git`, `~\scoop\apps\git\current` | the official PortableGit release, pinned by SHA-256, into `%LOCALAPPDATA%\herdr-bots\git` |
| `git` (macOS, Linux) | `PATH` | your package manager (or Apple's command line tools) |

The mods go into `<app home>/mods/` and the layout into `<app home>/layouts/`. A folder the installer did not put there, and a layout that differs from the one shipped (yours, or one Herdr rewrote after you resized panes), are kept next to it as `*.bak-<time>`. A failed install changes nothing; if something cannot be put back, the installer says which folder holds it.

Then, in Herdr, press **cmd-shift-l** until the sidebar shows a **Bots** list (or run `herdr-app do layout.switch --name main-bots`). The installer tries this for you when Herdr is running.

The installers are tested in Linux containers (`install.sh` on Debian and Alpine, `install.ps1` on PowerShell 7). They have not been tried by hand on macOS or Windows.

### Manual install

1. Copy the three folders in `mods/` to `~/.config/herdr-app/mods/`.
2. Copy `layouts/main-bots.json` to `~/.config/herdr-app/layouts/`.
3. `herdr-app check mods/bots` should pass; then switch layout as above.

### Update and uninstall

Coming from 0.3.0:

- A terminal started before the update is named above its bot's chat, with a **Restart** button; it asks first when work would be lost.
- OpenCode bots need OpenCode 2 or newer. Below *Full access* they run no commands, no code sandbox and no sub-agents.
- What each bot may do is taken over once, at the first start. A bot folder renamed or copied in **after** that is a new one to the app: it comes up on Claude Code, asking before everything, without its MCP servers, until you set them again in its Settings.

Download the new release (or `git pull`) and run the installer again. `./install.sh --uninstall` (Windows: `.\install.cmd -Uninstall`) removes the mods and the layout; your bots stay.

Uninstall never touches `~/.herdr/bots` (your bots), `~/.herdr/bots-state` or `~/.herdr/bot-groups`.

## First bot

1. In the sidebar's **Bots** section press **+**, pick a template or start from blank, give it a name and an agent.
2. Open it: its view covers the work area, with the chat in the middle and Home / Soul / Memory / Settings on the right.
3. Claude Code asks "trust this folder?" the first time it starts in a folder. The mod answers it for the bot's own folder, and for a worker in a project you have open as a space. For any other folder it shows a **Trust and start** card, and you answer.
4. Use **Settings** for the model, effort, permissions, *Memory upkeep* (**off** until you turn it on, because each run uses your plan).

## Where things live

| What | Where |
| --- | --- |
| A bot | `~/.herdr/bots/<slug>/` (`SOUL.md`, `MEMORY.md`, `items/`, `automations/`, `workers/`, ...) |
| Your bot folders | `~/.herdr/bots-state/folders.json` (names and who is in them; no bot is moved on disk) |
| The mod's own state for a bot, among it what the bot may do and its MCP servers | `~/.herdr/bots-state/<slug>/` |
| A Claude bot's question to you, while it waits (see Safety notes) | `~/.herdr/bots-asks/<slug>/<chat>/` |
| A reply a Claude bot is writing, for a short while (see Safety notes) | `~/.herdr/bots-stream/<slug>/<chat>/` |
| Group rooms | `~/.herdr/bot-groups/` |
| Deleted bots | `~/.herdr/bots-removed/` (deleting moves the folder, it does not erase it) |

## Safety notes

- A bot with **Full access** edits files and runs commands without asking. Give it only to bots you trust, with folders you are happy for them to change. The permission levels are in each bot's Settings.
- A Claude bot's chat (Claude Code 2.1.152 or newer) is started with three hooks, `MessageDisplay`, `Stop` and `PermissionRequest`, in a settings file of the mod's own, so its reply can be read while it is written and what it asks can be answered in the chat. Your Claude settings are not changed. The hooks put the finished lines of the reply in `~/.herdr/bots-stream/<slug>/<chat>/`. The text is removed about a second after a turn ends. A turn that ends without that (Esc, an error, its terminal ended) leaves its text there until the chat's next reply begins to be written, its next turn ends, or the chat is started again. In a chat left alone it goes at the first cleanup after 10 quiet minutes; a cleanup runs at most every 10 minutes, and only while a Bots sidebar or panel is open or when a bot chat starts, so **with the app closed it stays on disk**. Closing, removing or beginning the chat again removes it at once. If hooks are switched off, replies arrive whole and Claude asks in its own terminal. A request waits for your answer from the chat only while an app window that shows cards is open, and for 5 minutes at most; then Claude's own dialog is what there is. These files are no protection from a bot that may already run commands: it can write an answer itself.
- Bots never get your secrets from this mod. Do not put API keys in `SOUL.md`, `MEMORY.md` or `tools.json`: those are plain files. The memory guard refuses lines that look like secrets, but it is a guard, not a vault.
- *Look around* is switched off (since 0.2.0), until its read-only guard has had another security check.

## Troubleshooting

- **The layout shows no Bots list:** the layout is not `main-bots`; press cmd-shift-l.
- **`herdr-app check mods/bots` fails or a `*.error` file appears next to a file:** Herdr keeps the last good version and writes why there. Mods are tied to the Herdr version they were built against (0.1.18).
- **Clicking an agent or space does not leave a bot's view:** the layout must use `bots-agents` and `bots-spaces`, not Herdr's own `agents` and `spaces`. Re-run the installer.
- **Escape hatch:** `ctrl-alt-shift-escape` always returns to Herdr's default layout.

---

## Hướng dẫn cài đặt (Tiếng Việt)

**Herdr Bots** thêm "Bots" của Orca vào Herdr: mỗi bot là một agent (Claude Code, OpenCode, ...) chạy nền, có *soul* (tính cách), *memory* (trí nhớ), bảng việc và lịch chạy.

**Yêu cầu:** app Herdr trên macOS hoặc Windows (đã mở ít nhất một lần để có `~/.config/herdr-app`; installer không cài được Herdr) và Claude Code (`claude`) đã đăng nhập. Không cần git, npm hay Node.

**Cài:** tải một file ở [trang Releases](https://github.com/Association-of-stupid-people/herdr-bots/releases), giải nén rồi chạy:

- macOS, Linux: file `.tar.gz`, chạy `./install.sh`.
- Windows: file `.zip`, bấm đúp `install.cmd`. Không cần Git Bash, không cần quyền admin. Muốn thêm tuỳ chọn thì chạy `.\install.cmd -Check`; chạy thẳng `.\install.ps1` sẽ bị execution policy mặc định chặn (nếu cần: `powershell -ExecutionPolicy Bypass -File .\install.ps1`).

**Kiểm tra máy:** `./install.sh --check` (Windows: `.\install.cmd -Check`) liệt kê từng thứ đã có hay còn thiếu và cách cài; thoát mã 1 nếu thiếu thứ bắt buộc.

**Cài cả phần thiếu:** `--with-deps` (`-WithDeps`) hỏi trước khi cài; thêm `--yes` (`-Yes`) để đồng ý hết. Cài được Claude Code (bộ cài chính thức của Anthropic) và trên Windows là PortableGit (bản ghim SHA-256, vào `%LOCALAPPDATA%\herdr-bots\git`). `hc` đi kèm Herdr nên chỉ được dò tìm. Sau đó chạy `claude` một lần để đăng nhập.

Installer mới được thử trong container Linux, chưa thử tay trên macOS hay Windows.

Thư mục không do installer đặt vào, và layout khác với bản đi kèm (bạn sửa, hoặc Herdr ghi lại khi bạn đổi kích thước pane), được giữ lại dạng `*.bak-<giờ>`.

**Bật:** trong Herdr nhấn **cmd-shift-l** đến khi thanh bên trái có mục **Bots** (hoặc chạy `herdr-app do layout.switch --name main-bots`).

**Tạo bot đầu tiên:** bấm **+** ở mục Bots, chọn template (hoặc để trống), đặt tên và agent. Lần đầu chạy trong một thư mục, Claude Code hỏi "trust this folder?": mod tự trả lời cho thư mục riêng của bot, và cho worker trong project bạn đang mở thành space. Với thư mục khác, mod hiện thẻ **Trust and start** và bạn tự bấm.

**Mới trong 0.4.0:** khung chat mới (thẻ cho từng lệnh và diff; hỏi quyền, câu hỏi và plan trả lời ngay trong chat); câu trả lời hiện dần khi đang viết; đính kèm file và ảnh, menu `@` và `/`, hàng đợi tin nhắn; tìm kiếm **Ctrl+K**; soạn lịch chạy bằng lời thường; chọn agent và model từ những gì có trên máy; bot OpenCode chat như bot Claude.

**Cập nhật từ 0.3.0:** terminal mở từ trước khi cập nhật được báo ngay trên khung chat, có nút **Restart**. Bot OpenCode cần OpenCode 2 trở lên; dưới *Full access* chúng không chạy lệnh, code sandbox hay sub-agent. Quyền của mỗi bot được app tự giữ (ghi lại một lần ở lần mở đầu tiên): thư mục bot bị đổi tên hoặc chép thêm **sau đó** sẽ quay về Claude Code, hỏi trước mọi việc, không có MCP server, cho đến khi bạn đặt lại trong Settings.

**Thư mục bot:** bấm **+ → New folder**, hoặc **Move to folder…** trong menu của bot hay group; kéo thả bot vào/ra và sắp xếp chung với thư mục (khi sắp xếp *Manual*). Chuột phải vào thư mục để thêm, đổi tên, chuyển chỗ hoặc xoá; xoá thư mục không xoá bot. Thư mục đang gập hiện mặt các bot và việc đang chờ bạn; ô tìm kiếm tìm cả bên trong.

**Item và việc dọn dẹp:** tìm kiếm item trong Home, nút *Cancel* trên dòng item, giao item cho bot khác, trả lời hoặc bỏ qua nhiều câu hỏi rồi bấm **Send** một lần, chat phụ lâu không dùng tự đóng (mở lại được), chọn giờ dọn memory, và dòng báo hết hạn mức nổi bật kèm giờ chạy tiếp.

**Gỡ:** `./install.sh --uninstall` (Windows: `.\install.cmd -Uninstall`) (bot của bạn trong `~/.herdr/bots` được giữ nguyên).

**Look around:** đang tắt hoàn toàn (từ 0.2.0), cho đến khi lớp chặn "chỉ đọc" của nó được kiểm tra bảo mật lại.

**Lưu ý an toàn:** bot đặt quyền **Full access** sẽ sửa file và chạy lệnh mà không hỏi, chỉ cấp cho bot bạn tin. Đừng ghi API key vào `SOUL.md`, `MEMORY.md` hay `tools.json`.

**Sự cố thường gặp:** không thấy mục Bots → chưa ở layout `main-bots` (nhấn cmd-shift-l). Bấm agent/space mà không thoát khỏi view bot → chạy lại `./install.sh`. Kẹt giao diện → `ctrl-alt-shift-escape` quay về layout mặc định.

## License

MIT, see [LICENSE](LICENSE). The mascot art, the bot templates and parts of the rules text in `mods/bots` come from [Orca](https://github.com/stablyai/orca) (MIT, Copyright (c) 2026 Lovecast Inc.); details in [mods/bots/mascots/NOTICE.md](mods/bots/mascots/NOTICE.md). `mods/bots-agents` and `mods/bots-spaces` are modified copies of mods that ship with Herdr.
