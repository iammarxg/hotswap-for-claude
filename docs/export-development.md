# Claude export development

## Current state

Version 2.0.0 keeps the reader, file routes and completeness rules that were proven in 1.3.2 and rebuilds everything around them: five formats, one job record in session storage, and checked chunks in a module of their own. What was run for 2.0.0 is recorded in [release validation](security/release-validation-v2.0.0.md); a pretend claude.ai cannot prove that the real one still answers the same way.

The live evidence for the reader comes from 1.3.2 (October 2026). It recovered nine real chats with all 26 referenced files, including original photos, PDF and XPI, generated HTML, JS, CSS and scripts, and a ZIP. A dedicated test chat gave 12 messages, 2,000 numbered lines and 43 files with matching SHA-256. Every uploaded original matched its input bytes, and after switching between retried answers the export followed the visible one.

Inspection of nine live chats in the maintainer's personal Brave session established the current structure and conversation response. Keep private chat content, organization identifiers, credentials, and downloaded personal attachments out of committed fixtures and reports.

## Capture and file sources

The MAIN reader (`extension/export/reader.js`) is self-contained because `scripting.executeScript` serializes its function. It receives only job/chat/organization identifiers and bounded action arguments. It has no extension runtime access. Background accepts privileged relay requests only from the registered extension runner tab.

The conversation GET is `/api/organizations/{org}/chat_conversations/{chat}` with the page-observed tree/message-rendering query. The primary fields are `chat_messages`, `current_leaf_message_uuid`, message UUIDs, `parent_message_uuid`, ordered `content` blocks, `files`, and `attachments`. Message-level `text` can be empty while `content[].text` contains the transcript. Follow the current leaf's ancestry; response array order/global indices can include hidden alternative branches.

Generated files appear in `tool_result.content` as `local_resource` descriptors with `file_path`, `name` and `mime_type`. Retrieve them through `/api/organizations/{org}/conversations/{chat}/wiggle/download-file?path={encodedPath}`; strip a leading `computer://`. Original text/image/document uploads use their `file_uuid`/`uuid` through `/api/organizations/{org}/files/{uuid}/contents`. **Blob uploads** (including CSV, PPTX, BIN, ZIP and XPI) instead use their response-provided `/mnt/user-data/uploads/...` path through the conversation download-file route: their UUID contents endpoint returns 404 even for newly uploaded originals. Live XPI bytes established this distinction. Preserve UUID identity for deduplication and the response path for retrieval. Legacy `attachments` use `id` and `file_size`; live validation confirmed the contents endpoint for those records. Claude's loaded public client confirms both download helpers and permits conversation upload paths. Display routes such as `/preview`, `/thumbnail`, and `/document_pdf` are separate and do not prove original-byte recovery.

Claude-hidden thinking can have `truncated: true` while the visible answer is complete. Exclude that hidden block from completeness errors; visible content truncation, unfinished text and the page's streaming indicator still count. Live validation caught this distinction in completed conversations.

In the Sonnet 5.5 Medium synthetic suite, generated PNG/JPEG downloads acquired server-added C2PA provenance metadata. Their generator-side hashes differed, while comparison against the originals inside Claude's bundle confirmed identical non-provenance image payloads. Preserve downloaded provenance bytes; validate transport against the delivered resource and distinguish service transformations from exporter corruption. Other tested suite files matched the generator manifest byte-for-byte.

All file reads use the source session in MAIN. Validate HTTP outcome, attachment disposition, byte counts and chunk offsets. Retry transient failures and unexpected partial/short responses within a fixed attempt limit. Authentication failures become explicit file failures; avoid logging headers or response bodies. Preserve filenames from Content-Disposition safely, including Unicode, while preventing archive traversal and collisions.

Repeated generated paths identify currently available server contents, not independently recoverable historical versions. Retain each message reference and record this limitation. Different full paths with the same basename remain distinct.

## Completeness and lifecycle

The fallback uses `[data-testid="transcript-row"]`, `data-index`, `data-perf-row`, article `aria-posinset`/`aria-setsize`, and `[data-autoscroll-container="true"]`. Traverse overlapping windows, settle rendering, refresh already-seen rows and restore the original scroll. Indexed contiguous coverage is required for a complete fallback result. Preserve code whitespace and table structure. Unsupported attachment cards remain visible failures rather than disappearing from counts.

`export/jobs.js` runs one export at a time. Its record is in session storage, so it survives a worker restart and disappears with the browser. The work happens in an inactive extension tab (`export/runner.js`); closing the popup does not cancel it. Pages follow the record through `storage.onChanged`. Text chunks have at most 512 KiB, file chunks 256 KiB before base64 encoding. The next offset acknowledges the previous chunk after staging commits. Temporary export storage (`export/staging.js`) is unencrypted, separate from the vault, and cleared after every export.

Background refreshes do not disturb an export, because they no longer change cookies. Switching to another account asks first and then cancels the export. MAIN leases expire abandoned state. Completion, cancellation and failure release readers, temporary storage and Blob URLs; the final ZIP URL lives until download settlement.

Starting another request cancels any partially consumed response stream first, including rejected files. Empty stream chunks are valid and skipped. A handoff uses the same reader and checks the source again before it returns content; files that can be read as text are added up to one shared budget.

Files are saved as `HotSwap-Claude-Exports/<title> YYYY-MM-DD HH.MM.<ext>`. A ZIP includes `transcript.md` and `export-report.json`, with optional `attachments/`. Local links are built after file outcomes are final. Missing content or files put `INCOMPLETE` into the name, show a warning and are listed in the report. Leaving out files on purpose is no failure. Cancel saves nothing. Manual and unrelated downloads stay native.

Chats opened in the dashboard may belong to an account that is not signed in. The worker reads those with isolated reads instead of a page, as text without files; see [the development guide](development.md).

The builder uses classic ZIP limits (65,535 entries and under 4 GiB total). Reserve entries and byte space for the transcript/report before adding attachments. Reject oversized attachments before transferring known lengths, and check capacity during unknown-length streams so recovered text and failure details can still be saved.

## Validation workflow

1. `npm run check`, then `node --test tests/export-data.test.mjs tests/export-reader.test.mjs tests/export-jobs.test.mjs tests/zip.test.mjs`.
2. `node tests/installed.mjs export` for the built packages in Brave, Chromium and Firefox: original bytes, missing files, unrelated downloads, a closed popup, cancelling, a changed account and storage cleanup.
3. Export real chats with uploads, generated files, tables, code and a retried answer in a live browser. Compare known input bytes. A passing fixture does not replace this step.
4. Record what was run, and what was not, before preparing a release.

Claude tabs that were open while HotSwap 1.3.1 or older was updated keep its download hooks until they are reloaded. The current observer installs none.
