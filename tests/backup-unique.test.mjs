// 1,000 real exports must never share a salt or an IV. Key derivation is slow on
// purpose, so four processes share the work.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EXPORTS = 1000, PROCESSES = 4;

if (process.argv[2] === 'worker') {
  const { encryptBackup, validateBackupEnvelope } = await import('../extension/backup/crypto.js');
  const { payload, password } = await import('./helpers.mjs');
  const found = [];
  const work = async () => { while (found.length < EXPORTS / PROCESSES) { const slot = found.push(null) - 1, envelope = await encryptBackup(payload(), password); validateBackupEnvelope(envelope); found[slot] = [envelope.kdf.salt, envelope.cipher.iv]; } };
  await Promise.all([work(), work(), work(), work()]);
  process.send(found, () => process.exit(0));
} else {
  test('1000 actual v2 exports have unique salts and IVs (real PBKDF2)', { timeout: 600000 }, async () => {
    const parts = await Promise.all(Array.from({ length: PROCESSES }, () => new Promise((resolve, reject) => {
      const child = fork(fileURLToPath(import.meta.url), ['worker'], { execArgv: [] });
      child.once('message', resolve); child.once('error', reject); child.once('exit', code => { if (code) reject(new Error(`A worker stopped with code ${code}`)); });
    })));
    const all = parts.flat();
    assert.equal(all.length, EXPORTS);
    assert.equal(new Set(all.map(([salt]) => salt)).size, EXPORTS);
    assert.equal(new Set(all.map(([, iv]) => iv)).size, EXPORTS);
  });
}
