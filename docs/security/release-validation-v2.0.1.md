# v2.0.1 release validation

Version 2.0.1 adds Firefox's question about data and the automatic hand-over to the browser stores. Everything else is 2.0.0; see [its record](release-validation-v2.0.0.md), also for what was not run.

| Check | Result |
| --- | --- |
| `npm run check` | 124 scripts parse, all imports resolve, the preload lists are exact, nothing forbidden |
| Unit tests | 163 of 163, among them the store script against pretend stores |
| Built packages in real browsers | 91 of 91 cases in Brave (Chromium 159.0.8154.113), Chromium 159.0.8154.6 and Firefox 162.0; [results](installed-results-v2.0.1.json) |
| Release policy | 3 checks and the audit of all public files |
| Packages | Same bytes as the source, correct manifests per browser |

**Data in Firefox.** The package declares that it needs no data and may be allowed website content, personal communications (both for a chat in a handoff) and personally identifying information (the account name in an alert). In the real Firefox, the permission is absent at first, appears when a service is connected and disappears with the last one. Without it, no chat leaves the browser: HotSwap says so and offers "Allow access", which asks Firefox after a real click. The list of models of a service works without it, because no chat goes along.

**Update from 1.3.2 in Firefox.** A Gemini key that was already saved stays connected. The first handoff asks for the new permission.

**Stores.** The key for Firefox Add-ons was accepted by Mozilla before the release. The secrets are in a GitHub environment that only version tags and `main` can use.

## What was found on the way

- After the first version of this change, an updated Firefox profile could not read the list of Gemini models without the new permission. The question now belongs to the handoff alone.
- Twice, Firefox itself did not start for a case. The test runner now starts it again instead of blaming HotSwap; the full run above needed no second start.
- A speed test measured clock time and failed on a busy computer. It now measures computing time, so it cannot stop a release for no reason.

## Published

[HotSwap for Claude v2.0.1](https://github.com/iammarxg/hotswap-for-claude/releases/tag/v2.0.1) went out on December 24, 2026, from commit `1e81188e10e12e0f0f43dc384a830916b7d61e77`. It is the first release that [one run](https://github.com/iammarxg/hotswap-for-claude/actions/runs/51489020440) carried to GitHub and to both browser stores. The five files on GitHub were downloaded again: all 96 files in each package are the same as in the tag.

- Chrome and default: `988c2a7eb19acba66f6d9a4a8b199f1ec7a2d21b498e051462becab04022d6b1`
- Firefox: `a5fd4330fae7d93e47a97867de8df160b5906c2069b5759b96e34b29f882add5`

**Firefox Add-ons** approved it on the same day, with the new texts and pictures. The captions were missing at first, because Mozilla forgets a caption it gets before a picture is processed. The script now waits, writes and reads them back.

**Chrome Web Store:** Google first refused the version because the reasons for the new permissions were missing in the dashboard, then rejected it because the description listed many AI services by name, which counts as keyword spam. With both corrected, the version is in review.
