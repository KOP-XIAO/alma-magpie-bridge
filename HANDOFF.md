# Alma Magpie Bridge 维护交接

## 接手时先确认版本

本文对应本地 0.6.0。根目录现直接包含 `manifest.json`（`id: "alma-magpie-bridge"`、`name: "Alma Magpie Bridge"`、`main: "alma-plugin/main.js"`），整仓即为自包含 Alma 插件；完整源码应包括 `manifest.json`、`native/ActionPopover.swift`、`native/FloatingPanel.swift`、`src/service-manager.mjs`、`src/mod-sync.mjs`、`alma-plugin/action-popover.mjs`、`alma-plugin/floating-panel.mjs`、`tests/plugin.test.mjs`、`scripts/ci-check.mjs` 和本文。跨设备只携带源码或在 Alma 中通过 GitHub URL 安装，另一台 Mac 使用自己的网关配置、Alma 登录和本地构建缓存。

## 在另一台 Mac 安装与双模式运行

### 方式一（推荐）：在 Alma 插件面板直接安装与更新

1. 打开 **Alma → Settings → Plugins**，粘贴 `https://github.com/KOP-XIAO/alma-magpie-bridge` 安装。Alma 会将整个仓库安装到 `~/.config/alma/plugins/alma-magpie-bridge/` 并显示 **Alma Magpie Bridge 0.6.0**。
2. 首次启动默认采用 **内置 Bridge 模式**（随插件激活自动监听 `127.0.0.1:3426`，退出/刷新自动释放端口），若无 routing mod 可直接在 Magpie 菜单点击 **Sync herdr-magpie Mod**。
3. 如需在**关闭 Alma 时也保持 `127.0.0.1:3426` 与 `alma-magpie pip` 可访问**，可在 Magpie 菜单选中 **Keep Running Without Alma**（或开启设置项 `almaMagpie.keepBridgeRunning`）。插件会使用系统 Node（避开 `Alma.app` 内私有 runtime）把后台 LaunchAgent 指向插件目录自身的 `bin/alma-magpie.mjs`，并在后续通过 Alma 插件面板升级后自动平滑重启后台服务。
4. 点击 Magpie 菜单中的 **Check for Updates** 或 **Alma → Settings → Plugins → Update** 即可完成面板、Bridge 服务端与原生浮窗的联动更新。

### 方式二：从本地开发目录手工安装

需要 macOS、Node.js 20 或更高版本、Alma 和已安装的 Herdr routing mod。状态栏菜单在 macOS 上通过 `native/ActionPopover.swift`（`MagpiePopover`）在点击处上方弹出与 Alma 对话栏选择器视觉一致的紧凑浮层（读取 `/api/settings` 与 `/api/plugin-themes` 对齐配色、字号、8pt 圆角与柔和蓝色 hover 态），若非 macOS 或原生编译失败则自动回退至 `ui.showQuickPick`；Check for Updates 检测到本地安装缺少 `installUrl` 时会自动保留配置并从 GitHub 重装以恢复原生一键更新能力；独立浮窗与原生 Popover 均依赖 Apple Command Line Tools，可用 `xcrun --find swiftc` 检查。

```sh
node --version
xcrun --find swiftc
npm run ci
# 仅在缺少 routing mod 时运行下一行
node bin/alma-magpie.mjs sync-mod
node bin/alma-magpie.mjs install-plugin
node bin/alma-magpie.mjs install-service
node bin/alma-magpie.mjs doctor
```

执行 `install-plugin` 会将整套插件安装至 `${ALMA_PLUGINS_DIR:-$HOME/.config/alma/plugins}/alma-magpie-bridge` 并自动移除旧目录 `alma-magpie-status`。在 Alma 的 **Settings → Plugins → Refresh** 刷新后，面板显示 **Alma Magpie Bridge 0.6.0**。

## 界面及责任边界

| 入口 | 所属组件 | 维护位置 |
|---|---|---|
| Magpie → Sidebar / `open` | 打开 Alma 的工作区 Browser，使用公开的 Alma CLI 和可访问性按钮 | `alma-plugin/main.js`、`alma-plugin/open-preview.mjs` |
| Magpie → Floating Window / `pip` | 独立 AppKit `NSPanel` 内直接渲染网页，可交互、可拖动和调节大小 | `native/FloatingPanel.swift`、`alma-plugin/floating-panel.mjs` |
| Browser 工具栏的 PiP | Alma 内置网页镜像，窗口编号和层级由宿主管理 | 在 Alma 侧诊断 |
| Alma 内置 Herdr 标签 | 独立的聊天界面；可配合独立浮窗使用 | 未发现向该页直接注册状态按钮的公开接口 |
| 独立 Herdr 的 Routing 面板 | Herdr 的 Magpie 布局和 routing mod | 上游 `dorokuma/herdr-magpie` |

桥接服务用 `src/server.mjs` 提供本地网页并加载 upstream routing mod。`src/web/` 将其渲染为 DOM。默认 bridge 端口 3426，默认网关端口 3425。访问控制、命令校验和文件路径校验集中在 `src/host-guard.mjs` 及服务端；改动界面时遵循现有接口。

独立浮窗的宽度跟随可见 Browser 或本机上次测得的宽度，回退为 420 点；一旦用户手动拖动或缩放窗口，`UserDefaults` 会持久化窗口位置与尺寸并在多显示器变化时自动裁剪进可见区。无记录时的初始高度按鼠标所在显示器的 `visibleFrame` 计算，顶部留 12 点，底部在 macOS Dock 上方留 6 点，适用于 Dock 位于其他边缘或自动隐藏的情况。底边高 24 点，顶部带 0.5pt 细分隔线，左侧为圆形置顶图钉开关（默认置顶），中央可拖动、双击可重置默认位置尺寸，右侧为低饱和单色圆形关闭按钮（悬停时高亮为 macOS 珊瑚红）；窗口也支持 `Esc` / `⌘W` 关闭和 `⌘R` 刷新，主题与网页 `#alma-theme-pill` 自动联动。外部链接通过系统默认浏览器打开。只读的 AX 测量在 `pip` 路径使用 1.2s 短超时，失败时迅速回退缓存打开浮窗。`pip` 直接渲染独立浮窗，不会主动切换当前 Alma 标签。

## 插件热升级与实时通知（0.5.0）

Alma 的 Refresh 会重新导入插件入口，但 Node 可能继续复用相同 URL 的依赖模块。0.3.0+ 在 [alma-plugin/main.js](alma-plugin/main.js) 与 [alma-plugin/open-preview.mjs](alma-plugin/open-preview.mjs) 中动态拼接根目录 `manifest.json` 版本号与模块 `mtimeMs`；同时插件优先订阅 `/api/events` SSE（按单调 `seq` 去重以防突发告警丢失），断线期间由 3 秒 `/api/status` 轮询无缝兜底。bridge 服务重启时，前端通过 `bootId` 变化与 `403` 自动重连新 `sessionToken`，升级新构建的 `Magpie.app` 前也会优雅停止旧 hash 的浮窗进程。升级验收应保留原 Alma 进程：先用 CLI 打开演示浮窗，再实际通过点击 **● Magpie** 触发的 `ActionPopover`（或回退 QuickPick）选择 **Floating Window** / **Close Floating Window**，确认同一独立窗口切回本机实时路由；若刚升级完浮窗代码，确认新浮窗正常启动并显示最新底边圆形关闭按钮与图钉联动。`install-plugin` 会预编译 `FloatingPanel` 与 `ActionPopover`，并在编译新版本后清理同级过期 hash 缓存。

## 文件落点

- 开发目录是源代码。通过 Alma Settings → Plugins 安装时，插件落点为 `${ALMA_PLUGINS_DIR:-$HOME/.config/alma/plugins}/alma-magpie-bridge`（自带完整 `manifest.json`、`src/`、`native/`、`bin/`、`alma-plugin/`）。旧目录 `alma-magpie-status` 在迁移时清理。
- 独立辅助程序按源代码与架构生成缓存，分别位于 `~/Library/Caches/org.alma-magpie.FloatingPanel/` 与 `~/Library/Caches/org.alma-magpie.ActionPopover/`。跨设备重新构建即可。`~/Library/Caches/alma-magpie-bridge/last-dock.json` 仅保存本机尺寸。
- LaunchAgent 是 `~/Library/LaunchAgents/com.alma-magpie.bridge.plist`（可选“Keep Running Without Alma”启用），服务日志是 `~/Library/Logs/alma-magpie-bridge.log`。本次验证的 Alma 版本将插件激活日志写入 `~/Library/Application Support/Alma/logs/native.log`。

## 回归验收

1. 运行 `npm test`。HTTP/SSE 测试需要回环网络。若测试仅报 `connect EPERM 127.0.0.1`，在允许本机回环的测试环境复测。
2. 打开 Alma 标签，关闭工作区 Browser，再运行 `node bin/alma-magpie.mjs open --demo`。检查原生 Browser 中的 Magpie 页面。再执行一次，侧栏应保持打开。用 `alma iab eval '({width:innerWidth,height:innerHeight})'` 记下内容尺寸。
3. 选择 **Magpie → Floating Window**，或运行 `node bin/alma-magpie.mjs pip --demo`。确认窗口所属应用为 `org.alma-magpie.FloatingPanel`，并检查路由、配额、请求列表实际出现在窗口。应以实际网页内容可用区域核对尺寸。
4. 切到 Alma 内置 Herdr，连续点击输入框两次。验证输入焦点留在 Herdr，浮窗保持可见。`alma cu windows org.alma-magpie.FloatingPanel --json` 可检查窗口 ID 和尺寸；需要验证遮挡时，使用 macOS 屏幕窗口列表核对层级和前后顺序。再次运行 `pip` 应复用同一窗口。`alma iab pip status` 只描述宿主镜像。
5. 在已有历史路由告警时刷新插件。日志应显示插件完成激活，已有告警保持静默。后续新告警应按通知设置提示。单元测试用模拟数据覆盖这两种情况，无需制造真实网关故障。
6. 去掉 `--demo` 切回实时数据。用 `status` 检查 bridge 状态，用窗口实际内容确认渲染；二者需要分别验证。

## 请求行和字号回归（0.2.3）

停靠 Browser 和独立浮窗使用同一网页。缩放窗口只改变可用布局空间，字号按原本的文本层级保持固定，时间为 11 CSS 像素。请求首行保留状态点和完整 `HH:mm:ss`，空间不足优先省略路由与模型徽标，其他过长的标签也可以收缩。路由详情继续通过点击请求行查看。不要恢复按视口宽度对整个网页做 `transform: scale()` 的实现。

使用实际网关产生的较长路由徽标测试，在默认约 299 点宽和更窄的窗口中，测量时间元素右边界是否在请求行内。再拉宽窗口，确认字号保持不变，额外空间分配给内容。时间 DOM 中有完整文字并不能证明未被裁切，需核对几何和实拍。

## 0.2.2 布局与悬停回归

在 299 点宽的 Browser 和独立浮窗中，收起的 Agent Quota 应只有标题行和一行提供商。使用横向滚动查看剩余标签，点击展开后检查账号列表和拖动排序。不要给 `#quota-summary-clip` 添加换行规则。信息卡需要允许鼠标命中下方标签；重绘时保留最后的真实指针位置，鼠标离开或标签被移除后清理提示框。桌面验证时让鼠标停在同一标签上跨过多个数据刷新周期，再移出，分别检查卡片的稳定位置和消失。本机实测 Alma 在同一个 299 点宽的窗口、同样六个提供商下，摘要从 4 行、80 点降到 1 行、14 点。浏览器实测保持悬停跨 8 次重绘时只触发一次进入，移出后卡片关闭。

状态菜单在点击位置附近由 AppKit `NSMenu` 显示。Sidebar 与 Floating Window 分别使用系统侧栏和画中画图标。macOS 27 默认可能隐藏 `NSMenuItem.image`。构建时保留 `preferredImageVisibility` 的可用性检查，并使用 `.visible` 对应的值。实测时同时检查菜单截图、按 Esc 取消和实际选项分派；单元测试不能证明菜单在宿主上的屏幕位置。

## 本机实测（2026-11-28）

`Floating Panel` 最初 0.2.1 时使用 14 点底边（0.2.4 起底边调整为 22 点，0.3.0 增加了左侧置顶开关与双击重置）；在 Alma 0.4.1253 上，原生 PiP 可通过 macOS 辅助功能调整大小。屏幕窗口列表显示它与 Alma 主窗口同处 layer 0，主窗口可以排在 PiP 之前并将其遮挡。`AXRaise` 只改变当时的前后顺序。现有 Alma CLI 和可访问性窗口控件未提供持续浮动的层级开关。0.2.1 的菜单仅提供 Sidebar 和 Floating Window，后者使用无标题栏的独立窗口。初始网页内容尺寸匹配侧栏，窗口外框额外包含底边。浏览器工具栏内置 PiP 仍由 Alma 管理。本机 Settings → Plugins → Refresh 已从 0.2.0 刷新到 0.2.1。实点单个 Magpie 入口可见 Sidebar 和 Floating Window 两项。实选 Floating Window 后，已有的演示窗口在同一窗口编号下切换为实时数据，未调用 CLI 代替选择。0.2.1 的 20 项 Node 回归测试通过。用已安装 CLI 打开独立浮窗，当时（14 点底边）实测网页内容为 299 × 746 点，加底部拖动区后窗口外框为 299 × 760 点，屏幕窗口层为 3。

**0.2.0 历史验证**

Alma 0.4.1251、Apple Silicon。19 项 Node 测试通过。在 Settings → Plugins 中实际点击 Refresh，插件从 0.1.0 更新为 0.2.0，无需重启。使用独立目录解压本地交接包并运行 `install-plugin`，已验证清单、插件入口和 Swift 源码均随包安装。原 Alma PiP 与主窗口均在 macOS 普通窗口层（layer 0）；复现连续两次点击后原窗口仍在，但键盘焦点回到主窗口。单独抓取 PiP 的画面仍有实时数据，无法仅据此确定用户之前那次窗口是否被完全遮挡。

0.2.0 实测 Browser 内容区为 299 × 746 CSS 像素，独立窗口内容为 299 × 746 点，含系统标题栏的外框为 299 × 778 点。切到嵌入式 Herdr 后分别点击空输入框两次，未发送文本。屏幕上可见的窗口列表中，独立窗口始终处于 layer 3，排在 layer 0 的 Alma 主窗口前方，窗口 ID 和位置保持不变。其他屏幕尺寸、宿主版本与全屏应用仍应按上面的步骤复测。

## 常见问题

- **点击 Refresh 后出现 `Magpie Request Failed … (499)`**：检查 Alma 日志里的插件激活结果，再检查路由请求。0.1.x 每次激活都可能重新转发上次告警；0.2.0 以首次成功轮询为基线。后续弹出的新 499 仍是需要单独查看的请求事件。
- **浮窗很小，或标题是 Alma PiP**：核对是否点了网页工具栏里的 PiP。用 **Magpie → Floating Window** 或 CLI 的 `pip` 打开项目自己的浮窗。
- **独立窗口无法载入**：先用 `status` 确认 bridge 运行，核对本机回环 URL 与端口。恢复后点击浮窗的 **Try Again**。编译错误先核对 `xcrun --find swiftc` 和当前 SDK。
- **更新和回退**：保留现有工作副本和本机配置，从需要的源码版本重新运行 `install-plugin`，在 Alma 刷新插件。切换运行目录或服务端版本时重新安装 LaunchAgent。恢复旧版本前关闭现有独立浮窗。`uninstall-service` 只移除本项目的后台服务。
