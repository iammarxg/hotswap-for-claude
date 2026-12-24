# Changelog

All notable changes to **HotSwap for Claude** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) (`x.y.z` where `x` = Major/breaking milestones, `y` = New features, `z` = Bug fixes).

---

## [Unreleased]

### Fixed
- The right side of the active account's card is no longer cut off when another account has a long name, or when the side panel is narrow.

---

## [v2.0.1] - 2026-12-24

### Changed
- **Firefox asks before a chat or an account name leaves the browser.** When you connect an AI service or an alert service, Firefox now names the kind of data that goes there. You can take it back at any time under "Permissions and data" of the add-on, and it is given back when you disconnect the last service. If you connected one before, HotSwap asks at the next handoff.
- New versions now go to the Chrome Web Store and Firefox Add-ons together with the release on GitHub. Each store still checks them first, so they can take some days to arrive.

---

## [v2.0.0] - 2026-12-24

HotSwap rebuilt from the ground up. Your accounts, settings, Gemini key and theme carry over by themselves, and backups made with any earlier version can still be restored.

### Added
- **Dashboard.** A full page with usage over time for every account, the chats of all your accounts in one searchable list, connections and settings. Read or copy a chat of any account without switching to it, or save many at once as text.
- **More AI services for handoffs.** Next to Google Gemini: Claude API, OpenAI, OpenRouter, Groq, Mistral, DeepSeek, xAI, Together AI, Cerebras, Fireworks AI, Cohere, Ollama and LM Studio on your own computer, and any other OpenAI-compatible service. The text appears while it is written, with four ready-made prompts and room for your own.
- **Continue in another account.** HotSwap switches, opens a new chat and puts the handoff in the message box. You press send.
- **Alerts where you want them.** Desktop, ntfy, Telegram, Discord, Slack or a webhook, for a limit that is reached, a limit that renews, a percentage you choose, and an account that needs a new sign-in.
- **Forecast.** Accounts show when a limit will be reached if you go on at the same pace.
- **Export as ZIP, Markdown, web page, JSON or plain text,** or copy the conversation.
- **More ways in:** side panel (sidebar in Firefox), right-click menu, `hs` in the address bar, usage on the toolbar button, an optional account button on claude.ai, and new shortcuts.
- **Safety nets:** undo after removing an account, a question before an unsaved login would be lost, and a reminder when your backup is old.

### Changed
- New design in black and white, dark or light, with the warm Claude colours of 1.x as an option. Tabs, choices, bars and lists slide to their new place instead of jumping, and stay still if your system asks for less motion.
- Usage of other accounts is now read without touching your login. Earlier versions swapped the cookies for each reading, which could disturb open Claude tabs.
- After a switch, HotSwap opens Claude where the new account can use it. Chats of the previous account are no longer reloaded into an error page.
- Plans and limits are shown as Claude reports them, including limits for single models and extra usage.

### Fixed
- Encrypted backups could not be created any more once background refresh had run.
- Backups made with v1.0.0 to v1.3.0 were refused as "wrong password".
- Signing in to another account by hand could overwrite a saved account.
- Quick switch could choose an account whose weekly limit was already reached.
- A plan that could not be read was saved and shown as Free.
- Background refresh changed the order of recently used accounts.

### Security
- Keys of AI services and addresses for alerts stay in an encrypted store that only the background part of HotSwap can open.
- Access to a service is asked for when you connect it and given back when you disconnect it. Installing or updating asks for nothing new.

---

## [v1.3.2] - 2026-10-24

### Changed
- Rebuilt chat exports for Claude's redesigned UI, including complete long conversations and the branch currently displayed.
- Export tasks continue after the popup closes, with progress, cancellation and a detailed report. Missing content or files are saved in a clearly marked `_INCOMPLETE` ZIP.

### Fixed
- Removed document-start download suppression and browser-wide export download cancellation so ordinary manual downloads retain native behavior.
- Recover original uploads and generated files, including HTML, JavaScript, CSS, Markdown, PDF, PowerPoint, images, ZIP, XPI, batch and shell scripts.
- Preserve repeated messages, code whitespace, tables and distinct files sharing a name. Retry interrupted file reads and reserve ZIP space for the transcript and failure report when files exceed capacity.
- Coordinate account/session refreshes with running exports to keep reads bound to the source account.

After updating, reload existing Claude tabs to remove the old page's download hooks.

---

## [v1.3.1] - 2026-10-15

### Changed
- New account backups use format v2 with AES-256-GCM, an authenticated header, and NFKC password normalization. Creation requires a confirmed password of at least 12 characters and shows an advisory strength warning; existing v1 and plaintext backups remain readable without automatic rewriting.
- Restore validates file size, format, parameters and cookie payloads, then shows account labels/count and requires confirmation before adding accounts. Older backups show a notice recommending manual re-export; wrong passwords, damage and tampering share one error message.

### Fixed
- Removed credential-bearing cookie restore logs and clear backup password fields even when export validation fails.
- Fixed Firefox backup downloads by using an extension-owned Blob URL and releasing it after completion or failure.

---

## [v1.3.0] - 2026-10-15

### Added
- Encrypted Gemini API key storage in the background using AES-256-GCM and a non-exportable browser key. Existing keys migrate automatically; atomic IndexedDB writes preserve saved credentials across interrupted writes and browser restarts.
- Added password-protected account backups using local AES-256-GCM encryption and PBKDF2-SHA-256 key derivation. Backup creation requires a confirmed password of at least 4 characters; HotSwap never saves it.
- Added password-based restore for encrypted backups while retaining support for older unencrypted JSON backups. Wrong passwords or damaged encrypted files leave existing accounts untouched.

### Removed
- Removed the Fleet summary and its misleading exhaustion status from the Accounts tab.
- Removed account color tags, the color picker, and avatar tinting; account pinning remains available.

### Changed
- Rewrote the README around current features with refreshed images and version-neutral links. Added Firefox listing screenshots and separate browser store asset kits.
- Redesigned both promo images with flat account cards and switching arrows. Refreshed the store description to cover current features in under one minute of reading, including optional Gemini handoffs and their data sharing.
- GitHub Actions releases now validate tags against the extension manifest and attach release-specific notes and the full changelog. Manual workflow runs build without publishing.
- Simplified Accounts while preserving existing per-account percentages, progress bars, usage colors, and reset countdowns.
- Made store images reusable across releases by removing visible version labels, and updated the example accounts to show Claude Free and Claude Pro.

### Fixed
- Settings now shows the complete directory from the last successful chat export, including custom download locations. Export confirmation uses the browser's actual final filename.
- Gemini authentication now uses the API key request header rather than including the key in the URL.
- Fixed lowercase plan names on saved accounts. Current and saved accounts now use the same plan-name formatting, including Max multipliers, without capitalizing the usage timestamp.

---

## [v1.2.2] - 2026-09-22

### Added
- Added a guided first-account flow for saving the current Claude login or opening a clean sign-in.

### Changed
- Aligned the Claude Light and Claude Dark theme tokens with the live Claude interface.

### Fixed
- Restored vertical scrolling in constrained Firefox popups.
- Loaded the Firefox background script as an ES module so popup messages reach it.

---

## [v1.2.1] - 2026-09-21

### 🐛 Fixed & Improved

- **Fixed Hanging "resets soon" Quota Indicator**: Eliminated the bug where expired cooldown timers permanently displayed `100% · resets soon`. As soon as a limit's `resetsAt` timestamp has elapsed, `formatResetsIn()` immediately clears the countdown label and the quota is automatically normalized back to `0%` (Ready) across all account views.
- **Instant Cooldown Normalization**: Expired 5h session and weekly limits are evaluated as `0%` usage across the popup and background routines without requiring manual refresh clicks or risky cookie swaps.
- **Fleet Capacity & Quick-Switch Auto-Recovery**: Fleet Capacity overview now immediately counts reset accounts as **Ready** (`ready++`) rather than stuck in Exhausted, and `quick-switch-1` (`Alt+Shift+1`) promptly recognizes newly reset accounts as eligible candidates with 100% free capacity.
- **Background Storage Persistence**: The 5-minute quota monitor alarm and `GET_PROFILES` handler persist the `{ percentage: 0, resetsAt: null }` state to `chrome.storage.local` after dispatching any pending desktop notifications.
- **Live Popup Countdown & Auto-Reset Ticker**: Added a 30-second live background ticker in the popup that dynamically updates countdown labels (e.g. "resets in 5m" → "resets in 4m") and automatically re-fetches profiles if a cooldown passes while the popup is open, flipping the UI straight to `0%`.
- **Free Plan Post-Reset Fallback**: Fixed SSE limit fallback so Free-tier accounts whose cooldown window passed reset gracefully to 0% rather than displaying "Send a message to view limits".

---

## [v1.2.0] - 2026-09-16

### ✨ Added

- **🔔 Desktop Reset Notifications** — Get an OS-level push notification when an exhausted account's 5-hour session quota resets and is ready again. Polls every 5 minutes using the `chrome.alarms` system; uses a "seen" ledger so each reset event fires exactly once. Toggle on/off from Settings → Notifications.

- **🏷️ Account Color Tags** — Assign one of 8 color swatches to any saved account for quick visual identification. Click the 🎨 button on any account row to open an inline color picker; color is displayed as a tinted avatar background and a small colored dot. The color persists across popup opens and is stored per-profile.

- **📌 Account Pinning** — Pin any saved account to the top of the list so your most-used accounts never scroll out of reach. Click the 📍 button to pin; 📌 to unpin. Pinned accounts sort to the top in both the popup list and keyboard-shortcut cycling order, with a subtle left-border accent to distinguish them.

- **⚡ Fleet Capacity Overview** — A compact aggregate status bar appears at the top of the Accounts tab when 2+ accounts have session data: shows how many accounts are **ready** / **limited** / **exhausted**, the soonest reset countdown, and average free capacity across the fleet. Hidden automatically when you only have one account.

### 🔒 Permissions
- Added `notifications` permission to `manifest.json` to enable `chrome.notifications.create()` for desktop alerts. Users will be prompted once on the next extension update.

---

## [v1.1.2] - 2026-09-03

### 🐛 Bug Fixes & Stability
- **Fixed Attachment Packaging**: Image and code attachments are now saved directly inside the `.zip` archive under `attachments/` alongside `transcript.md` instead of saving loose files.
- **Suppressed Stray Downloads & Save Prompts**: Suppressed native browser "Save As" prompts and duplicate loose file downloads during export.
- **Strict Checkbox Enforcement**: Unchecking "Download & save real files in ZIP" now strictly skips all file downloads.
- **Eliminated Duplicate Downloads**: Fixed an issue where the same attachment was downloaded 3–5 times per turn.
- **Fixed Background Worker Timeouts**: Added persistent keep-alive heartbeats to prevent extension timeouts during multi-file exports.

---

## [v1.1.1] - 2026-09-01

### 🐛 Bug Fix: Popup Progress Bar (Accounts Tab)
- Fixed progress bar in popup usage details that was broken after the v1.1.0 UI redesign.
- The `.usage-bar-track` and `.usage-bar-fill` elements were created as `<span>` tags, which are inline by default and don't respect `width: 100%` or `flex: 1`. Added explicit `display: block` to both elements.
- Updated `.usage-detail-row` to use `flex-direction: column` so the label row and the progress bar track stack vertically with the bar spanning full width.
- Fixed heat color classes — `.usage-bar-fill.cool` selectors didn't match because the JS generates `usage-cool` (with the prefix), so the fill rendered without any color.
- Added proper spacing between the label and percentage using `gap: 8px` on the flex container and non-breaking spaces around the `·` separator.
- Progress bar now correctly displays usage percentage for the current account in the Accounts tab.

---

## [v1.1.0] - 2026-08-31

### 🎨 Unified Theme Engine, Universal Gemini AI Summarizer & Lossless Chat Bundler

#### 🎨 Unified Theme Engine (3 Curated Palettes)
- **Midnight (Signature Default)**: High-contrast slate/obsidian palette (`#0d1117` / `#161b22`) with electric cyan & sapphire accents (`#58a6ff`).
- **Claude Light**: Authentic Claude.ai light mode aesthetic (`#f9f9f7` / `#fcfcfb` / `#ffffff`) with verified product tokens, blue primary CTA (`#2a78d6`), and clay accents (`#d97757`).
- **Claude Dark**: Authentic Claude.ai dark mode aesthetic (`#0b0b0b` / `#151515` / `#1a1a19`) with blue primary CTA (`#2a78d6`) and clay highlights.
- **Zero-Flash Bootstrap**: Synchronous pre-render theme bootstrap applying CSS custom variables instantly with 0ms FOUT.
- **Header Theme Toggle**: 1-click quick theme cycling button directly in the popup header.
- **Visual Theme Selector**: Settings tab features interactive theme cards with live color swatch indicators.
- **Typography Overhaul**: Standardized system font stack with aligned font-weight hierarchy (`600` titles, `500` labels, `400` body).

#### 🤖 Universal Gemini AI Context Handoff Summarizer
- **Native Gemini Integration**: Direct client-to-API summarization powered by Google's `gemini-3.5-flash-lite`.
- **Domain-Agnostic Context Handoff**: Generates high-density markdown briefs for any topic (coding, research, writing, business) structured to let a brand-new account resume work seamlessly:
  - 🎯 Core Objective & Topic
  - 📌 Context, Tools & Key References
  - 🚫 User Preferences, Constraints & Exclusions (including things the user explicitly does **NOT** want)
  - 💡 Key Decisions & Discoveries
  - 📦 What Was Produced / Accomplished
  - ⏭️ Current State & Next Steps (Handoff)
- **Zero File Download Overhead**: Summary extraction runs purely in memory (`skipDownloads: true`), leaving your system files untouched and copying markdown output straight to clipboard.
- **File & Code Content Option**: Optional inclusion of attached file and code artifact contents (capped at 30,000 chars) into the Gemini context window.
- **Local API Key Security**: User enters their own Gemini API key in Settings; stored securely in `chrome.storage.local` with zero telemetry.
- **Summary Hub & Preview Drawer**: Instant post-summarization hub with 1-click clipboard copy and collapsible markdown preview.

#### 📦 Lossless Chat Bundler & Workflow Enhancements
- **Separated Tool Suite**: `📄 Export Chat` (full offline ZIP backup) and `📋 Summarize Chat` (clipboard text summary) clearly distinguished.
- **Lossless In-Memory ZIP Bundler (`zip-builder.js`)**: Traverses virtualized chat DOM without truncation, auto-expands Claude 3.7 / extended thinking streams, and packages artifacts into a single `.zip` file with zero third-party dependencies.
- **Informative Settings UI**: Non-interactive save path display indicating the default destination (`Downloads/HotSwap-Claude-Exports/`).
- **Dynamic Shortcut Display**: Settings tab queries `chrome.commands.getAll()` live to render user's actual browser-configured keybindings.
- **Preference Persistence**: Checkbox toggles remember their state across popup sessions.
- **Hardened UI Message Bus**: Added timeout guards and `chrome.runtime.lastError` handling to prevent popup freezing.

---

## [v1.0.1] - 2026-08-23

### 🚨 Emergency Fix: Free Plan Usage Tracking

Anthropic's `GET /api/organizations/{orgId}/usage` endpoint returns HTTP 200 with all limit fields null and empty `limits: []` for accounts on the Claude Free plan. This release implements real-time usage extraction from chat completion streams and refused-send error responses.

#### ✨ Changes & Improvements
- **SSE Stream Interceptor**: Injected fetch hook in `blob-capture-init.js` intercepts `POST /api/organizations/{orgId}/chat_conversations/{chatId}/completion` and asynchronously extracts live 5-hour (`5h`) and 7-day (`7d`) usage windows from SSE `message_limit` events.
- **Refused Send (HTTP 429) Handling**: Extracts `message_limit` from 429 rate-limit responses and clamps session utilization to 100% when `status === "exceeded_limit"`, ensuring users see an accurate cap rather than stale under-reported usage.
- **ISOLATED World Bridge**: Added `sse-bridge-content.js` to cross the MV3 realm boundary and securely forward usage payloads to the background service worker.
- **Persistent Monotonic Cache**: Added `storeSseUsage` in `background.js` with an 8-day TTL and monotonicity protection against rounding jitter within the same reset window.
- **Graceful Fallback**: `fetchUsageForActiveSession()` falls back to unexpired SSE usage on `claude_free` accounts when the `/usage` endpoint reports null limits.
- **Informative UI Notice**: Popup displays `"Send a message on Claude.ai to view your current free-plan limits."` if no chat messages have been sent yet.

#### 🙏 Credits & Attribution
Special thanks and attribution to **[@lugia19](https://github.com/lugia19)** ([Claude-Usage-Extension](https://github.com/lugia19/Claude-Usage-Extension)) for the research and reference implementation of free-plan stream usage extraction and 429 refusal parsing:
- [`a398f5f`](https://github.com/lugia19/Claude-Usage-Extension/commit/a398f5fb1e82d7843251fbd26633b91b0a672d60) — *feat: tell free-plan users why the usage UI is empty*
- [`fccc98b`](https://github.com/lugia19/Claude-Usage-Extension/commit/fccc98b80996ad2970dccdfd0d87f8fc4d2bdc0e) — *feat: source free-plan usage from the completion stream*
- [`2eb00b6`](https://github.com/lugia19/Claude-Usage-Extension/commit/2eb00b679cc211bed9aa1cc230c810392dfa16f2) — *feat: read usage from a refused send, so the free plan sees its own limit*

---

## [v1.0.0] - 2026-08-21

### Initial Release
- Multi-account session switching on Claude.ai without getting logged out.
- Real-time 5-hour session and weekly usage quota tracking.
- Session keepalive with periodic background cookie refreshing.
- Single-turn and multi-turn chat export to Markdown with attachment handling.
- Keyboard shortcuts for rapid account cycling and least-used account switching.
