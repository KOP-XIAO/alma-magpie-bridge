# alma-magpie-bridge

Zero-dependency local **GPUI-to-DOM shim & loopback bridge** that renders unmodified [`herdr-magpie`](https://github.com/dorokuma/herdr-magpie) (`mods/routing/main.js`) directly inside macOS **Alma** (Preview side panel / Picture-in-Picture float + optional StatusBar plugin).

> Because the bridge loads `mods/routing/main.js` directly at runtime with only a 3-line import rewrite, updates to `herdr-magpie` apply immediately via hot-reload without maintaining a second UI codebase.

| Dark Mode (Demo Stage & Expanded Quota) | Light Mode (Quota Hover Card) |
| :---: | :---: |
| <img src="assets/demo-dark.png" width="320" alt="Magpie dark theme inside bridge" /> | <img src="assets/demo-light.png" width="320" alt="Magpie light theme inside bridge" /> |

---

## Architecture

```
~/.config/herdr-app/mods/routing/main.js   (unmodified herdr-magpie mod)
                 │  runtime ES import rewrite only
                 ▼
┌─────────────────────────────────────────────────────────────┐
│ alma-magpie-bridge  (http://127.0.0.1:3426)                 │
│  • src/web/gpui-kit.mjs   GPUI VNode + PathBuilder → DOM/SVG│
│  • src/web/herdr.mjs      exec / readTextFile / theme / notify
│  • src/server.mjs         Loopback HTTP + CSRF + SSE reload │
│  • src/host-guard.mjs     Allowlisted CLI/curl + path guard │
└─────────────────────────┬───────────────────────────────────┘
                          │
        ┌─────────────────┴─────────────────┐
        ▼                                   ▼
 Alma Preview / PiP Panel       alma-plugin/ (StatusBar badge)
 (`alma iab goto` / `pip show`) (`~/Library/Application Support/Alma/plugins/`)
```

---

## Installation (macOS)

Requires **Node.js >= 20**, **git**, **curl**, and **Alma** (plus **Magpie** gateway running locally or configured in `mods/routing/config.json`).

### One-line Install

```bash
curl -fsSL https://raw.githubusercontent.com/KOP-XIAO/alma-magpie-bridge/main/install.sh | bash
```

Optional environment overrides when running `install.sh`:
- `HERDR_MAGPIE_REPO=dorokuma/herdr-magpie` (or a fork such as `KOP-XIAO/herdr-magpie`)
- `HERDR_MAGPIE_REF=main` (or another branch/tag)

### Manual Install

```bash
git clone https://github.com/KOP-XIAO/alma-magpie-bridge.git ~/.local/share/alma-magpie-bridge
mkdir -p ~/.local/bin
ln -sf ~/.local/share/alma-magpie-bridge/bin/alma-magpie.mjs ~/.local/bin/alma-magpie

# Optional if herdr-app is NOT installed on this Mac:
alma-magpie sync-mod

# Optional: install Alma StatusBar status indicator plugin
alma-magpie install-plugin

# Start automatically in background via macOS LaunchAgent
alma-magpie install-service
```

---

## Daily Usage

1. Start (or install background LaunchAgent once):
   ```bash
   alma-magpie install-service   # auto-starts on login at http://127.0.0.1:3426
   # or run in foreground:
   alma-magpie start
   ```
2. Open the **Preview** panel in macOS Alma, then attach Magpie:
   ```bash
   alma-magpie open   # open inside Alma Preview panel
   alma-magpie pip    # float Picture-in-Picture over Alma (e.g. alongside Herdr view)
   ```
3. To update `herdr-magpie` on a Mac without `herdr-app`:
   ```bash
   alma-magpie sync-mod
   ```
   The running bridge detects the file change and hot-reloads connected Alma panels automatically.

### CLI Commands

- `alma-magpie start [--port 3426] [--mod-dir PATH] [--magpie-url URL] [--demo]`
- `alma-magpie open [--port 3426] [--demo]`
- `alma-magpie pip [--port 3426] [--demo]`
- `alma-magpie sync-mod [--repo dorokuma/herdr-magpie] [--ref main] [--dest PATH]`
- `alma-magpie install-service [--port 3426] [--mod-dir PATH] [--demo]`
- `alma-magpie uninstall-service`
- `alma-magpie install-plugin`
- `alma-magpie status [--port 3426]`

---

## Security Boundaries

- **Loopback-only HTTP listener** (`127.0.0.1`) with strict `Host` validation (anti-DNS-rebinding).
- **Per-process 256-bit CSRF token** injected at bootstrap (`X-Alma-Magpie-Token` required on all `POST /api/*` routes).
- **Strict exec allowlist (`shell: false`)**: `providers.json` discovery reads inside Node directly without a shell; `magpie` CLI invocations parse strictly quoted args and execute the `magpie` binary directly; `curl` permits `http(s)://` URLs and safe `-o /dev/null` only.
- **Scoped file reads**: `readTextFile` is restricted to the resolved `mods/routing` directory.

---

## Tests

```bash
npm test
```
