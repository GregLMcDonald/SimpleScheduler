import { KMSClient, EncryptCommand, DecryptCommand } from '@aws-sdk/client-kms';

const kms = new KMSClient({});

/** KMS-encrypt a small string; returns base64 ciphertext. */
export async function encryptString(plaintext: string): Promise<string> {
  const out = await kms.send(
    new EncryptCommand({
      KeyId: process.env.KMS_KEY_ID!,
      Plaintext: Buffer.from(plaintext, 'utf8'),
    }),
  );
  return Buffer.from(out.CiphertextBlob!).toString('base64');
}

// Per-container decrypt cache, keyed by ciphertext. Ciphertexts only change when the
// PII itself changes (a new Encrypt produces a new blob), so entries can't go stale;
// a purge removes the enc attribute, so purged patients are never even looked up.
// The plaintext already lives in Lambda memory during every request — this adds no
// exposure, and it turns N KMS round trips per list call into zero on a warm container.
const decryptCache = new Map<string, string>();
const DECRYPT_CACHE_MAX = 500;

/** Decrypt a base64 KMS ciphertext back to a string (memoized per container). */
export async function decryptString(ciphertextB64: string): Promise<string> {
  const cached = decryptCache.get(ciphertextB64);
  if (cached !== undefined) return cached;
  const out = await kms.send(
    new DecryptCommand({ CiphertextBlob: Buffer.from(ciphertextB64, 'base64') }),
  );
  const plaintext = Buffer.from(out.Plaintext!).toString('utf8');
  if (decryptCache.size >= DECRYPT_CACHE_MAX) decryptCache.clear();
  decryptCache.set(ciphertextB64, plaintext);
  return plaintext;
}
