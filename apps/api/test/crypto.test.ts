import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createCrypto, decrypt, encrypt } from '../src/lib/crypto.js';

const key = () => randomBytes(32).toString('base64');

describe('AES-256-GCM helpers', () => {
  it('round-trips text, including unicode and empty strings', () => {
    for (const text of ['hunter2', 'pässwörd ✅ 日本語', '', 'a'.repeat(10_000)]) {
      expect(decrypt(encrypt(text))).toBe(text);
    }
  });

  it('uses the v1:iv:tag:ciphertext format and never contains the plaintext', () => {
    const payload = encrypt('super-secret-password');
    const parts = payload.split(':');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('v1');
    expect(payload).not.toContain('super-secret-password');
    expect(Buffer.from(parts[1]!, 'base64')).toHaveLength(12); // IV
    expect(Buffer.from(parts[2]!, 'base64')).toHaveLength(16); // auth tag
  });

  it('uses a fresh IV every time, so equal inputs give different ciphertexts', () => {
    const a = encrypt('same');
    const b = encrypt('same');
    expect(a).not.toBe(b);
    expect(decrypt(a)).toBe(decrypt(b));
  });

  it('rejects any tampering with the ciphertext, tag or IV', () => {
    const [version, iv, tag, ciphertext] = encrypt('do not change me').split(':') as [
      string,
      string,
      string,
      string,
    ];
    const flip = (part: string) => {
      const bytes = Buffer.from(part, 'base64');
      bytes[0] = bytes[0]! ^ 0xff;
      return bytes.toString('base64');
    };
    expect(() => decrypt([version, iv, tag, flip(ciphertext)].join(':'))).toThrow();
    expect(() => decrypt([version, iv, flip(tag), ciphertext].join(':'))).toThrow();
    expect(() => decrypt([version, flip(iv), tag, ciphertext].join(':'))).toThrow();
  });

  it('cannot be decrypted with a different key', () => {
    const payload = createCrypto(key()).encrypt('secret');
    expect(() => createCrypto(key()).decrypt(payload)).toThrow();
  });

  it('rejects unrecognised formats', () => {
    for (const bad of ['', 'plain text', 'v2:a:b:c', 'v1:a:b', 'v1:a:b:c:d']) {
      expect(() => decrypt(bad)).toThrow(/format/);
    }
  });

  it('requires a key that decodes to exactly 32 bytes', () => {
    expect(() => createCrypto(Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/);
  });
});
