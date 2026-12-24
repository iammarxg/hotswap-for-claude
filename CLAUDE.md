# HotSwap for Claude: contributor and agent guide

HotSwap is a Manifest V3 browser extension for Claude account switching, usage monitoring, finding and exporting chats, optional AI handoffs, alerts, and encrypted account backups. The runtime uses native browser APIs and ES modules without a bundler or third-party runtime dependencies.

## Start here

1. Inspect `git status --short` and preserve existing work. Check `package.json` for available checks and `extension/manifest.json` for the packaged version and permissions.
2. Edit `extension/` for runtime changes. The ignored `src/` tree is an older private implementation that intentionally differs; copying it over `extension/` would lose newer backup and export work.
3. Read [docs/development.md](docs/development.md) for architecture, focused validation, packaging, and release caveats. For backup changes, also read [the format specification](docs/security/backup-format.md) and [threat model](docs/security/threat-model.md).
4. Run checks appropriate to the change and report which passed, failed, or could not run. Keep documentation aligned with changed behavior; documentation-only edits do not require a release version bump.

## Current development state

- Version **2.0.0** (now 2.0.1) is a rewrite of 1.3.2: new structure, design, dashboard, AI services, alerts and export formats. Data and backups of every 1.x version carry over. It was published on GitHub on December 24, 2026. [Release validation](docs/security/release-validation-v2.0.0.md) records what was tested and what was not.
- A pushed `v*` tag publishes on GitHub **and** hands the version to the Chrome Web Store and Firefox Add-ons. The stores review it, so they may still offer an older version. The website is a separate step with its own authorization.
- For export changes, read [the export development notes](docs/export-development.md), which own the observed Claude routes and the completeness rules.
- Fleet summary and account color tags were removed in 1.3.0; the "Midnight" and "Claude" themes of 1.x became the theme and colors settings.

## Invariants

- Account switching clears and restores local cookies. Never call Claude's server logout: it revokes saved sessions.
- Every read of claude.ai goes through `background/claude.js` and names the account it is for. Use the browser's login only while it is exactly that session, otherwise an isolated read. Never swap cookies to read something, and only believe "signed out" when the account's sign-in really went out with the request.
- All storage writes go through `change()` in `background/store.js`. Pages paint from `view`, which never holds cookies, keys or addresses.
- Every command has an entry in `background/router.js` that says who may send it. Backup commands stay limited to the popup.
- MAIN-world scripts have no extension runtime access. Keep injected functions self-contained and use the ISOLATED bridge for page usage events. Treat page data, chat text and AI answers as untrusted.
- Claude SSE windows use `5h` and `7d`; normalize seconds to milliseconds before comparing reset times. Keep the free-plan fallback and the handling of resets that have passed.
- Build UI with the safe DOM helper (`ui/dom.js`); no HTML from text and no inline scripts.
- New backups use format v2. Keep exact v1 password/AAD semantics, reading of unencrypted files, the validated preview and the one-use confirmation before the single write. Every release's own backup must stay restorable (`tests/fixtures/releases/`). The format specification owns parameters and limits.
- Keys of AI services and addresses for alerts stay in the encrypted vault, which only the worker opens. Keep keys, cookies, backup passwords and raw credential-bearing errors out of messages, logs and fixtures.
- Every address and, in Firefox, every kind of data a service gets is asked for through `background/consent.js` when a person connects it.
- `PRIVACY.md` says in plain words what stays in the browser and what leaves it, for the extension and the website. The website's privacy page shows this file from `main` a few minutes after a push, so change it together with the behavior people have, not with plans. Keep its first heading and its `##` sections: the page is built from them.
- Handoffs send the selected chat to the AI service the person chose, and only when they press the button. Exports are unencrypted. Backups, exports and handoffs have different privacy boundaries; say so in the UI.
- Leave native downloads alone. Bind export operations to the registered export tab and source tab, and report anything that is missing.
- Pages start fast because they load little: keep the `modulepreload` lists exact (`npm run check`) and load other views on demand.

## Monochrome UI choices

The interface follows the maintainer's Monochrome design system. Choices for this project, so they are not asked again:

- Dark by default, with system and light. Pure black and pure white. The warm "Claude" colors of 1.x are an option that only changes tokens.
- Dashboard: left menu 14.5rem with icons and text, filled current item, full width. Popup: tabs at the bottom, 400 px wide, usable from 220 px as a side panel.
- Every control and every fact appears once per page. The theme is chosen in Settings only, not in the menu as well. The popup has the settings people change in passing; shortcuts, handoff prompts, usage history and links are in the dashboard only.
- What is chosen slides: `slider()` in `ui/controls.js` for one of several places, `light()` in `ui/overlay.js` for lists. Long slides use `--glide`, a spring that passes its goal by one percent, so nothing leaves its frame. Move with transforms only, and use the helpers in `ui/dom.js`, which respect "reduce motion".
- Messages leave by themselves. One with a button shows how long it stays and can be dismissed.
- Standard corners and density, cards with hairlines, tiles with sparklines, rows with lines.
- No color except red for errors and crossed limits. Controls are 40 or 32 px high, menu rows 36, badges 22, switches 40×24, toasts 352 wide.
- Inter in three fixed weights (400, 500, 600). A variable font made the popup noticeably slower to lay out.
- Charts: one series and one axis each, 2 px line, crosshair with readout, label at the end, and a table view.

## Repository and publication boundaries

Tracked contributor material includes `extension/`, `tests/`, `docs/`, root package files, `CLAUDE.md`, public assets, and the release workflow. Inspect the Git index rather than assuming every local file is public.

`src/`, `scripts/`, `website/`, `store-assets/`, `dist/`, `temp/`, `MEMORY.md`, `ROADMAP.md`, and deployment helpers are private or generated local material. Public clones may lack them. Use synthetic account data and conversations for committed fixtures and evidence.

Build and test locally within the task's scope. Pushing commits/tags, triggering release Actions, deploying the website, and store submissions require explicit user authorization for that action. Prior release authorization does not authorize a future release. Published tags/releases remain immutable; use forward-only, non-force publication.

For a release, use semantic versioning and concise entries in `CHANGELOG.md`. Attach the full changelog alongside version-specific notes and browser packages. Refresh corresponding local store kits when private tooling/assets are available. See the release caveats in [docs/development.md](docs/development.md) before invoking the preparation helper.

For website work in a maintainer checkout, start with `website/README.md`; deployment instructions live in `website/DEPLOY-UI.md` (dashboard) and `website/DEPLOY.md` (CLI). Private `MEMORY.md` and `ROADMAP.md` track maintainer handoffs and backlog rather than overriding the checked-in runtime guide.
