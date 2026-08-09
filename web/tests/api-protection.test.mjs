import assert from "node:assert/strict";
import test from "node:test";

import worker from "../dist/server/index.js";

const context = {
  waitUntil() {},
  passThroughOnException() {},
};

function importedPayload(overrides = {}) {
  return {
    appUrl:
      "https://apps.apple.com/us/app/workout-for-women-home-gym/id839285684",
    datasetName: "Protection test dataset",
    goal: "验证公开测试保护机制",
    reviewLimit: 500,
    dateFrom: "2026-07-01",
    dateTo: "2026-07-19",
    importedReviews: [
      {
        review_id: "guard-1",
        rating: 1,
        title: "Billing issue",
        body: "The subscription price was not clear before purchase.",
        date: "2026-07-18",
        territory: "US",
      },
      {
        review_id: "guard-2",
        rating: 2,
        title: "Workout issue",
        body: "The workout timer stopped halfway through the session.",
        date: "2026-07-17",
        territory: "US",
      },
      {
        review_id: "guard-3",
        rating: 4,
        title: "Useful",
        body: "The workouts are useful, but restore purchase is hard to find.",
        date: "2026-07-16",
        territory: "US",
      },
    ],
    ...overrides,
  };
}

test("enforces the server-side review cap and returns a request id", async () => {
  const response = await worker.fetch(
    new Request("http://local.test/api/analyze", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(importedPayload()),
    }),
    {},
    context,
  );

  assert.equal(response.status, 200);
  assert.match(response.headers.get("x-request-id") || "", /^[0-9a-f-]{36}$/i);

  const result = await response.json();
  assert.equal(result.scope.reviewLimit, 500);
  assert.equal(result.source.kind, "import");
  assert.equal(result.model.status, "unavailable");
});

test("rejects an oversized request before parsing JSON", async () => {
  const response = await worker.fetch(
    new Request("http://local.test/api/analyze", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": "6000000",
      },
      body: "{}",
    }),
    {},
    context,
  );

  assert.equal(response.status, 413);
  const result = await response.json();
  assert.equal(result.code, "REQUEST_TOO_LARGE");
  assert.match(result.requestId, /^[0-9a-f-]{36}$/i);
});

test("exposes only safe public guard settings", async () => {
  const response = await worker.fetch(
    new Request("http://local.test/api/public-config"),
    {},
    context,
  );

  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result, {
    maxReviews: 1000,
    requestsPerIpHour: 3,
    inviteRequired: false,
  });
  assert.equal("dailyBudgetUsd" in result, false);
  assert.equal("hashSalt" in result, false);
});
