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

/** Decrypt a base64 KMS ciphertext back to a string. */
export async function decryptString(ciphertextB64: string): Promise<string> {
  const out = await kms.send(
    new DecryptCommand({ CiphertextBlob: Buffer.from(ciphertextB64, 'base64') }),
  );
  return Buffer.from(out.Plaintext!).toString('utf8');
}
