# v2.0.0 release validation

Version 2.0.0 is a rewrite. This record says what was run for it, and what was not.

## What was run

| Check | Result |
| --- | --- |
| `npm run check` | 121 scripts parse, all imports resolve, the preload lists are exact, nothing forbidden |
| Unit tests | 154 of 154, also with the time zone and language of the release server |
| Built packages in real browsers | 91 of 91 cases in Brave (Chromium 159.0.8154.113), Chromium 159.0.8154.6 and Firefox 162.0; [results](installed-results-v2.0.0.json) |
| Release policy | 3 checks and the audit of all public files |
| Packages | Same bytes as the source, correct manifests per browser; [hashes](release-package-results.json) |

The browser cases use a pretend claude.ai with made-up accounts. They cover saving, switching, signing in again, accounts that were marked as signed out by mistake, removing and undoing; reading usage of all accounts while pages load and somebody switches; backups; exports, cancelling and closed popups; handoffs with a pretend AI service; alerts; the dashboard; the account button; and an update of a 1.3.2 profile.

**Backups.** One file of every release from 1.0.0 to 1.3.2, made by that release's own code, was restored. The readers of 1.3.1 and 1.3.2, run from their tags, restored a file written by 2.0.0.

**Live claude.ai, December 23, 2026.** The shipped reader, transfer and Markdown modules ran in a real chat in the maintainer's Brave. They read 12 of 12 messages and 43 of 43 files (16 file types, 127,467 bytes) with the sizes Claude announced. The addresses and answer shapes for accounts, usage, the chat list and search were checked in the same browser.

## What was found on the way

- A usage read that was waiting while somebody switched accounts could go out with the next account's login. Reads now name their account and are discarded when the login changed. The case is part of the browser tests.
- A switch saved the previous login after swapping the cookies. It now saves first, so a crash in between cannot lose a login that was not saved yet.
- After "Cancel" in a question, a very quick second click on an account was ignored. The answer now counts at once.
- The message after removing an account stayed for ten minutes and could not be closed. It now leaves after eight seconds, and the removed account is forgotten with it, at the latest after a minute.
- If the browser had held back the saved sign-in of another account, Claude's answer would have marked a healthy account as signed out. HotSwap now looks at what was really sent, and a marked account can be checked again.

## What was not run

- A full round with real accounts. The maintainer used the popup in Brave with real accounts on December 24, 2026: the session limit of the active account and its reset time were right, and an account was removed. Isolated reads and switching are proven in three browsers, but against a pretend claude.ai.
- Real AI and alert services. Requests follow their documentation and were tested against stand-ins.
- Safari, mobile browsers, and Chromium older than 159 or Firefox older than 162, although the manifest allows Chromium 116 and Firefox 142.

Opening the popup takes about 40 ms on the test computer, similar to 1.3.2 (about 33 ms). It is no faster, but nothing moves while it opens.

## Published

[HotSwap for Claude v2.0.0](https://github.com/iammarxg/hotswap-for-claude/releases/tag/v2.0.0) went out on December 24, 2026. The annotated tag points to commit `ff0710695c8edd053e3de52282234f5446ab9de4`. The [run on main](https://github.com/iammarxg/hotswap-for-claude/actions/runs/51482408812) and the [run of the tag](https://github.com/iammarxg/hotswap-for-claude/actions/runs/51482588772) both passed, for the first time with the script check and all unit tests on the release server.

The five files were downloaded again. They match GitHub's SHA-256 values. All 95 files in the Chrome and Firefox packages are the same as in the tag and in the packages that were tested; only the compression differs. The default ZIP is the Chrome ZIP, and the changelog is the one in the tag.

- Chrome and default: `e7b32b88336e1c7e0437a0b2b3bb9603f060f23fb4a3443a7da0e2cfa303f37f`
- Firefox: `187ef4e1e44714e6c1664b0fa66236ac18d31fff7b83870f0624b40fd1141891`

Afterwards the code in the published Chrome package wrote `tests/fixtures/releases/v2.0.0.json`, so every later version is tested with a backup of this one. The browser stores and the website were not part of this publication.
