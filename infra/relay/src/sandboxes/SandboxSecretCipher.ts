import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as RelayConfiguration from "../Config.ts";
import * as WebCrypto from "../WebCrypto.ts";

const ENVELOPE_VERSION = "v1";
const IV_BYTE_LENGTH = 12;
const HKDF_SALT = new TextEncoder().encode("t3code-relay:sandbox-secrets:v1");
const HKDF_INFO = new TextEncoder().encode("aes-256-gcm:byoc-provider-credential");

export class SandboxSecretCipherNotConfigured extends Schema.TaggedError<SandboxSecretCipherNotConfigured>()(
  "SandboxSecretCipherNotConfigured",
  {},
) {
  override get message(): string {
    return "Hosted sandbox secret encryption is not configured on this relay.";
  }
}

export class SandboxSecretCipherError extends Schema.TaggedError<SandboxSecretCipherError>()(
  "SandboxSecretCipherError",
  {
    operation: Schema.Literals(["derive_key", "encrypt", "decrypt"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Sandbox secret cipher failed during ${this.operation}.`;
  }
}

export class SandboxSecretCipher extends Context.Service<
  SandboxSecretCipher,
  {
    readonly encrypt: (input: {
      readonly userId: string;
      readonly providerId: string;
      readonly plaintext: string;
    }) => Effect.Effect<string, SandboxSecretCipherNotConfigured | SandboxSecretCipherError>;
    readonly decrypt: (input: {
      readonly userId: string;
      readonly providerId: string;
      readonly ciphertext: string;
    }) => Effect.Effect<string, SandboxSecretCipherNotConfigured | SandboxSecretCipherError>;
  }
>()("t3code-relay/sandboxes/SandboxSecretCipher") {}

const aadBytes = (userId: string, providerId: string): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(`${userId}\u0000${providerId}`);

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
};

const make = Effect.gen(function* () {
  const config = yield* RelayConfiguration.RelayConfiguration;
  const webCrypto = yield* WebCrypto.WebCrypto;
  const random = yield* SecureRandom.SecureRandom;

  let cachedKey: CryptoKey | undefined;

  const deriveKey = Effect.fn("SandboxSecretCipher.deriveKey")(function* () {
    if (cachedKey !== undefined) return cachedKey;
    const rawMaster = config.sandboxSecretsKey
      ? Redacted.value(config.sandboxSecretsKey).trim()
      : "";
    if (rawMaster.length === 0) {
      return yield* new SandboxSecretCipherNotConfigured();
    }
    const key = yield* Effect.tryPromise({
      try: async () => {
        const keyMaterial = await webCrypto.subtle.importKey(
          "raw",
          new TextEncoder().encode(rawMaster),
          "HKDF",
          false,
          ["deriveKey"],
        );
        return await webCrypto.subtle.deriveKey(
          {
            name: "HKDF",
            hash: "SHA-256",
            salt: HKDF_SALT,
            info: HKDF_INFO,
          },
          keyMaterial,
          { name: "AES-GCM", length: 256 },
          false,
          ["encrypt", "decrypt"],
        );
      },
      catch: (cause) => new SandboxSecretCipherError({ operation: "derive_key", cause }),
    });
    cachedKey = key;
    return key;
  });

  const encrypt = Effect.fn("SandboxSecretCipher.encrypt")(function* (input: {
    readonly userId: string;
    readonly providerId: string;
    readonly plaintext: string;
  }) {
    const key = yield* deriveKey();
    const iv = yield* random
      .randomBytes(IV_BYTE_LENGTH)
      .pipe(
        Effect.mapError((cause) => new SandboxSecretCipherError({ operation: "encrypt", cause })),
      );
    const encrypted = yield* Effect.tryPromise({
      try: async () => {
        const buffer = await webCrypto.subtle.encrypt(
          {
            name: "AES-GCM",
            iv: toArrayBuffer(iv),
            additionalData: toArrayBuffer(aadBytes(input.userId, input.providerId)),
          },
          key,
          new TextEncoder().encode(input.plaintext),
        );
        return new Uint8Array(buffer);
      },
      catch: (cause) => new SandboxSecretCipherError({ operation: "encrypt", cause }),
    });
    return `${ENVELOPE_VERSION}:${Base64Url.encode(iv)}:${Base64Url.encode(encrypted)}`;
  });

  const decrypt = Effect.fn("SandboxSecretCipher.decrypt")(function* (input: {
    readonly userId: string;
    readonly providerId: string;
    readonly ciphertext: string;
  }) {
    const key = yield* deriveKey();
    const parts = input.ciphertext.split(":");
    if (parts.length !== 3 || parts[0] !== ENVELOPE_VERSION) {
      return yield* new SandboxSecretCipherError({
        operation: "decrypt",
        cause: new Error("Invalid encrypted sandbox secret envelope."),
      });
    }
    const decodedIv = Base64Url.decode(parts[1]!);
    const decodedData = Base64Url.decode(parts[2]!);
    if (
      Result.isFailure(decodedIv) ||
      Result.isFailure(decodedData) ||
      decodedIv.success.byteLength !== IV_BYTE_LENGTH
    ) {
      return yield* new SandboxSecretCipherError({
        operation: "decrypt",
        cause: new Error("Malformed encrypted sandbox secret payload."),
      });
    }
    return yield* Effect.tryPromise({
      try: async () => {
        const decrypted = await webCrypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: toArrayBuffer(decodedIv.success),
            additionalData: toArrayBuffer(aadBytes(input.userId, input.providerId)),
          },
          key,
          toArrayBuffer(decodedData.success),
        );
        return new TextDecoder().decode(decrypted);
      },
      catch: (cause) => new SandboxSecretCipherError({ operation: "decrypt", cause }),
    });
  });

  return SandboxSecretCipher.of({ encrypt, decrypt });
});

export const layer = Layer.effect(SandboxSecretCipher, make);
