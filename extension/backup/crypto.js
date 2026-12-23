// Backup encryption with WebCrypto only. The format is specified in
// docs/security/backup-format.md; that document owns every parameter here.
import { BACKUP_ERROR, MAX_BACKUP_FILE_BYTES, MAX_PAYLOAD_BYTES, UNSUPPORTED_VERSION_ERROR,
  invalidBackup, objectKeys, parseBackupJSON, readBackupPayload, validateBackupPayload } from './schema.js';

export const ENCRYPTED_BACKUP_KIND = 'hotswap-for-claude-encrypted-backup';
export const MIN_BACKUP_PASSWORD_LENGTH = 12;
export const BACKUP_ITERATIONS = 600000;
const MAX_PASSWORD_LENGTH = 1024;
const V1_ITERATIONS = 600000; // The only value any v1 release wrote.
const V1_AAD = new TextEncoder().encode('hotswap-for-claude-encrypted-backup:v1');

export function validateBackupPassword(password) {
  if (typeof password !== 'string' || [...password].length < MIN_BACKUP_PASSWORD_LENGTH) throw new Error(`Use a backup password with at least ${MIN_BACKUP_PASSWORD_LENGTH} characters.`);
  if (password.length > MAX_PASSWORD_LENGTH) throw new Error(`Backup password is too long (maximum ${MAX_PASSWORD_LENGTH} characters).`);
}

// A hint, not a measurement: it only spots what is obviously easy to guess.
export function backupPasswordWarning(password) {
  const normalized = password.normalize('NFKC').toLowerCase();
  const weak = /(password|qwerty|letmein|123456|hotswap|claude)/.test(normalized) || new Set(normalized).size < 6 || [...normalized].length < 16;
  return weak ? 'This password may be easy to guess. A long phrase of unrelated words is safer.' : '';
}

function encodeBase64(bytes) {
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += 32768) chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return btoa(chunks.join(''));
}

// Canonical base64 only: one byte string has exactly one accepted spelling.
function decodeBase64(value, expectedLength) {
  if (typeof value !== 'string' || value.length > MAX_BACKUP_FILE_BYTES || (expectedLength && value.length !== Math.ceil(expectedLength / 3) * 4)) invalidBackup();
  let bytes;
  try { bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0)); } catch { invalidBackup(); }
  if ((expectedLength && bytes.length !== expectedLength) || encodeBase64(bytes) !== value) invalidBackup();
  return bytes;
}

export function validateBackupEnvelope(envelope) {
  const keys = ['kind', 'version', 'kdf', 'cipher', 'ciphertext'];
  objectKeys(envelope, keys, keys);
  if (envelope.kind !== ENCRYPTED_BACKUP_KIND || !Number.isInteger(envelope.version)) invalidBackup();
  if (envelope.version !== 1 && envelope.version !== 2) throw new Error(UNSUPPORTED_VERSION_ERROR);
  const { kdf, cipher, version } = envelope;
  const kdfKeys = ['name', 'hash', 'iterations', 'salt'];
  const cipherKeys = version === 1 ? ['name', 'iv', 'tagLength'] : ['name', 'keyLength', 'iv', 'tagLength'];
  objectKeys(kdf, kdfKeys, kdfKeys);
  objectKeys(cipher, cipherKeys, cipherKeys);
  if (kdf.name !== 'PBKDF2' || kdf.hash !== 'SHA-256' || !Number.isInteger(kdf.iterations) || kdf.iterations > 5000000 ||
      (version === 1 ? kdf.iterations !== V1_ITERATIONS : kdf.iterations < BACKUP_ITERATIONS) ||
      cipher.name !== 'AES-GCM' || cipher.tagLength !== 128 || (version === 2 && cipher.keyLength !== 256)) invalidBackup();
  const salt = decodeBase64(kdf.salt, 16), iv = decodeBase64(cipher.iv, 12), ciphertext = decodeBase64(envelope.ciphertext);
  if (ciphertext.length < 17 || ciphertext.length > MAX_PAYLOAD_BYTES + 16) invalidBackup();
  return { version, iterations: kdf.iterations, salt, iv, ciphertext };
}

// UTF-8, '|' separators, decimal integers, canonical base64, nothing trailing.
// Only checked header values or this file's own constants get here.
function headerAAD({ version, iterations, salt, iv }) {
  return new TextEncoder().encode([ENCRYPTED_BACKUP_KIND, version, 'PBKDF2', 'SHA-256', iterations, encodeBase64(salt), 'AES-GCM', 256, encodeBase64(iv), 128].join('|'));
}

async function deriveKey(password, header, usage) {
  const bytes = new TextEncoder().encode(header.version === 1 ? password : password.normalize('NFKC'));
  try {
    const material = await crypto.subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey']);
    return await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: header.salt, iterations: header.iterations }, material, { name: 'AES-GCM', length: 256 }, false, [usage]);
  } finally { bytes.fill(0); }
}

const gcm = header => ({ name: 'AES-GCM', iv: header.iv, tagLength: 128, additionalData: header.version === 1 ? V1_AAD : headerAAD(header) });

export async function encryptBackup(payload, password) {
  validateBackupPassword(password);
  validateBackupPayload(payload);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  try {
    const header = { version: 2, iterations: BACKUP_ITERATIONS, salt: crypto.getRandomValues(new Uint8Array(16)), iv: crypto.getRandomValues(new Uint8Array(12)) };
    const encrypted = await crypto.subtle.encrypt(gcm(header), await deriveKey(password, header, 'encrypt'), plaintext);
    return {
      kind: ENCRYPTED_BACKUP_KIND, version: 2,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: header.iterations, salt: encodeBase64(header.salt) },
      cipher: { name: 'AES-GCM', keyLength: 256, iv: encodeBase64(header.iv), tagLength: 128 },
      ciphertext: encodeBase64(new Uint8Array(encrypted)),
    };
  } finally { plaintext.fill(0); }
}

export async function decryptBackup(envelope, password) {
  // Structure and cost limits come before any key derivation.
  const header = validateBackupEnvelope(envelope);
  if (typeof password !== 'string' || !password.length || password.length > MAX_PASSWORD_LENGTH) invalidBackup();
  let plaintext;
  try {
    try { plaintext = new Uint8Array(await crypto.subtle.decrypt(gcm(header), await deriveKey(password, header, 'decrypt'), header.ciphertext)); }
    catch { throw new Error(BACKUP_ERROR); }
    // The password was right from here on, so a problem is about the content.
    return readBackupPayload(parseBackupJSON(new TextDecoder('utf-8', { fatal: true }).decode(plaintext), MAX_PAYLOAD_BYTES));
  } finally { plaintext?.fill(0); }
}
