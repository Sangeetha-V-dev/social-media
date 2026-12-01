import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { env, requireEnv } from "@/config/env";

/**
 * AES-256-GCM encryption for social account credentials.
 * Design: docs/DATABASE_SCHEMA.md section 7.
 *
 * Stored format: `v<version>.<iv>.<auth_tag>.<ciphertext>`, each part base64url without padding.
 * - random 12-byte IV per value
 * - additional authenticated data = the row ID (`social_account_id`), so a ciphertext
 *   copied to another row does not decrypt
 * - new values use the active key version; reads use the version stored in the value
 *
 * Every failure throws `EncryptionError`. Messages never contain key material,
 * plaintext or ciphertext.
 */

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const VERSION_PATTERN = /^v([1-9]\d{0,8})$/;

export type EncryptionErrorCode =
  /** The keyring is unusable: wrong key length or no key for the active version. */
  | "INVALID_KEYRING"
  /** The row ID (additional authenticated data) is empty. */
  | "INVALID_AAD"
  /** The stored value does not have the `v<n>.<iv>.<tag>.<ciphertext>` shape. */
  | "MALFORMED_CIPHERTEXT"
  /** The value was written with a key version that is not in the keyring. */
  | "UNKNOWN_KEY_VERSION"
  /** Authentication failed: tampered value, wrong row ID or wrong key. */
  | "DECRYPTION_FAILED";

export class EncryptionError extends Error {
  readonly code: EncryptionErrorCode;

  constructor(code: EncryptionErrorCode, message: string) {
    super(message);
    this.name = "EncryptionError";
    this.code = code;
  }
}

export type Keyring = {
  /** Version used for new values. */
  readonly activeVersion: number;
  /** 32-byte keys by version. */
  readonly keys: ReadonlyMap<number, Buffer>;
};

/** Builds a keyring and checks it: every key is 32 bytes and the active version has a key. */
export function createKeyring(
  keys: ReadonlyMap<number, Buffer> | Readonly<Record<number, Buffer>>,
  activeVersion: number,
): Keyring {
  const map =
    keys instanceof Map
      ? new Map<number, Buffer>(keys)
      : new Map<number, Buffer>(
          Object.entries(keys as Readonly<Record<number, Buffer>>).map(([version, key]) => [
            Number(version),
            key,
          ]),
        );
  for (const [version, key] of map) {
    if (!Number.isInteger(version) || version < 1) {
      throw new EncryptionError("INVALID_KEYRING", "Key versions must be positive integers.");
    }
    if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
      throw new EncryptionError(
        "INVALID_KEYRING",
        `Encryption key version ${version} must be exactly ${KEY_BYTES} bytes.`,
      );
    }
  }
  if (!map.has(activeVersion)) {
    throw new EncryptionError(
      "INVALID_KEYRING",
      `There is no encryption key for the active version ${activeVersion}.`,
    );
  }
  return { activeVersion, keys: map };
}

/**
 * Keyring from `TOKEN_ENCRYPTION_KEYS` and `TOKEN_ENCRYPTION_ACTIVE_VERSION`.
 * Throws `MissingEnvError` when the keys are not configured.
 */
export function getTokenKeyring(): Keyring {
  return createKeyring(requireEnv("TOKEN_ENCRYPTION_KEYS"), env.TOKEN_ENCRYPTION_ACTIVE_VERSION);
}

function assertRowId(rowId: string): void {
  if (typeof rowId !== "string" || rowId.length === 0) {
    throw new EncryptionError("INVALID_AAD", "A row ID is required to bind the ciphertext to its row.");
  }
}

function decodePart(part: string | undefined, expectedBytes?: number): Buffer {
  if (part === undefined || !BASE64URL_PATTERN.test(part)) {
    throw new EncryptionError("MALFORMED_CIPHERTEXT", "Stored ciphertext has an unexpected format.");
  }
  const bytes = Buffer.from(part, "base64url");
  if (expectedBytes !== undefined && bytes.length !== expectedBytes) {
    throw new EncryptionError("MALFORMED_CIPHERTEXT", "Stored ciphertext has an unexpected format.");
  }
  return bytes;
}

/** Key version a stored value was written with. Use it to fill `key_version` and to find rows to re-encrypt. */
export function getCiphertextKeyVersion(stored: string): number {
  const match = typeof stored === "string" ? VERSION_PATTERN.exec(stored.split(".")[0] ?? "") : null;
  if (!match?.[1]) {
    throw new EncryptionError("MALFORMED_CIPHERTEXT", "Stored ciphertext has an unexpected format.");
  }
  return Number(match[1]);
}

/**
 * Encrypts `plaintext` with the active key version, bound to `rowId`.
 * Returns `v<version>.<iv>.<auth_tag>.<ciphertext>`.
 */
export function encryptSecret(
  plaintext: string,
  rowId: string,
  keyring: Keyring = getTokenKeyring(),
): string {
  assertRowId(rowId);
  const key = keyring.keys.get(keyring.activeVersion);
  if (!key || key.length !== KEY_BYTES) {
    throw new EncryptionError(
      "INVALID_KEYRING",
      `There is no usable encryption key for the active version ${keyring.activeVersion}.`,
    );
  }

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(Buffer.from(rowId, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    `v${keyring.activeVersion}`,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

/**
 * Decrypts a value written by `encryptSecret`, using the key version stored in it.
 * Throws `EncryptionError` on any problem; it never returns partial or unauthenticated data.
 */
export function decryptSecret(
  stored: string,
  rowId: string,
  keyring: Keyring = getTokenKeyring(),
): string {
  assertRowId(rowId);
  const version = getCiphertextKeyVersion(stored);
  const parts = stored.split(".");
  if (parts.length !== 4) {
    throw new EncryptionError("MALFORMED_CIPHERTEXT", "Stored ciphertext has an unexpected format.");
  }
  const iv = decodePart(parts[1], IV_BYTES);
  const authTag = decodePart(parts[2], AUTH_TAG_BYTES);
  // An empty plaintext produces an empty ciphertext part.
  const ciphertext = parts[3] === "" ? Buffer.alloc(0) : decodePart(parts[3]);

  const key = keyring.keys.get(version);
  if (!key) {
    throw new EncryptionError(
      "UNKNOWN_KEY_VERSION",
      `No encryption key is configured for key version ${version}.`,
    );
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAAD(Buffer.from(rowId, "utf8"));
    decipher.setAuthTag(authTag);
    // `final()` throws when the tag does not verify; nothing is returned before it succeeds.
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString("utf8");
  } catch {
    throw new EncryptionError(
      "DECRYPTION_FAILED",
      "The value could not be decrypted: it was altered, belongs to another row, or the key is wrong.",
    );
  }
}

/** True when a stored value was not written with the active key version (it needs re-encryption). */
export function needsReencryption(stored: string, keyring: Keyring = getTokenKeyring()): boolean {
  return getCiphertextKeyVersion(stored) !== keyring.activeVersion;
}

/** Decrypts with the stored version and encrypts again with the active version. For the rotation job. */
export function reencryptSecret(
  stored: string,
  rowId: string,
  keyring: Keyring = getTokenKeyring(),
): string {
  return encryptSecret(decryptSecret(stored, rowId, keyring), rowId, keyring);
}
