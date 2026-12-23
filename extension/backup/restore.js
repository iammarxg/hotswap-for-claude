// Restoring happens in two steps. The preview opens and checks the file and
// keeps the result here; the confirmation spends a one-use token to save it.
// Only labels and that token go back to the popup, never a cookie.
import { sessionOf } from '../core/cookies.js';
import { cleanLabel } from '../core/accounts.js';
import { ENCRYPTED_BACKUP_KIND, decryptBackup } from './crypto.js';
import { MAX_BACKUP_FILE_BYTES, NOT_A_BACKUP_ERROR, PAYLOAD_KIND, invalidBackup, readBackupPayload } from './schema.js';

const PREVIEW_MS = 120000;
const EXPIRED = 'This preview has expired. Open the backup file again.';

// addProfiles(build) runs build(currentProfiles) and saves its result in one write.
export function createBackupRestore({ addProfiles, now = Date.now }) {
  let pending = null, expiry, generation = 0, committing = false;

  function cancel() {
    generation++;
    pending = null;
    clearTimeout(expiry);
  }

  async function preview(envelope, password) {
    cancel();
    const current = generation;
    if (committing) throw new Error('A restore is still running.');
    if (!envelope || typeof envelope !== 'object' || ![ENCRYPTED_BACKUP_KIND, PAYLOAD_KIND].includes(envelope.kind)) invalidBackup(NOT_A_BACKUP_ERROR);
    if (new TextEncoder().encode(JSON.stringify(envelope)).length > MAX_BACKUP_FILE_BYTES) invalidBackup(NOT_A_BACKUP_ERROR);
    const encrypted = envelope.kind === ENCRYPTED_BACKUP_KIND;
    const payload = encrypted ? await decryptBackup(envelope, password) : readBackupPayload(envelope);
    if (current !== generation) throw new Error(EXPIRED);
    const token = crypto.randomUUID();
    pending = { payload: structuredClone(payload), token, expiresAt: now() + PREVIEW_MS };
    expiry = setTimeout(cancel, PREVIEW_MS);
    expiry.unref?.(); // Only exists in Node, where tests should not wait for it.
    return {
      token, count: payload.profiles.length, labels: payload.profiles.map(profile => cleanLabel(profile.label, 'Restored account')),
      legacy: !encrypted || envelope.version === 1, encrypted, exportedAt: payload.exportedAt || null, from: payload.extensionVersion || null,
    };
  }

  async function confirm(token) {
    if (committing || !pending || pending.token !== token || pending.expiresAt < now()) throw new Error(EXPIRED);
    const { payload } = pending;
    cancel(); // Spent before anything is written, so a replay cannot apply twice.
    committing = true;
    const result = { imported: 0, skipped: 0, known: 0, ids: [] };
    try {
      readBackupPayload(payload);
      // One write. The live cookies, settings and current account stay as they are.
      await addProfiles(profiles => {
        Object.assign(result, { imported: 0, skipped: 0, known: 0, ids: [] });
        const next = { ...profiles };
        const sessions = new Set(Object.values(profiles).map(profile => sessionOf(profile.cookies)).filter(Boolean));
        for (const profile of payload.profiles) {
          const session = sessionOf(profile.cookies);
          if (!profile.cookies.length) { result.skipped++; continue; }
          if (session && sessions.has(session)) { result.known++; continue; }
          if (session) sessions.add(session);
          const id = crypto.randomUUID();
          next[id] = { id, label: cleanLabel(profile.label, 'Restored account'), email: profile.email || null, cookies: profile.cookies, pinned: profile.pinned === true, createdAt: profile.createdAt ?? now(), updatedAt: now() };
          result.imported++;
          result.ids.push(id);
        }
        return next;
      });
      return result;
    } finally { committing = false; }
  }

  return { cancel, preview, confirm };
}
