# HotSwap for Claude

**Switch Claude accounts. Keep your flow.**

Keep your Claude accounts side by side: switch with one click, see every usage limit, find and export any chat, and carry your work into the next account.

[![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-Install-blue?logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/hotswap-for-claude/nnpnmjhealgmnbinplmccegkecabcpdk)
[![Firefox Add-ons](https://img.shields.io/badge/Firefox_Add--ons-Install-orange?logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/en-US/firefox/addon/hotswap-for-claude/)

![HotSwap: all Claude accounts and their limits in one place](assets/screenshot_overview.png)

## What you can do

- **Switch accounts.** Save your Claude logins, then name, pin and search them. Switch with a click, a shortcut, the right-click menu, or `hs` in the address bar. One shortcut goes straight to the account with the most usage left.
- **See every limit.** Session, weekly and model limits with their reset times and a forecast, for all accounts at once. Reading them never touches the Claude tabs you have open. The dashboard shows how your usage developed.
- **Find any chat.** The dashboard lists and searches the chats of all your accounts. Read, copy or export one without switching.
- **Export conversations.** The open chat as a ZIP with transcript and files, or as Markdown, a web page, JSON or plain text. Or many chats of any account at once, as text. Exports need no AI service.
- **Hand your work over.** Let an AI service of your choice sum up a chat, then continue in another account. HotSwap fills the message box; you press send.
- **Hear about it in time.** Get alerts on your desktop, or through ntfy, Telegram, Discord, Slack or a webhook, when a limit is reached or renews, or when an account needs a new sign-in.
- **Back up with a password.** Move all accounts to another browser in one encrypted file. Backups of every earlier version can be restored. HotSwap never saves or recovers the password. See the [backup format](docs/security/backup-format.md).
- **Make it yours.** Dark, light or like your system, in black and white or warm Claude colors. Use it as a popup, a side panel or a full page.

Each Claude account keeps its own plan and limits. Switching does not move a conversation; exports and handoffs carry its content over.

### AI services for handoffs

Google Gemini, Claude API, OpenAI, OpenRouter, Groq, Mistral, DeepSeek, xAI, Together AI, Cerebras, Fireworks AI, Cohere, and any other OpenAI-compatible service. With Ollama or LM Studio, everything stays on your computer. You bring your own key; the service's terms and prices apply.

## Get started

1. Sign in to Claude, open HotSwap and choose **Save this account**.
2. Choose **Add an account**, sign in to the next one, and save it too.
3. Click an account to switch to it.

| Shortcut | What it does |
| --- | --- |
| **Alt + Shift + H** | Open HotSwap |
| **Alt + Shift + → / ←** | Next or previous account |
| **Alt + Shift + 1** | Account with the most usage left |

On a Mac, use **Option** for Alt. In your browser's shortcut settings you can change these and add keys for exporting the open chat and opening the dashboard.

## Take a look inside

### Accounts and usage

![The popup with the account in use, its limits and the other accounts](assets/screenshot_accounts.png)

### Dashboard

![The dashboard with usage over time](assets/screenshot_dashboard.png)

### Exports and handoffs

![Exporting a chat and handing it off to another account](assets/screenshot_chat.png)

If something in a chat could not be read, HotSwap says so, adds `INCOMPLETE` to the file name and lists what is missing in the export report. An export goes on when you close the popup.

### Themes and encrypted backups

![Themes and the password-protected backup](assets/screenshot_settings.png)

## Privacy

Accounts and settings stay in your browser. There is no analytics, no tracking and no server of ours. HotSwap talks to Claude, and to the services you connect yourself:

- **AI services** receive the chat you hand off, and nothing before you press the button. Firefox also asks you when you connect one.
- **Alert services** receive the text of an alert: the name you gave the account and what happened. If that name is an e-mail address, it is shortened.
- **Keys and addresses** of these services are encrypted with a key that never leaves the browser.

Exported chats are ordinary, unencrypted files. Backups contain logins, so keep the file and its password safe. Encryption on your computer does not protect against someone who controls your browser profile or device. The [threat model](docs/security/threat-model.md) explains the details.

[Privacy in full](PRIVACY.md), also on the [website](https://hotswap.jeddah.dev/privacy)

## Updating from 1.x

Accounts, settings, the Gemini key and your theme carry over by themselves. Reload Claude tabs that were open during the update. The browser stores can take some days to offer a new version; the [Releases page](https://github.com/iammarxg/hotswap-for-claude/releases/latest) always has the newest one.

## Build and load locally

Run the dependency-free packager with Python:

```sh
python package.py
```

It creates browser-specific ZIPs and unpacked folders in `dist/`.

- **Chrome / Chromium:** open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `dist/chrome/`.
- **Firefox:** open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `dist/firefox/manifest.json`.

Ready-made packages and their changelog are available on the [GitHub Releases page](https://github.com/iammarxg/hotswap-for-claude/releases/latest).

## Contributing

Start with [CLAUDE.md](CLAUDE.md) for shared contributor and agent guidance, then [the development guide](docs/development.md) for architecture, focused checks, browser-test prerequisites, and packaging caveats.

## Help and license

[Website](https://hotswap.jeddah.dev) · [Support](https://hotswap.jeddah.dev/#support) · [Email](mailto:support@jeddah.dev) · [Report an issue](https://github.com/iammarxg/hotswap-for-claude/issues)

Licensed under the [GNU Affero General Public License](LICENSE).

HotSwap for Claude is an independent project, not affiliated with, endorsed by, or sponsored by Anthropic.
