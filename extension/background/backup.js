// Encrypted account backups. Only the popup may call these.
import { encryptBackup, validateBackupPassword } from '../backup/crypto.js';
import { createBackupRestore } from '../backup/restore.js';
import { toBackupPayload } from '../backup/schema.js';
import { saveText } from './files.js';
import { fail } from './serial.js';
import { change, read } from './store.js';
import { refresh } from './usage.js';

const restore = createBackupRestore({ addProfiles: build => change(['profiles'], draft => { draft.profiles = build(draft.profiles); }) });

export async function exportBackup({ password }) {
  validateBackupPassword(password);
  const list = Object.values((await read('profiles')).profiles);
  if (!list.length) throw fail('There is no saved account to back up yet.', 'none');
  const envelope = await encryptBackup(toBackupPayload(list, chrome.runtime.getManifest().version), password);
  await saveText(JSON.stringify(envelope, null, 2), `hotswap-for-claude-backup-encrypted-${Date.now()}.json`);
  await change(['meta'], draft => { draft.meta.backupAt = Date.now(); draft.meta.backupCount = list.length; });
  return { count: list.length };
}

export const previewBackup = ({ envelope, password }) => restore.preview(envelope, password);
export const cancelBackup = () => restore.cancel();

export async function confirmBackup({ token }) {
  const { ids, ...result } = await restore.confirm(token);
  // Fills in names, plans and usage. The restore itself is already done.
  refresh({ ids }).catch(() => {});
  return result;
}
