import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '../config/env.js';

/**
 * AES-256-GCM for secrets at rest (SMTP passwords, Slack tokens and webhook URLs).
 * Format: `v1:<iv>:<auth tag>:<ciphertext>`, each part base64. A fresh random IV is used for
 * every call, and the auth tag makes any tampering fail on decrypt.
 */
const VERSION = 'v1';
const IV_BYTES = 12;

export interface Crypto {
  encrypt(plaintext: string): string;
  decrypt(payload: string): string;
}

export function createCrypto(keyBase64: string): Crypto {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) throw new Error('Encryption key must decode to exactly 32 bytes');

  return {
    encrypt(plaintext) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      return [VERSION, iv, cipher.getAuthTag(), ciphertext].map(toPart).join(':');
    },

    decrypt(payload) {
      const [version, iv, tag, ciphertext, ...extra] = payload.split(':');
      // The ciphertext part is legitimately empty when the plaintext is empty.
      if (version !== VERSION || !iv || !tag || ciphertext === undefined || extra.length > 0) {
        throw new Error('Unrecognised ciphertext format');
      }
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
      decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8');
    },
  };
}

const toPart = (part: string | Buffer): string =>
  typeof part === 'string' ? part : part.toString('base64');

const defaultCrypto = createCrypto(env.ENCRYPTION_KEY);
export const encrypt = defaultCrypto.encrypt;
export const decrypt = defaultCrypto.decrypt;
