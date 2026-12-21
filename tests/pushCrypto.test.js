import test from "node:test";
import assert from "node:assert/strict";
import {
  decryptPushSecret,
  encryptPushSecret,
  isEncryptedPushSecret,
} from "../src/utils/pushCrypto.js";

const validKey = Buffer.alloc(32, 7).toString("base64");

test("push subscription secrets encrypt and decrypt with the configured key", () => {
  const previousKey = process.env.PUSH_ENCRYPTION_KEY;
  process.env.PUSH_ENCRYPTION_KEY = validKey;
  try {
    const encrypted = encryptPushSecret("https://push.example/subscription");
    assert.equal(isEncryptedPushSecret(encrypted), true);
    assert.notEqual(encrypted.toString("utf8"), "https://push.example/subscription");
    assert.equal(decryptPushSecret(encrypted), "https://push.example/subscription");
  } finally {
    if (previousKey === undefined) delete process.env.PUSH_ENCRYPTION_KEY;
    else process.env.PUSH_ENCRYPTION_KEY = previousKey;
  }
});

test("push subscription secrets support legacy plaintext and reject tampering", () => {
  const previousKey = process.env.PUSH_ENCRYPTION_KEY;
  process.env.PUSH_ENCRYPTION_KEY = validKey;
  try {
    assert.equal(decryptPushSecret(Buffer.from("legacy-secret")), "legacy-secret");
    const encrypted = encryptPushSecret("auth-secret");
    encrypted[encrypted.length - 1] ^= 1;
    assert.throws(() => decryptPushSecret(encrypted));
  } finally {
    if (previousKey === undefined) delete process.env.PUSH_ENCRYPTION_KEY;
    else process.env.PUSH_ENCRYPTION_KEY = previousKey;
  }
});

test("push encryption rejects missing or invalid keys", () => {
  const previousKey = process.env.PUSH_ENCRYPTION_KEY;
  delete process.env.PUSH_ENCRYPTION_KEY;
  try {
    assert.throws(() => encryptPushSecret("secret"), /PUSH_ENCRYPTION_KEY/);
    process.env.PUSH_ENCRYPTION_KEY = Buffer.alloc(16, 1).toString("base64");
    assert.throws(() => encryptPushSecret("secret"), /32-byte key/);
  } finally {
    if (previousKey === undefined) delete process.env.PUSH_ENCRYPTION_KEY;
    else process.env.PUSH_ENCRYPTION_KEY = previousKey;
  }
});
