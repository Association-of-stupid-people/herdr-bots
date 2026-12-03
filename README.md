# Herdr Bots

A mod for the [Herdr](https://herdr.dev) desktop app that brings [Orca](https://github.com/stablyai/orca)'s **Bots** to Herdr: named agents that each have a *soul*, a *memory*, a *task board* and *schedules*.

- A bot is Claude Code (or OpenCode, or another agent) kept running in the background, with its own folder in `~/.herdr/bots/<slug>/`.
- Each bot has a Home (items board, automations, workers), a Soul, a Memory and Settings, as in Orca.
- Bots can look around your projects (read-only), tidy their memory, run on a schedule, hand work to workers and talk to each other in group rooms.
- Templates and mascots come from Orca (MIT, see [License](#license)).

<p align="center">
  <img src="docs/screenshots/home.png" alt="A bot's view: the chat in the middle, its Home on the right with items and automations" width="900">
</p>

> Status: built against Herdr **0.1.18** and Claude Code. See [docs/GAPS.md](docs/GAPS.md) for what still differs from Orca.

## Screenshots

The bot in these pictures ("Scout") is a made-up demo bot.

| | |
| --- | --- |
| **Home**: items board by status, and automations<br><img src="docs/screenshots/home.png" width="440"> | **An item**: activity, the bot's question, a reply box<br><img src="docs/screenshots/item.png" width="440"> |
| **Soul**: who the bot is and how it talks<br><img src="docs/screenshots/soul.png" width="440"> | **Memory**: one line per fact, editable<br><img src="docs/screenshots/memory.png" width="440"> |
| **Settings**: agent, model, permissions, Look around, memory upkeep<br><img src="docs/screenshots/settings.png" width="440"> | **Templates**: Orca's bot templates, ready to start from<br><img src="docs/screenshots/templates.png" width="440"> |

## What is in this repo

| Path | What it is |
| --- | --- |
| `mods/bots/` | The mod itself (views, runtime, mascots, templates). |
| `mods/bots-agents/`, `mods/bots-spaces/` | Copies of Herdr's own `agents` and `spaces` sidebar mods with one change: picking an agent or space closes a bot's view, even when it is the one already focused. |
| `layouts/main-bots.json` | A layout cloned from Herdr's `main`, with a Bots list in the sidebar and a place for a bot's view over the work area. |
| `install.sh` | Copies (or links) all of the above into your Herdr app home. |
| `sync.sh` | For maintainers: copies your live setup back into this repo. |

## Requirements

- macOS or Windows with the Herdr desktop app (`herdr-app`) and herdr-core (`hc`), both from Herdr. Start Herdr once so `~/.config/herdr-app` exists.
- On Windows: [Git for Windows](https://git-scm.com/download/win). The mod runs its Unix tools (`sh`, `cp`, `tail`, ...) from Git's `usrin` by full path (see `mods/bots/win.js`), so nothing has to be added to `PATH`. Run `install.sh` from Git Bash. Picking or pasting a bot picture uses macOS tools and is not available on Windows yet.
- [Claude Code](https://claude.com/claude-code) (`claude`) on your `PATH`, signed in. Bots run on it by default.
- Optional: OpenCode or oh-my-pi (`omp`) for bots on those agents; `gh` for pull-request state on workers.

## Install

```sh
git clone https://github.com/Association-of-stupid-people/herdr-bots.git
cd herdr-bots
./install.sh            # copy the files; run again to update
# or: ./install.sh --link   # symlink, so edits in this folder show up at once
```

The script copies `mods/bots`, `mods/bots-agents` and `mods/bots-spaces` into `~/.config/herdr-app/mods/` and `layouts/main-bots.json` into `~/.config/herdr-app/layouts/`. Anything it would replace is kept next to it as `*.bak-<time>`. Set `HERDR_APP_HOME` to install into another app home.

Then, in Herdr, press **cmd-shift-l** until the sidebar shows a **Bots** list (or run `herdr-app do layout.switch --name main-bots`). The installer tries this for you when Herdr is running.

### Manual install

1. Copy the three folders in `mods/` to `~/.config/herdr-app/mods/`.
2. Copy `layouts/main-bots.json` to `~/.config/herdr-app/layouts/`.
3. `herdr-app check mods/bots` should pass; then switch layout as above.

### Update and uninstall

```sh
git pull && ./install.sh     # update
./install.sh --uninstall     # removes the mods and the layout; your bots stay
```

Uninstall never touches `~/.herdr/bots` (your bots), `~/.herdr/bots-state` or `~/.herdr/bot-groups`.

## First bot

1. In the sidebar's **Bots** section press **+**, pick a template or start from blank, give it a name and an agent.
2. Open it: its view covers the work area, with the chat in the middle and Home / Soul / Memory / Settings on the right.
3. Claude Code asks "trust this folder?" the first time a bot starts in its folder. The mod shows a **Trust and start** card; you answer it, never the mod.
4. Use **Settings** for the model, effort, permissions, *Look around* and *Memory upkeep* (both **off** until you turn them on, because each run uses your plan).

## Where things live

| What | Where |
| --- | --- |
| A bot | `~/.herdr/bots/<slug>/` (`SOUL.md`, `MEMORY.md`, `items/`, `automations/`, `workers/`, ...) |
| The mod's own state for a bot | `~/.herdr/bots-state/<slug>/` |
| Group rooms | `~/.herdr/bot-groups/` |
| Deleted bots | `~/.herdr/bots-removed/` (deleting moves the folder, it does not erase it) |

## Safety notes

- A bot with **Full access** edits files and runs commands without asking. Give it only to bots you trust, with folders you are happy for them to change. The permission levels are in each bot's Settings.
- Bots never get your secrets from this mod. Do not put API keys in `SOUL.md`, `MEMORY.md` or `tools.json`: those are plain files. The memory guard refuses lines that look like secrets, but it is a guard, not a vault.
- *Look around* runs read-only (a hook allows only a few `gh` and `git` read commands).

## Troubleshooting

- **The layout shows no Bots list:** the layout is not `main-bots`; press cmd-shift-l.
- **`herdr-app check mods/bots` fails or a `*.error` file appears next to a file:** Herdr keeps the last good version and writes why there. Mods are tied to the Herdr version they were built against (0.1.18).
- **Clicking an agent or space does not leave a bot's view:** the layout must use `bots-agents` and `bots-spaces`, not Herdr's own `agents` and `spaces`. Re-run `./install.sh`.
- **Escape hatch:** `ctrl-alt-shift-escape` always returns to Herdr's default layout.

---

## Hướng dẫn cài đặt (Tiếng Việt)

**Herdr Bots** thêm "Bots" của Orca vào Herdr: mỗi bot là một agent (Claude Code, OpenCode, ...) chạy nền, có *soul* (tính cách), *memory* (trí nhớ), bảng việc và lịch chạy.

**Yêu cầu:** macOS hoặc Windows (Windows cần Git for Windows, chạy `install.sh` trong Git Bash), app Herdr (đã mở ít nhất một lần để có `~/.config/herdr-app`), Claude Code (`claude`) đã đăng nhập và nằm trong `PATH`.

**Cài:**

```sh
git clone https://github.com/Association-of-stupid-people/herdr-bots.git
cd herdr-bots
./install.sh            # chép file vào Herdr; chạy lại để cập nhật
# hoặc ./install.sh --link  để dùng symlink, sửa trong thư mục này là Herdr thấy ngay
```

Script chép `mods/bots`, `mods/bots-agents`, `mods/bots-spaces` vào `~/.config/herdr-app/mods/` và `layouts/main-bots.json` vào `~/.config/herdr-app/layouts/`. File cũ bị thay sẽ được giữ lại dạng `*.bak-<giờ>`.

**Bật:** trong Herdr nhấn **cmd-shift-l** đến khi thanh bên trái có mục **Bots** (hoặc chạy `herdr-app do layout.switch --name main-bots`).

**Tạo bot đầu tiên:** bấm **+** ở mục Bots, chọn template (hoặc để trống), đặt tên và agent. Lần đầu bot chạy trong thư mục của nó, Claude Code sẽ hỏi "trust this folder?": bạn tự bấm **Trust and start** trên thẻ của mod.

**Gỡ:** `./install.sh --uninstall` (bot của bạn trong `~/.herdr/bots` được giữ nguyên).

**Lưu ý an toàn:** bot đặt quyền **Full access** sẽ sửa file và chạy lệnh mà không hỏi, chỉ cấp cho bot bạn tin. Đừng ghi API key vào `SOUL.md`, `MEMORY.md` hay `tools.json`.

**Sự cố thường gặp:** không thấy mục Bots → chưa ở layout `main-bots` (nhấn cmd-shift-l). Bấm agent/space mà không thoát khỏi view bot → chạy lại `./install.sh`. Kẹt giao diện → `ctrl-alt-shift-escape` quay về layout mặc định.

## License

MIT, see [LICENSE](LICENSE). The mascot art, the bot templates and parts of the rules text in `mods/bots` come from [Orca](https://github.com/stablyai/orca) (MIT, Copyright (c) 2026 Lovecast Inc.); details in [mods/bots/mascots/NOTICE.md](mods/bots/mascots/NOTICE.md). `mods/bots-agents` and `mods/bots-spaces` are modified copies of mods that ship with Herdr.
