# Development guide

Read [the shared contributor instructions](../CLAUDE.md) first. Scripts and manifests remain authoritative for command options and version values.

## Setup and source map

You need Node.js 22 or newer and Python 3. There is nothing to install: the extension has no runtime dependencies, no bundler and no build step. The files in `extension/` are the files that run. Browser tests need Brave, Firefox or a Chromium from Playwright, which the project does not install.

| Path | Responsibility |
| --- | --- |
| `extension/core/` | Pure rules without browser APIs: limits, plans, formatting, accounts, settings, providers, alert channels, Markdown, cookies, chart series |
| `extension/background.js`, `background/` | The worker. `router.js` checks who may send which command; `store.js` serializes every write; `claude.js` is the only file that reads claude.ai; `jar.js` swaps cookies; the others own one feature each |
| `extension/backup/` | Backup schema, crypto and staged restore |
| `extension/export/` | Page reader, transcript data, ZIP writer, chunk staging, jobs and the export page |
| `extension/content/` | `usage-observer.js` (page world, watches usage in answers), `bridge.js` (passes it on), `pill.js` (optional account button) |
| `extension/ui/` | Parts both pages share: theme, early start, DOM helper, state, dialogs, controls |
| `extension/popup/`, `popup.html` | Popup, side panel and Firefox sidebar |
| `extension/dashboard/`, `dashboard.html` | Dashboard: overview, usage, chats, connections, settings |
| `extension/fonts/` | Inter in three fixed weights, with its licence |
| `tests/*.test.mjs` | Unit tests of the real modules with a pretend browser (`tests/support/`) |
| `tests/installed.mjs`, `tests/installed/` | The built packages in real browsers against a pretend claude.ai |
| `package.py`, `.github/workflows/release.yml` | Browser packages and the tag-driven release |

The ignored `src/` tree is historical private source, not a build input. Private `scripts/` holds maintainer tools.

## How it works

**Commands.** Pages send `{ cmd: 'area.action', ... }` and get `{ ok: true, data }` or `{ ok: false, error, code }`. The table in `background/router.js` lists for every command which page may send it. Backup commands are for the popup only, never for a tab. Content scripts may only report usage and use the account button.

**Storage.** Everything durable is in `storage.local`; secrets are in an encrypted IndexedDB vault; usage history is in IndexedDB. All writes go through `change()` in `background/store.js`, one after the other. After each change the worker writes `view`, a copy without cookies. Pages paint from it and follow `storage.onChanged`, so they never wait for the worker. Version 1.x keys are taken over at the first start.

**Reading claude.ai.** Every read names the account it is for. If the browser is signed in with exactly that session, the read uses it, and is thrown away if the login changed meanwhile. Otherwise it is an isolated read: a session rule of `declarativeNetRequest` sets the saved cookies on this one request, and `webRequest` picks up renewed cookies. The browser's own cookies are not touched, so open tabs notice nothing. `webRequest` also shows whether the saved sign-in really went out: if the browser or another extension removed it, Claude's "not signed in" is not held against the account. A session that was refused is marked and only asked again on Refresh, on "Check again", or to keep it alive.

**Switching.** `background/accounts.js` first saves the current login under the account it really belongs to, then swaps the cookies and brings the open Claude tabs to a page the new account can show. It never calls Claude's logout, which would end saved sessions.

**Starting fast.** `ui/early.js` is a small classic script that applies the theme and starts the first storage read before any module has loaded. Pages preload exactly the modules and fonts they need for the first picture; `npm run check` fails when that list is out of date. Other views load on demand.

**Motion.** Everything that moves uses transforms, so it stays smooth while a page is being built. `slider()` in `ui/controls.js` puts the mark under one of several equal places: a window over a second set of the labels, so each letter changes its color at the edge. `glide()` in `ui/dom.js` runs a change and lets what it moved slide there; `appear()`, `slide()` and `unroll()` bring in what is new. They do nothing when the system asks for less motion, and `ui/theme.css` turns off transitions the same way.

**Exports.** See [export development](export-development.md) before changing readers, file routes, chunk transfer or completeness rules.

**AI services and alerts.** `core/providers.js` and `core/channels.js` describe them; adding one is usually one entry. Access to a service's address is asked for when it is connected and given back when it is disconnected. In Firefox the same question names the kind of data: `background/consent.js` holds the kinds, `package.py` declares them as optional in the Firefox manifest, and nothing is sent without them. Chat text is passed as data with a fixed instruction not to follow what it says.

Functions passed to `chrome.scripting.executeScript` are serialized, so they must work without imports or outer variables.

## Checks

```sh
npm run check        # every script parses, imports resolve, preload lists are exact, nothing forbidden
npm test             # all unit tests; the 1,000-backup uniqueness test takes a few minutes on slow computers
```

Run one file with `node --test tests/usage.test.mjs`. For browser tests, set `PLAYWRIGHT_MODULE` (folder of an installed Playwright) for Chromium and Brave, and `CHROMIUM_BINARY`, `BRAVE_BINARY` or `FIREFOX_BINARY` if a browser is not found:

```sh
node tests/installed.mjs                     # every case in every browser found
node tests/installed.mjs firefox backup      # one browser, cases with "backup" in their name
node tests/installed.mjs --report out.json   # also writes what was run
```

Each case builds the packages into a temporary folder and gets its own browser profile and a pretend claude.ai. Your own browser profile and accounts are not used. A missing browser is an unmet prerequisite, not a pass. Do not run the unit tests at the same time; the backup cases then become slow enough to time out.

| Change | Also run |
| --- | --- |
| Accounts, cookies, usage | `installed.mjs accounts`, `dashboard` |
| Backups | `backup*.test.mjs`, `vectors.test.mjs`, `installed.mjs backup` |
| Exports | `export-*.test.mjs`, `installed.mjs export`, and a live check |
| Handoffs, AI services, alerts | `ai.test.mjs`, `providers.test.mjs`, `installed.mjs handoff` |
| Storage or settings | `store.test.mjs`, `installed.mjs update` |

`tests/fixtures/releases/` holds one backup file of every release, made by that release's own code. They must stay readable; never regenerate them. A pretend claude.ai cannot prove that the real one still answers the same way.

## Packages

`python package.py` copies `extension/` to `dist/chrome/` and `dist/firefox/`, adapts the manifest for each browser and writes three ZIPs (Chrome, Firefox, and a copy of the Chrome one under the default name). The same source gives byte-identical ZIPs. Chromium runs the worker as a module service worker, Firefox as module background scripts; Firefox gets a sidebar instead of a side panel. `--out` chooses another folder.

Load `dist/chrome/` in `chrome://extensions` or `brave://extensions`, and `dist/firefox/manifest.json` as a temporary add-on in Firefox.

## Releases

1. Set the version in `extension/manifest.json` and describe it in `CHANGELOG.md` under `## [vX.Y.Z] - date`.
2. Run the checks above, then `python package.py`, `python tests/release_policy.py`, and `python tests/release_policy.py --audit`. The policy keeps private source, scripts, live exports and maintainer notes out of the public repository.
3. `python tests/release-packages.py` compares the packages with the source, the notes and, in a maintainer checkout, the store kits.
4. With authorization for this release, publish without force and never move a tag. **A version tag now also hands the version to both browser stores.**

`release.yml` runs on pushes to `main`, on `v*` tags and by hand. It checks the policy and the syntax, runs the unit tests and builds. Only a tag that matches the manifest version publishes a release, with five attachments: three ZIPs, `CHANGELOG.md` and `RELEASE_NOTES.md`. Browser tests are not part of it.

After the release exists, `stores.yml` hands exactly those ZIPs to the stores with `.github/stores.mjs`. It can also be started by hand for one store and can safely run twice.

| | Chrome Web Store | Firefox Add-ons |
| --- | --- | --- |
| Package and request for review | automatic | automatic |
| Release notes | the store has none | automatic, everything since the version in the store |
| Text and pictures | by hand in the developer dashboard, Google has no interface for them. No long lists of service names: they count as keyword spam | automatic from `assets/store/` when they changed |
| Reasons for new permissions | by hand, before the tag; without them Google refuses the version | `assets/store/reviewers.md` |
| Access | a Google service account that only jobs of this repository in the environment `stores` can use; no key exists | an API key in the secrets of the environment `stores` |

The environment allows only `v*` tags and `main`. `tests/stores.test.mjs` runs the script against pretend stores.

Update this guide when prerequisites, file policy, runtime ownership or the build change, and the backup specification when its protocol changes.
