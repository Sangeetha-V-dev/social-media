// @vitest-environment node
import { randomBytes } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { MissingEnvError, resetEnvCache } from "@/config/env";

import {
  EncryptionError,
  createKeyring,
  decryptSecret,
  encryptSecret,
  getCiphertextKeyVersion,
  getTokenKeyring,
  needsReencryption,
  reencryptSecret,
  type EncryptionErrorCode,
} from "./encryption";

const ROW_A = "0b8f4c1e-6f0a-4a57-9a53-0d0f5b9f8a11";
const ROW_B = "7c1d2e3f-1a2b-4c3d-8e9f-aabbccddeeff";
const SECRET = "EAAG-example-access-token-ñ-✓";

const key1 = randomBytes(32);
const key2 = randomBytes(32);
const keyringV1 = createKeyring(new Map([[1, key1]]), 1);

function errorCode(run: () => unknown): EncryptionErrorCode | "no error" {
  try {
    run();
  } catch (error) {
    if (error instanceof EncryptionError) return error.code;
    throw error;
  }
  return "no error";
}

/** Flips one bit in one dot-separated part of a stored value. */
function tamper(stored: string, partIndex: number): string {
  const parts = stored.split(".");
  const bytes = Buffer.from(parts[partIndex] ?? "", "base64url");
  bytes[0] = (bytes[0] ?? 0) ^ 0x01;
  parts[partIndex] = bytes.toString("base64url");
  return parts.join(".");
}

describe("encryptSecret / decryptSecret", () => {
  it("round-trips, including unicode and the empty string", () => {
    for (const plaintext of [SECRET, "", "a", "x".repeat(5000)]) {
      const stored = encryptSecret(plaintext, ROW_A, keyringV1);
      expect(decryptSecret(stored, ROW_A, keyringV1)).toBe(plaintext);
    }
  });

  it("stores v<version>.<iv>.<tag>.<ciphertext> with base64url parts, a 12-byte IV and a 16-byte tag", () => {
    const stored = encryptSecret(SECRET, ROW_A, keyringV1);
    expect(stored).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const [version, iv, tag, ciphertext] = stored.split(".");
    expect(version).toBe("v1");
    expect(Buffer.from(iv ?? "", "base64url")).toHaveLength(12);
    expect(Buffer.from(tag ?? "", "base64url")).toHaveLength(16);
    expect(Buffer.from(ciphertext ?? "", "base64url")).toHaveLength(Buffer.byteLength(SECRET, "utf8"));
    expect(stored).not.toContain(SECRET);
    expect(getCiphertextKeyVersion(stored)).toBe(1);
  });

  it("uses a fresh random IV for every value", () => {
    const values = new Set(Array.from({ length: 50 }, () => encryptSecret(SECRET, ROW_A, keyringV1)));
    expect(values.size).toBe(50);
    const ivs = new Set([...values].map((value) => value.split(".")[1]));
    expect(ivs.size).toBe(50);
  });

  it.each([
    ["IV", 1],
    ["auth tag", 2],
    ["ciphertext", 3],
  ])("fails on a tampered %s", (_name, partIndex) => {
    const stored = encryptSecret(SECRET, ROW_A, keyringV1);
    expect(errorCode(() => decryptSecret(tamper(stored, partIndex), ROW_A, keyringV1))).toBe(
      "DECRYPTION_FAILED",
    );
  });

  it("fails on a truncated ciphertext instead of returning part of the value", () => {
    const stored = encryptSecret(SECRET, ROW_A, keyringV1);
    const parts = stored.split(".");
    const shorter = Buffer.from(parts[3] ?? "", "base64url").subarray(0, 5).toString("base64url");
    const truncated = [parts[0], parts[1], parts[2], shorter].join(".");
    expect(errorCode(() => decryptSecret(truncated, ROW_A, keyringV1))).toBe("DECRYPTION_FAILED");
  });

  it("fails with the wrong row ID (ciphertext copied to another row)", () => {
    const stored = encryptSecret(SECRET, ROW_A, keyringV1);
    expect(errorCode(() => decryptSecret(stored, ROW_B, keyringV1))).toBe("DECRYPTION_FAILED");
  });

  it("fails with the wrong key for the same version", () => {
    const stored = encryptSecret(SECRET, ROW_A, keyringV1);
    const otherKeyring = createKeyring(new Map([[1, key2]]), 1);
    expect(errorCode(() => decryptSecret(stored, ROW_A, otherKeyring))).toBe("DECRYPTION_FAILED");
  });

  it("fails on an unknown key version", () => {
    const keyringV2Only = createKeyring(new Map([[2, key2]]), 2);
    const stored = encryptSecret(SECRET, ROW_A, keyringV1);
    expect(errorCode(() => decryptSecret(stored, ROW_A, keyringV2Only))).toBe("UNKNOWN_KEY_VERSION");
    // Relabelling the version does not help either: the key differs.
    const relabelled = stored.replace(/^v1\./, "v2.");
    expect(errorCode(() => decryptSecret(relabelled, ROW_A, keyringV2Only))).toBe("DECRYPTION_FAILED");
  });

  it.each([
    "",
    "plain-text-token",
    "v1.only.three",
    "v1.a.b.c.d",
    "1.aaaa.bbbb.cccc",
    "v0.aaaa.bbbb.cccc",
    "vx.aaaa.bbbb.cccc",
    "v1.****.bbbb.cccc",
    "v1.AAAA.AAAA.AAAA", // IV and tag of the wrong length
  ])("rejects the malformed value %j", (stored) => {
    expect(errorCode(() => decryptSecret(stored, ROW_A, keyringV1))).toBe("MALFORMED_CIPHERTEXT");
  });

  it("requires a row ID", () => {
    expect(errorCode(() => encryptSecret(SECRET, "", keyringV1))).toBe("INVALID_AAD");
    const stored = encryptSecret(SECRET, ROW_A, keyringV1);
    expect(errorCode(() => decryptSecret(stored, "", keyringV1))).toBe("INVALID_AAD");
  });

  it("never puts the plaintext, the ciphertext or the key in an error message", () => {
    const stored = encryptSecret(SECRET, ROW_A, keyringV1);
    const attempts = [
      () => decryptSecret(tamper(stored, 3), ROW_A, keyringV1),
      () => decryptSecret(stored, ROW_B, keyringV1),
      () => decryptSecret(`${stored}.extra`, ROW_A, keyringV1),
      () => decryptSecret(stored, ROW_A, createKeyring(new Map([[2, key2]]), 2)),
    ];
    for (const attempt of attempts) {
      let message = "";
      try {
        attempt();
      } catch (error) {
        message = error instanceof Error ? `${error.message} ${String(error.cause ?? "")}` : "";
      }
      expect(message).not.toBe("");
      expect(message).not.toContain(SECRET);
      expect(message).not.toContain(stored.split(".")[3]);
      expect(message).not.toContain(key1.toString("base64"));
      expect(message).not.toContain(key1.toString("base64url"));
    }
  });
});

describe("key rotation", () => {
  it("old ciphertext still decrypts after the active version changes; new values use the new version", () => {
    const oldStored = encryptSecret(SECRET, ROW_A, keyringV1);

    const rotated = createKeyring(
      new Map([
        [1, key1],
        [2, key2],
      ]),
      2,
    );
    expect(decryptSecret(oldStored, ROW_A, rotated)).toBe(SECRET);
    expect(needsReencryption(oldStored, rotated)).toBe(true);

    const newStored = encryptSecret(SECRET, ROW_A, rotated);
    expect(getCiphertextKeyVersion(newStored)).toBe(2);
    expect(needsReencryption(newStored, rotated)).toBe(false);
    expect(decryptSecret(newStored, ROW_A, rotated)).toBe(SECRET);

    // The re-encrypt job moves the old value to the new key...
    const reencrypted = reencryptSecret(oldStored, ROW_A, rotated);
    expect(getCiphertextKeyVersion(reencrypted)).toBe(2);
    expect(decryptSecret(reencrypted, ROW_A, rotated)).toBe(SECRET);

    // ...after which the old key can be removed.
    const newOnly = createKeyring(new Map([[2, key2]]), 2);
    expect(decryptSecret(reencrypted, ROW_A, newOnly)).toBe(SECRET);
    expect(errorCode(() => decryptSecret(oldStored, ROW_A, newOnly))).toBe("UNKNOWN_KEY_VERSION");
  });
});

describe("createKeyring", () => {
  it("accepts a Map or a record", () => {
    expect(createKeyring({ 1: key1, 2: key2 }, 2).keys.size).toBe(2);
    expect(createKeyring(new Map([[3, key1]]), 3).activeVersion).toBe(3);
  });

  it("rejects keys that are not 32 bytes", () => {
    expect(errorCode(() => createKeyring(new Map([[1, randomBytes(16)]]), 1))).toBe("INVALID_KEYRING");
    expect(errorCode(() => createKeyring(new Map([[1, randomBytes(33)]]), 1))).toBe("INVALID_KEYRING");
  });

  it("rejects an active version without a key, and bad version numbers", () => {
    expect(errorCode(() => createKeyring(new Map([[1, key1]]), 2))).toBe("INVALID_KEYRING");
    expect(errorCode(() => createKeyring(new Map(), 1))).toBe("INVALID_KEYRING");
    expect(errorCode(() => createKeyring(new Map([[0, key1]]), 0))).toBe("INVALID_KEYRING");
    expect(errorCode(() => createKeyring(new Map([[1.5, key1]]), 1.5))).toBe("INVALID_KEYRING");
  });
});

describe("keyring from the environment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  function stubBase(): void {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    resetEnvCache();
  }

  it("encrypts with the active version from TOKEN_ENCRYPTION_KEYS", () => {
    stubBase();
    vi.stubEnv(
      "TOKEN_ENCRYPTION_KEYS",
      JSON.stringify({ "1": key1.toString("base64"), "2": key2.toString("base64") }),
    );
    vi.stubEnv("TOKEN_ENCRYPTION_ACTIVE_VERSION", "2");

    expect(getTokenKeyring().activeVersion).toBe(2);
    const stored = encryptSecret(SECRET, ROW_A);
    expect(getCiphertextKeyVersion(stored)).toBe(2);
    expect(decryptSecret(stored, ROW_A)).toBe(SECRET);
    expect(decryptSecret(encryptSecret(SECRET, ROW_A, keyringV1), ROW_A)).toBe(SECRET);
  });

  it("throws an error naming the variable when the keys are not configured", () => {
    stubBase();
    vi.stubEnv("TOKEN_ENCRYPTION_KEYS", "");
    expect(() => encryptSecret(SECRET, ROW_A)).toThrow(MissingEnvError);
    expect(() => encryptSecret(SECRET, ROW_A)).toThrow(/TOKEN_ENCRYPTION_KEYS/);
  });
});
