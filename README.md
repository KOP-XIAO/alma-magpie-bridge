# alma-magpie-bridge

Local **GPUI-to-DOM shim & loopback bridge** that renders unmodified [`herdr-magpie`](https://github.com/dorokuma/herdr-magpie) (`mods/routing/main.js`) in the **Alma** workspace Browser or in an independent floating macOS window. See [the maintainer handoff](HANDOFF.md) for local installation and verification across Macs.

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
 Alma Browser or Magpie.app     alma-plugin/ (Magpie menu)
 (WKWebView in an NSPanel)      (`~/.config/alma/plugins/` by default)
```

---

## Installation (macOS)

Requires **Node.js >= 20**, **git**, **curl**, and **Alma** (plus **Magpie** gateway running locally or configured in `mods/routing/config.json`).

The compact status menu and independent floating window need Apple Command Line Tools (`xcrun --find swiftc`). `install-plugin` prebuilds both the menu helper and the floating window helper (`Magpie.app`); if Xcode Command Line Tools are installed later, opening either entry compiles automatically.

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
2. In Alma chat, click **Magpie** to open a compact icon menu at the pointer, then choose **Sidebar** for the docked Browser or **Floating Window** for the always-on-top window. The same commands are available in a terminal:
   ```bash
   alma-magpie open
   alma-magpie pip
   ```
   **Keep open in this chat** pins the dock for that conversation. Docking uses the Alma Accessibility helper; if it cannot identify the Browser control, open the Browser tab manually. The floating window has no top title bar and remembers your moved/resized frame across launches (double-click the bottom bar to reset). Use the left pin button to toggle always-on-top, or the red close button (`⌘W` / `Esc`) in the bottom right (`⌘R` reloads the bridge view, and theme toggles synchronize automatically). The window stays visible while typing in the embedded Herdr tab. When no saved frame exists, the initial width follows the Alma sidebar, the last measured width, or a 420-point fallback, and initial height extends from below the menu bar to just above the macOS Dock. External links inside the panel open in your default browser. The Browser toolbar's built-in PiP button continues to use Alma's own mirror.

   For a native routing pane in the standalone Herdr app, select **Settings → Look → Layout → Magpie**, then **Routing**.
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
- `alma-magpie install-service [--port 3426] [--mod-dir PATH] [--magpie-url URL] [--demo]`
- `alma-magpie uninstall-service`
- `alma-magpie install-plugin`
- `alma-magpie doctor [--port 3426] [--mod-dir PATH] [--json]`
- `alma-magpie status [--port 3426]`

---

## Security Boundaries

- **Loopback-only HTTP listener** (`127.0.0.1`) with strict loopback `Host` and `Origin` validation (anti-DNS-rebinding & anti-cross-site probing) plus `Cross-Origin-Resource-Policy: same-origin` / `X-Content-Type-Options: nosniff`.
- **Per-process 256-bit CSRF token** injected at bootstrap (`X-Alma-Magpie-Token` required on all `POST /api/*` routes); connected panels auto-reload via SSE `bootId` detection if the bridge restarts.
- **Strict exec allowlist (`shell: false`)**: `providers.json` discovery reads inside Node directly without a shell; `magpie` CLI invocations parse strictly quoted args and execute the `magpie` binary directly; `curl` enforces an explicit flag/flag-value allowlist permitting `http(s)://` URLs and safe `-o /dev/null` only.
- **Scoped file reads**: `readTextFile` is restricted to the resolved `mods/routing` directory.

---

## Tests

```bash
npm test
```
