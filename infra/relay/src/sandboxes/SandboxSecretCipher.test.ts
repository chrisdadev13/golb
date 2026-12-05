import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import * as RelayConfiguration from "../Config.ts";
import * as WebCrypto from "../WebCrypto.ts";
import * as SandboxSecretCipher from "./SandboxSecretCipher.ts";

const makeConfig = (
  sandboxSecretsKey?: string,
): RelayConfiguration.RelayConfiguration["Service"] => ({
  relayIssuer: "https://relay.example.test",
  apns: null,
  clerkSecretKey: Redacted.make("clerk-secret"),
  clerkPublishableKey: "pk_test",
  clerkJwtAudience: "t3-code-relay",
  apnsDeliveryJobSigningSecret: Redacted.make("apns-secret"),
  ...(sandboxSecretsKey !== undefined
    ? { sandboxSecretsKey: Redacted.make(sandboxSecretsKey) }
    : {}),
  cloudMintPrivateKey: Redacted.make("mint-priv"),
  cloudMintPublicKey: "mint-pub",
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
});

const makeLayer = (sandboxSecretsKey?: string) =>
  SandboxSecretCipher.layer.pipe(
    Layer.provide(
      Layer.succeed(RelayConfiguration.RelayConfiguration, makeConfig(sandboxSecretsKey)),
    ),
    Layer.provide(Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle })),
    Layer.provide(NodeCryptoLayer.layer),
  );

describe("SandboxSecretCipher", () => {
  it.effect("encrypts and decrypts secrets with AES-256-GCM and unique IVs", () =>
    Effect.gen(function* () {
      const cipher = yield* SandboxSecretCipher.SandboxSecretCipher;
      const plaintext = "boat_live_secret_token_12345";

      const first = yield* cipher.encrypt({
        userId: "user_a",
        providerId: "boat-prod",
        plaintext,
      });
      const second = yield* cipher.encrypt({
        userId: "user_a",
        providerId: "boat-prod",
        plaintext,
      });

      expect(first).toMatch(/^v1:/);
      expect(first).not.toContain(plaintext);
      expect(first).not.toBe(second);

      const decrypted = yield* cipher.decrypt({
        userId: "user_a",
        providerId: "boat-prod",
        ciphertext: first,
      });
      expect(decrypted).toBe(plaintext);
    }).pipe(Effect.provide(makeLayer("0123456789abcdef0123456789abcdef"))),
  );

  it.effect("binds ciphertext to userId and providerId via AAD and rejects tampering", () =>
    Effect.gen(function* () {
      const cipher = yield* SandboxSecretCipher.SandboxSecretCipher;
      const ciphertext = yield* cipher.encrypt({
        userId: "user_a",
        providerId: "boat-prod",
        plaintext: "vercel_tok_xyz",
      });

      const wrongUser = yield* Effect.exit(
        cipher.decrypt({ userId: "user_b", providerId: "boat-prod", ciphertext }),
      );
      expect(Exit.isFailure(wrongUser)).toBe(true);

      const wrongProvider = yield* Effect.exit(
        cipher.decrypt({ userId: "user_a", providerId: "boat-other", ciphertext }),
      );
      expect(Exit.isFailure(wrongProvider)).toBe(true);

      const tampered = `${ciphertext.slice(0, -4)}AAAA`;
      const tamperedExit = yield* Effect.exit(
        cipher.decrypt({ userId: "user_a", providerId: "boat-prod", ciphertext: tampered }),
      );
      expect(Exit.isFailure(tamperedExit)).toBe(true);
    }).pipe(Effect.provide(makeLayer("0123456789abcdef0123456789abcdef"))),
  );

  it.effect("fails with SandboxSecretCipherNotConfigured when key is unset", () =>
    Effect.gen(function* () {
      const cipher = yield* SandboxSecretCipher.SandboxSecretCipher;
      const result = yield* Effect.exit(
        cipher.encrypt({ userId: "user_a", providerId: "boat-1", plaintext: "secret" }),
      );
      expect(Exit.isFailure(result)).toBe(true);
    }).pipe(Effect.provide(makeLayer(undefined))),
  );
});
