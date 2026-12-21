import crypto from "node:crypto";

const ENCRYPTION_VERSION = "v1:";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

function getEncryptionKey() {
  const encoded = process.env.PUSH_ENCRYPTION_KEY;
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("PUSH_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) {
    throw new Error("PUSH_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  return key;
}

export function isEncryptedPushSecret(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value || "");
  return buffer.toString("utf8", 0, ENCRYPTION_VERSION.length) === ENCRYPTION_VERSION;
}

export function encryptPushSecret(value) {
  if (typeof value !== "string" || !value) {
    throw new TypeError("Push subscription values must be non-empty strings.");
  }
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const envelope = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
  return Buffer.from(`${ENCRYPTION_VERSION}${envelope}`);
}

export function decryptPushSecret(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value || "");
  if (!isEncryptedPushSecret(buffer)) {
    const legacyValue = buffer.toString("utf8");
    if (!legacyValue) throw new Error("Stored push subscription value is empty.");
    return legacyValue;
  }

  const envelope = Buffer.from(buffer.toString("utf8").slice(ENCRYPTION_VERSION.length), "base64");
  if (envelope.length <= IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error("Stored push subscription value is invalid.");
  }
  const iv = envelope.subarray(0, IV_LENGTH);
  const authTag = envelope.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const ciphertext = envelope.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
  const decipher = crypto.createDecipheriv("aes-256-gcm", getEncryptionKey(), iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
