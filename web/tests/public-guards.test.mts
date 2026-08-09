import assert from "node:assert/strict";
import test from "node:test";
import {
  enforceInvite,
  getPublicGuardConfig,
  PublicGuardError,
  publicRuntimeConfig,
  sha256Hex,
} from "../app/lib/public-guard-config.ts";

const managedKeys = [
  "PUBLIC_GUARDS_ENABLED",
  "PUBLIC_MAX_REVIEWS",
  "PUBLIC_IP_REQUESTS_PER_HOUR",
  "PUBLIC_DUPLICATE_LOCK_SECONDS",
  "PUBLIC_MAX_REQUEST_BYTES",
  "AI_TIMEOUT_MS",
  "AI_MAX_RETRIES",
  "DAILY_MODEL_BUDGET_USD",
  "AI_ESTIMATED_COST_PER_RUN_USD",
  "PUBLIC_INVITE_CODE_SHA256",
] as const;

function withCleanEnvironment<T>(run: () => Promise<T> | T): Promise<T> {
  const original = Object.fromEntries(
    managedKeys.map((key) => [key, process.env[key]]),
  );
  for (const key of managedKeys) delete process.env[key];
  return Promise.resolve(run()).finally(() => {
    for (const key of managedKeys) {
      const value = original[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test("uses conservative public-beta defaults and exposes no budget values", async () => {
  await withCleanEnvironment(() => {
    const config = getPublicGuardConfig();
    assert.equal(config.enabled, false);
    assert.equal(config.maxReviews, 1000);
    assert.equal(config.requestsPerIpHour, 3);
    assert.equal(config.modelTimeoutMs, 45_000);
    assert.equal(config.modelMaxRetries, 1);
    assert.equal(config.dailyBudgetMicrousd, 2_000_000);
    assert.equal(config.estimatedRunCostMicrousd, 20_000);
    assert.deepEqual(publicRuntimeConfig(), {
      maxReviews: 1000,
      requestsPerIpHour: 3,
      inviteRequired: false,
    });
  });
});

test("clamps unsafe environment values", async () => {
  await withCleanEnvironment(() => {
    process.env.PUBLIC_MAX_REVIEWS = "5000";
    process.env.PUBLIC_IP_REQUESTS_PER_HOUR = "0";
    process.env.AI_TIMEOUT_MS = "100";
    process.env.AI_MAX_RETRIES = "9";
    const config = getPublicGuardConfig();
    assert.equal(config.maxReviews, 1000);
    assert.equal(config.requestsPerIpHour, 1);
    assert.equal(config.modelTimeoutMs, 5_000);
    assert.equal(config.modelMaxRetries, 2);
  });
});

test("accepts only the configured invitation code without storing plaintext", async () => {
  await withCleanEnvironment(async () => {
    process.env.PUBLIC_INVITE_CODE_SHA256 = await sha256Hex("beta-access");
    await enforceInvite(
      new Request("https://example.test/api/analyze", {
        headers: { "X-Invite-Code": "beta-access" },
      }),
    );
    await assert.rejects(
      enforceInvite(
        new Request("https://example.test/api/analyze", {
          headers: { "X-Invite-Code": "wrong-code" },
        }),
      ),
      (error) =>
        error instanceof PublicGuardError &&
        error.code === "INVITE_REQUIRED" &&
        error.status === 401,
    );
  });
});
