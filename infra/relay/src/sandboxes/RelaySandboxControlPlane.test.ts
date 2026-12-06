import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "@effect/vitest";
import type { ManagedSandbox, SandboxId, SandboxProviderId } from "@t3tools/contracts";
import {
  RelayApi,
  RelayAuthInvalidError,
  RelayClientAuth,
  RelayClientPrincipal,
} from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as RelayConfiguration from "../Config.ts";
import * as WebCrypto from "../WebCrypto.ts";
import * as RelaySandboxControlPlane from "./RelaySandboxControlPlane.ts";
import * as RelaySandboxHttpApi from "./RelaySandboxHttpApi.ts";
import * as RelaySandboxStore from "./RelaySandboxStore.ts";
import * as SandboxSecretCipher from "./SandboxSecretCipher.ts";

const relaySettings: RelayConfiguration.RelayConfiguration["Service"] = {
  relayIssuer: "https://relay.example.test",
  apns: null,
  clerkSecretKey: Redacted.make("clerk-secret"),
  clerkPublishableKey: "pk_test",
  clerkJwtAudience: "t3-code-relay",
  apnsDeliveryJobSigningSecret: Redacted.make("apns-secret"),
  sandboxSecretsKey: Redacted.make("test-sandbox-master-secret-key-32bytes!"),
  cloudMintPrivateKey: Redacted.make("mint-priv"),
  cloudMintPublicKey: "mint-pub",
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
};

function makeInMemorySandboxStore() {
  const providers = new Map<string, RelaySandboxStore.StoredRelaySandboxProvider>();
  const sandboxes = new Map<string, ManagedSandbox>();

  const pKey = (userId: string, providerId: string) => `${userId}\u0000${providerId}`;
  const sKey = (userId: string, sandboxId: string) => `${userId}\u0000${sandboxId}`;

  const service = RelaySandboxStore.RelaySandboxStore.of({
    listProviders: (userId) =>
      Effect.succeed(
        [...providers.values()]
          .filter((entry) => entry.userId === userId)
          .toSorted((a, b) => Number(b.isDefault) - Number(a.isDefault)),
      ),
    getProvider: (userId, providerId) =>
      Effect.succeed(Option.fromUndefinedOr(providers.get(pKey(userId, providerId)))),
    upsertProvider: (provider) =>
      Effect.sync(() => {
        if (provider.isDefault) {
          for (const [key, existing] of providers.entries()) {
            if (
              existing.userId === provider.userId &&
              existing.providerId !== provider.providerId
            ) {
              providers.set(key, { ...existing, isDefault: false });
            }
          }
        }
        providers.set(pKey(provider.userId, provider.providerId), provider);
      }),
    deleteProvider: (userId, providerId) =>
      Effect.sync(() => providers.delete(pKey(userId, providerId))),
    listSandboxes: (userId, options) =>
      Effect.succeed(
        [...sandboxes.entries()]
          .filter(([key, box]) => {
            if (!key.startsWith(`${userId}\u0000`)) return false;
            if (!options?.includeDestroyed && box.status === "destroyed") return false;
            if (options?.providerId && box.providerId !== options.providerId) return false;
            return true;
          })
          .map(([, box]) => box),
      ),
    getSandbox: (userId, sandboxId) =>
      Effect.succeed(Option.fromUndefinedOr(sandboxes.get(sKey(userId, sandboxId)))),
    upsertSandbox: (userId, sandbox) =>
      Effect.sync(() => {
        sandboxes.set(sKey(userId, sandbox.sandboxId), sandbox);
      }),
  });

  return { service, providers, sandboxes };
}

function makeFakeCloudHttp() {
  const capturedCommands: Array<{
    readonly url: string;
    readonly body: unknown;
    readonly auth: string | undefined;
  }> = [];
  const boatBoxes = new Map<
    string,
    { id: string; status: string; url: string; snapshotId?: string }
  >();
  const vercelBoxes = new Map<string, { id: string; status: string; subdomain: string }>();

  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      const auth = request.headers.authorization;
      const rawBody =
        request.body._tag === "Uint8Array"
          ? new TextDecoder().decode(request.body.body)
          : undefined;
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : undefined;

      const jsonResponse = (status: number, payload: unknown) =>
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(payload), {
            status,
            headers: { "content-type": "application/json" },
          }),
        );

      // Boat.dev mock API
      if (url.hostname === "boat.dev") {
        if (auth !== "Bearer boat_secret_key_123") {
          return jsonResponse(401, { error: "unauthorized" });
        }
        if (request.method === "GET" && url.pathname === "/api/v1/sandboxes") {
          return jsonResponse(200, { sandboxes: [...boatBoxes.values()] });
        }
        if (request.method === "POST" && url.pathname === "/api/v1/sandboxes") {
          const id = `boat_${String(body?.name ?? "box")}`;
          const box = { id, status: "running", url: `https://${id}.boat.test` };
          boatBoxes.set(id, box);
          return jsonResponse(200, { sandbox: box });
        }
        if (request.method === "POST" && url.pathname.endsWith("/host")) {
          const id = url.pathname.split("/")[4]!;
          return jsonResponse(200, { url: `https://${id}.boat.test` });
        }
        if (request.method === "POST" && url.pathname.endsWith("/commands")) {
          capturedCommands.push({ url: request.url, body, auth });
          return jsonResponse(200, { ok: true });
        }
        if (request.method === "POST" && url.pathname.endsWith("/stop")) {
          const id = url.pathname.split("/")[4]!;
          const box = boatBoxes.get(id)!;
          box.status = "sleeping";
          return jsonResponse(200, { sandbox: box });
        }
        if (request.method === "POST" && url.pathname.endsWith("/resume")) {
          const id = url.pathname.split("/")[4]!;
          const box = boatBoxes.get(id)!;
          box.status = "running";
          return jsonResponse(200, { sandbox: box });
        }
        if (request.method === "POST" && url.pathname.endsWith("/snapshot")) {
          const id = url.pathname.split("/")[4]!;
          const snap = `snap_${id}_${String(body?.name ?? "auto")}`;
          const box = boatBoxes.get(id)!;
          box.snapshotId = snap;
          return jsonResponse(200, { snapshotId: snap });
        }
        if (request.method === "DELETE" && url.pathname.startsWith("/api/v1/sandboxes/")) {
          const id = url.pathname.split("/")[4]!;
          boatBoxes.delete(id);
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
        }
      }

      // Vercel Sandbox mock API
      if (url.hostname === "api.vercel.com") {
        if (auth !== "Bearer vercel_secret_tok_456") {
          return jsonResponse(401, { error: "unauthorized" });
        }
        if (request.method === "GET" && url.pathname === "/v2/user") {
          return jsonResponse(200, { user: { username: "acme-dev" } });
        }
        if (request.method === "POST" && url.pathname === "/v2/sandboxes") {
          const id = `vsb_${String(body?.name ?? "box")}`;
          const box = { id, status: "running", subdomain: id };
          vercelBoxes.set(id, box);
          return jsonResponse(200, {
            sandbox: {
              id,
              status: "running",
              routes: [{ port: 3773, subdomain: id }],
            },
          });
        }
        if (request.method === "POST" && url.pathname.endsWith("/cmd")) {
          capturedCommands.push({ url: request.url, body, auth });
          return jsonResponse(200, { ok: true });
        }
        if (request.method === "DELETE" && url.pathname.startsWith("/v2/sandboxes/")) {
          const id = url.pathname.split("/")[3]!;
          vercelBoxes.delete(id);
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
        }
      }

      return jsonResponse(404, { error: "not_found" });
    }),
  );

  return { client, capturedCommands, boatBoxes, vercelBoxes };
}

describe("RelaySandboxControlPlane HTTP API", () => {
  it.effect(
    "stores encrypted BYOC configs and runs full laptop-free sandbox lifecycle with per-user isolation",
    () => {
      const store = makeInMemorySandboxStore();
      const cloudHttp = makeFakeCloudHttp();

      const layerHandlers = RelaySandboxHttpApi.layerApi.pipe(
        Layer.provide(RelaySandboxControlPlane.layer),
        Layer.provide(Layer.succeed(RelaySandboxStore.RelaySandboxStore, store.service)),
        Layer.provide(SandboxSecretCipher.layer),
        Layer.provide(Layer.succeed(RelayConfiguration.RelayConfiguration, relaySettings)),
        Layer.provide(Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle })),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, cloudHttp.client)),
        Layer.provide(NodeCryptoLayer.layer),
        Layer.provideMerge(
          Layer.succeed(RelayClientAuth, {
            clientBearer: (effect, { credential }) => {
              const token = Redacted.value(credential);
              if (token === "clerk-user-1") {
                return Effect.provideService(effect, RelayClientPrincipal, {
                  userId: "user_1",
                  token,
                });
              }
              if (token === "clerk-user-2") {
                return Effect.provideService(effect, RelayClientPrincipal, {
                  userId: "user_2",
                  token,
                });
              }
              return Effect.fail(
                new RelayAuthInvalidError({
                  code: "auth_invalid",
                  reason: "invalid_bearer",
                  traceId: "test-trace",
                }),
              );
            },
          }),
        ),
      );

      return Effect.gen(function* () {
        const app = yield* Effect.acquireRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.sandboxes)).pipe(
                Layer.provide(layerHandlers),
                Layer.provide(HttpServer.layerServices),
              ),
              { disableLogger: true },
            ),
          ),
          (a) => Effect.promise(() => a.dispose()),
        );

        const req = (method: string, path: string, token: string, body?: unknown) =>
          Effect.promise(() =>
            app.handler(
              new Request(`https://relay.example.test${path}`, {
                method,
                headers: {
                  authorization: `Bearer ${token}`,
                  ...(body !== undefined ? { "content-type": "application/json" } : {}),
                },
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
              }),
            ),
          );

        // 1. Invalid Clerk token is rejected with 401
        const unauth = yield* req("GET", "/v1/client/sandbox-providers", "bad-token");
        expect(unauth.status).toBe(401);

        // 2. SSRF protection rejects private/loopback custom apiBaseUrl
        const ssrf = yield* req("POST", "/v1/client/sandbox-providers", "clerk-user-1", {
          id: "bad-boat",
          kind: "boat",
          label: "Bad",
          secret: "boat_secret_key_123",
          apiBaseUrl: "https://127.0.0.1:8443",
        });
        expect(ssrf.status).toBe(400);

        // 3. Upsert Boat.dev BYOC provider (encrypted at rest, never echoed back)
        const upsertBoat = yield* req("POST", "/v1/client/sandbox-providers", "clerk-user-1", {
          id: "boat-main" as SandboxProviderId,
          kind: "boat",
          label: "Boat Main",
          secret: "boat_secret_key_123",
          defaultIngressMode: "tunnel",
          maxConcurrentSandboxes: 1,
        });
        expect(upsertBoat.status).toBe(200);
        expect(upsertBoat.headers.get("cache-control")).toBe("no-store");
        const upsertBoatText = yield* Effect.promise(() => upsertBoat.text());
        expect(upsertBoatText).not.toContain("boat_secret_key_123");
        const upsertBoatJson = JSON.parse(upsertBoatText) as {
          provider: { id: string; hasSecret: boolean; isDefault: boolean };
        };
        expect(upsertBoatJson.provider.hasSecret).toBe(true);
        expect(upsertBoatJson.provider.isDefault).toBe(true);

        // Verify ciphertext stored in DB does not contain plaintext
        const storedBoat = store.providers.get("user_1\u0000boat-main");
        expect(storedBoat?.encryptedSecret).toMatch(/^v1:/);
        expect(storedBoat?.encryptedSecret).not.toContain("boat_secret_key_123");

        // 4. Updating metadata without secret preserves existing encrypted secret
        const updateBoat = yield* req("POST", "/v1/client/sandbox-providers", "clerk-user-1", {
          id: "boat-main" as SandboxProviderId,
          kind: "boat",
          label: "Boat Renamed",
          defaultIngressMode: "tunnel",
          maxConcurrentSandboxes: 1,
        });
        expect(updateBoat.status).toBe(200);
        expect(store.providers.get("user_1\u0000boat-main")?.encryptedSecret).toBe(
          storedBoat?.encryptedSecret,
        );

        // 5. Test provider connection
        const testBoat = yield* req(
          "POST",
          "/v1/client/sandbox-providers/boat-main/test",
          "clerk-user-1",
        );
        expect(testBoat.status).toBe(200);
        expect(yield* Effect.promise(() => testBoat.json())).toMatchObject({
          ok: true,
          providerKind: "boat",
        });

        // 6. Create sandbox directly from relay (laptop offline) with tunnel ingress
        const createRes = yield* req("POST", "/v1/client/sandboxes", "clerk-user-1", {
          label: "Hosted PR Box",
          repoUrl: "https://github.com/acme/app.git",
          branch: "feat/hosted",
        });
        expect(createRes.status).toBe(200);
        const created = (yield* Effect.promise(() => createRes.json())) as {
          sandbox: ManagedSandbox;
        };
        expect(created.sandbox.status).toBe("running");
        expect(created.sandbox.spec.ingressMode).toBe("tunnel");
        expect(created.sandbox.endpointUrl).toContain(".boat.test");

        // Verify bootstrap script sent to Boat.dev used loopback + tunnel fallback
        const bootstrapCmd = cloudHttp.capturedCommands[0]?.body as { command?: string };
        expect(bootstrapCmd.command).toContain("--host 127.0.0.1");
        expect(bootstrapCmd.command).toContain("t3 up --connect --no-lan");

        // 7. Creating additional active sandboxes is not artificially capped
        const secondRes = yield* req("POST", "/v1/client/sandboxes", "clerk-user-1", {
          label: "Second box",
        });
        expect(secondRes.status).toBe(200);
        const secondCreated = (yield* Effect.promise(() => secondRes.json())) as {
          sandbox: ManagedSandbox;
        };
        const secondDestroy = yield* req(
          "DELETE",
          `/v1/client/sandboxes/${secondCreated.sandbox.sandboxId}`,
          "clerk-user-1",
        );
        expect(secondDestroy.status).toBe(200);

        // 8. Cross-user isolation: user_2 cannot list or pause user_1's sandbox
        const user2List = yield* req("GET", "/v1/client/sandboxes", "clerk-user-2");
        expect(user2List.status).toBe(200);
        expect(yield* Effect.promise(() => user2List.json())).toEqual({ sandboxes: [] });
        const user2Pause = yield* req(
          "POST",
          `/v1/client/sandboxes/${created.sandbox.sandboxId}/pause`,
          "clerk-user-2",
        );
        expect(user2Pause.status).toBe(404);

        // 9. Pause, resume, snapshot, reconcile, destroy
        const pauseRes = yield* req(
          "POST",
          `/v1/client/sandboxes/${created.sandbox.sandboxId}/pause`,
          "clerk-user-1",
        );
        expect(pauseRes.status).toBe(200);
        expect(
          ((yield* Effect.promise(() => pauseRes.json())) as { sandbox: ManagedSandbox }).sandbox
            .status,
        ).toBe("sleeping");

        const resumeRes = yield* req(
          "POST",
          `/v1/client/sandboxes/${created.sandbox.sandboxId}/resume`,
          "clerk-user-1",
        );
        expect(resumeRes.status).toBe(200);
        expect(
          ((yield* Effect.promise(() => resumeRes.json())) as { sandbox: ManagedSandbox }).sandbox
            .status,
        ).toBe("running");

        const snapRes = yield* req(
          "POST",
          `/v1/client/sandboxes/${created.sandbox.sandboxId}/snapshot`,
          "clerk-user-1",
          { name: "warm" },
        );
        expect(snapRes.status).toBe(200);
        expect(yield* Effect.promise(() => snapRes.json())).toMatchObject({
          snapshotId: expect.stringContaining("_warm"),
        });

        // Simulate an orphan box on Boat.dev and verify reconcile reports it
        cloudHttp.boatBoxes.set("boat_orphan", {
          id: "boat_orphan",
          status: "running",
          url: "https://orphan.boat.test",
        });
        const reconcileRes = yield* req(
          "POST",
          "/v1/client/sandboxes/reconcile",
          "clerk-user-1",
          {},
        );
        expect(reconcileRes.status).toBe(200);
        expect(yield* Effect.promise(() => reconcileRes.json())).toMatchObject({
          orphansFound: 1,
        });

        const destroyRes = yield* req(
          "DELETE",
          `/v1/client/sandboxes/${created.sandbox.sandboxId}`,
          "clerk-user-1",
        );
        expect(destroyRes.status).toBe(200);
        expect(yield* Effect.promise(() => destroyRes.json())).toEqual({
          sandboxId: created.sandbox.sandboxId as SandboxId,
        });

        // 10. Vercel Sandbox provider test + create + destroy
        const upsertVercel = yield* req("POST", "/v1/client/sandbox-providers", "clerk-user-1", {
          id: "vercel-main" as SandboxProviderId,
          kind: "vercel",
          label: "Vercel Team",
          secret: "vercel_secret_tok_456",
          teamId: "team_acme",
          projectId: "prj_acme",
        });
        expect(upsertVercel.status).toBe(200);

        const testVercel = yield* req(
          "POST",
          "/v1/client/sandbox-providers/vercel-main/test",
          "clerk-user-1",
        );
        expect(testVercel.status).toBe(200);
        expect(yield* Effect.promise(() => testVercel.json())).toMatchObject({
          ok: true,
          providerKind: "vercel",
          accountLabel: "acme-dev",
        });

        const vercelCreate = yield* req("POST", "/v1/client/sandboxes", "clerk-user-1", {
          providerId: "vercel-main",
          label: "Vercel Box",
        });
        expect(vercelCreate.status).toBe(200);
        const vercelBox = (yield* Effect.promise(() => vercelCreate.json())) as {
          sandbox: ManagedSandbox;
        };
        expect(vercelBox.sandbox.providerKind).toBe("vercel");
        expect(vercelBox.sandbox.endpointUrl).toMatch(/^https:\/\/vsb_.*\.vercel\.run$/);

        const deleteProviderRes = yield* req(
          "DELETE",
          "/v1/client/sandbox-providers/vercel-main",
          "clerk-user-1",
        );
        expect(deleteProviderRes.status).toBe(200);
        expect(yield* Effect.promise(() => deleteProviderRes.json())).toEqual({ ok: true });
      }).pipe(Effect.scoped);
    },
  );

  it.effect("applies the cloud_sandboxes Postgres migration cleanly on PGlite", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const pg = yield* Effect.acquireRelease(
        Effect.promise(() => PGlite.create()),
        (client) => Effect.promise(() => client.close()),
      );
      const migrationsDir = yield* path.fromFileUrl(
        new URL("../../migrations/postgres/", import.meta.url),
      );
      const migrations = (yield* fs.readDirectory(migrationsDir)).toSorted();
      for (const name of migrations) {
        const sqlText = yield* fs.readFileString(`${migrationsDir}${name}/migration.sql`);
        yield* Effect.promise(() => pg.exec(sqlText));
      }
      const tables = yield* Effect.promise(() =>
        pg.query<{ table_name: string }>(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('relay_sandbox_providers', 'relay_managed_sandboxes') ORDER BY table_name",
        ),
      );
      expect(tables.rows.map((r) => r.table_name)).toEqual([
        "relay_managed_sandboxes",
        "relay_sandbox_providers",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
