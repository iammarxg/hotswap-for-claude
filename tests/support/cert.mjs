// A self-signed certificate made on the spot, so no key is ever committed. The
// few DER structures it needs are written by hand to stay free of dependencies.
import { createHash, createSign, generateKeyPairSync } from 'node:crypto';

const size = length => length < 128 ? [length] : length < 256 ? [0x81, length] : [0x82, length >> 8, length & 255];
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag, ...size(body.length)]), body]); };
const seq = (...parts) => tlv(0x30, ...parts), oid = hex => tlv(6, Buffer.from(hex, 'hex'));
const time = date => tlv(0x17, Buffer.from(`${date.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));

export function selfSigned(hosts) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), key = publicKey.export({ type: 'spki', format: 'der' });
  const algorithm = seq(oid('2a864886f70d01010b'), tlv(5)), name = seq(tlv(0x31, seq(oid('550403'), tlv(0x0c, Buffer.from(hosts[0])))));
  const names = seq(oid('551d11'), tlv(4, seq(...hosts.map(host => tlv(0x82, Buffer.from(host)))))), authority = seq(oid('551d13'), tlv(1, Buffer.from([255])), tlv(4, seq(tlv(1, Buffer.from([255])))));
  const serial = createHash('sha256').update(key).digest().subarray(0, 8);
  serial[0] = (serial[0] & 0x7f) | 1;
  const body = seq(tlv(0xa0, tlv(2, Buffer.from([2]))), tlv(2, serial), algorithm, name, seq(time(new Date(Date.now() - 86400000)), time(new Date(Date.now() + 30 * 86400000))), name, key, tlv(0xa3, seq(names, authority)));
  const der = seq(body, algorithm, tlv(3, Buffer.from([0]), createSign('sha256').update(body).sign(privateKey)));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n` };
}
