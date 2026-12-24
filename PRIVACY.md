# Privacy

What stays in your browser, what leaves it, and when. Updated December 24, 2026.

**In short:** HotSwap has no server. We do not collect, see or sell your data, and there is no analytics and no tracking. Your accounts stay in your browser. Something leaves it only for Claude itself, and for services you connect yourself.

## What HotSwap keeps in your browser

- **Saved accounts:** the sign-in cookies of claude.ai, the name you gave the account, and the name, e-mail address, plan and workspace Claude reports for it.
- **Usage readings** of up to 90 days, for the charts and the forecast. You can delete them in the settings.
- **Settings and connections.** Keys of AI services and addresses of alert services are encrypted with a key that never leaves the browser.
- **A finished handoff,** until you start over or close the browser.

Sign-in cookies give access to your accounts, so protect your computer and browser profile. When you remove an account, HotSwap keeps it in memory for up to a minute so that you can undo it, and then forgets it. Removing the extension deletes everything it stored.

## What goes to Claude

HotSwap talks to claude.ai with your own sign-ins. It reads your limits, lists and searches your chats when you use the dashboard, reads the chats you open, copy, export or hand off, and uses saved sign-ins now and then so they do not end from disuse. It never sends a message for you.

## AI services, only if you connect one

A chat goes to an AI service only when you press the button for a handoff. It goes straight from your browser to the service you connected, with your own key, together with text from its files if you leave that on. The terms, prices and privacy rules of that service apply. With Ollama or LM Studio, the chat stays on your computer. Firefox asks you for this permission as well when you connect a service.

## Alerts, only if you connect a service

An alert to ntfy, Telegram, Discord, Slack or your own webhook holds the name you gave the account and what happened, for example that a limit is reached. If that name is an e-mail address, it is shortened. Alerts on your own computer do not leave it.

## Files you save

- **Backups** hold your sign-ins. They are encrypted in your browser with your password (AES-256-GCM, at least 12 characters). HotSwap never stores the password, and nobody can recover it. Backups from very old versions may be unencrypted; keep them safe or delete them.
- **Exported chats** are ordinary files without encryption. Look at them before you share them.

## Limits

Encryption on your computer protects against accidents. It does not protect against someone who controls your browser profile or your device. The [threat model](docs/security/threat-model.md) explains the details.

## Website and support form

The website [hotswap.jeddah.dev](https://hotswap.jeddah.dev) has no advertising, no visitor statistics and no tracking. Cloudflare hosts it and processes each visit under its [privacy policy](https://www.cloudflare.com/privacypolicy/). The colors you choose are kept in your browser. The live demo runs there too, with made-up accounts, and sends nothing.

The support form sends your message, its topic, your e-mail address and, if you give it, your name. Cloudflare Turnstile checks that a person is writing; it loads when you come close to the form. [Resend](https://resend.com/legal/privacy-policy) then delivers the message to our inbox. We use your address only to reply.

The website does not store messages. They stay with the e-mail service and in our inbox for as long as your request needs, and both services keep their own delivery records. Write to us if you want a message deleted. The form reads nothing from the extension: no accounts, sign-ins, keys or chats.

## Contact

Write to [support@jeddah.dev](mailto:support@jeddah.dev) or open an [issue](https://github.com/iammarxg/hotswap-for-claude/issues). Please never send sign-ins, keys or private chats. This text is kept [on GitHub](https://github.com/iammarxg/hotswap-for-claude/commits/main/PRIVACY.md), where you can see every change, and the website always shows its current version.
