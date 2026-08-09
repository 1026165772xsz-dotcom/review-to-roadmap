import assert from "node:assert/strict";
import test from "node:test";
import {
  appNameFromAppStoreUrl,
  applyRelevanceScreening,
  collectStorefrontReviews,
} from "../app/lib/reviews.ts";
import type {
  Review,
  ReviewRelevanceDecision,
} from "../app/lib/pipeline-types.ts";

test("derives a readable app name from a valid detail URL when lookup fails", () => {
  assert.equal(
    appNameFromAppStoreUrl(
      "https://apps.apple.com/us/app/workout-for-women-home-gym/id839285684",
    ),
    "Workout For Women Home Gym",
  );
  assert.equal(
    appNameFromAppStoreUrl(
      "https://apps.apple.com/cn/app/%E7%81%AB%E5%BD%B1%E5%BF%8D%E8%80%85/id955396648",
    ),
    "火影忍者",
  );
});

const fixtureFeed = {
  feed: {
    entry: [
      {
        id: { label: "fixture-review-1" },
        title: { label: "Fixture title" },
        content: { label: "Synthetic fixture content for transport testing." },
        "im:rating": { label: "2" },
        "im:version": { label: "1.2.3" },
        author: { name: { label: "Fixture author" } },
        updated: { label: "2026-07-18T10:00:00Z" },
      },
      {
        id: { label: "fixture-review-2" },
        title: { label: "Second fixture" },
        content: { label: "Another synthetic review used only by this test." },
        "im:rating": { label: "4" },
        "im:version": { label: "1.2.3" },
        author: { name: { label: "Fixture author 2" } },
        updated: { label: "2026-07-17T10:00:00Z" },
      },
      {
        id: { label: "fixture-review-3" },
        title: { label: "Third fixture" },
        content: { label: "A third synthetic review used only by this test." },
        "im:rating": { label: "5" },
        "im:version": { label: "1.2.3" },
        author: { name: { label: "Fixture author 3" } },
        updated: { label: "2026-07-16T10:00:00Z" },
      },
    ],
  },
};

test("falls back from Apple 403 to a validated Apple RSS relay response", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];

  globalThis.fetch = async (input) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.startsWith("https://itunes.apple.com/")) {
      return new Response("Forbidden", { status: 403 });
    }
    if (url.startsWith("https://api.allorigins.win/raw?url=")) {
      return Response.json(fixtureFeed);
    }
    return new Response("Unexpected URL", { status: 500 });
  };

  try {
    const result = await collectStorefrontReviews("839285684", "us", {
      reviewLimit: 3,
      dateFrom: "2026-07-01",
      dateTo: "2026-07-19",
      maxPages: 1,
    });

    assert.equal(result.relayUsed, true);
    assert.equal(result.completedPages, 1);
    assert.equal(result.reviews.length, 3);
    assert.match(requestedUrls[1], /^https:\/\/api\.allorigins\.win\/raw\?url=/);
    const relayedAppleUrl = decodeURIComponent(requestedUrls[1].split("url=")[1]);
    assert.match(
      relayedAppleUrl,
      /^https:\/\/itunes\.apple\.com\/us\/rss\/customerreviews\//,
    );
    assert.equal(result.reviews[0].sourceUrl.includes("itunes.apple.com"), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects non-numeric app IDs before constructing a relay target", async () => {
  await assert.rejects(
    collectStorefrontReviews("839285684/../../example.com", "us", {
      reviewLimit: 3,
      dateFrom: "2026-07-01",
      dateTo: "2026-07-19",
      maxPages: 1,
    }),
    /App ID 必须只包含数字/,
  );
});

test("falls back to structured reviews on official App Store pages", async () => {
  const originalFetch = globalThis.fetch;
  const fixtureReviews = [
    {
      $kind: "Review",
      id: "101",
      title: "Recent review one",
      contents: "Synthetic official-page parser fixture one.",
      rating: 1,
      reviewerName: "Page author 1",
      date: "2026-07-18T10:00:00.000Z",
    },
    {
      $kind: "Review",
      id: "102",
      title: "Recent review two",
      contents: "Synthetic official-page parser fixture two.",
      rating: 3,
      reviewerName: "Page author 2",
      date: "2026-07-17T10:00:00.000Z",
    },
    {
      $kind: "Review",
      id: "103",
      title: "Recent review three",
      contents: "Synthetic official-page parser fixture three.",
      rating: 5,
      reviewerName: "Page author 3",
      date: "2026-07-16T10:00:00.000Z",
    },
  ];
  const pageHtml =
    '<meta property="og:title" content="Fixture App &amp; Tools - Ratings &amp; Reviews - App Store">' +
    fixtureReviews.map((review) => JSON.stringify(review)).join("");

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("https://apps.apple.com/")) {
      return new Response(pageHtml, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return new Response("Forbidden", { status: 403 });
  };

  try {
    const result = await collectStorefrontReviews("839285684", "us", {
      reviewLimit: 3,
      dateFrom: "2026-07-01",
      dateTo: "2026-07-19",
      maxPages: 1,
    });

    assert.equal(result.pageFallbackUsed, true);
    assert.equal(result.partial, true);
    assert.equal(result.completedPages, 2);
    assert.equal(result.fallbackAppName, "Fixture App & Tools");
    assert.equal(result.reviews.length, 3);
    assert.deepEqual(
      result.reviews.map((review) => review.reviewId),
      [
        "appstore-page:101",
        "appstore-page:102",
        "appstore-page:103",
      ],
    );
    assert.equal(result.reviews[0].version, "unknown");
    assert.match(result.reviews[0].sourceUrl, /^https:\/\/apps\.apple\.com\/us\//);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("only excludes high-confidence irrelevant or spam reviews", () => {
  const base = {
    author: "Fixture",
    rating: 3,
    version: "1.0",
    date: "2026-07-19T00:00:00.000Z",
    territory: "US",
    sourceUrl: "test-fixture",
  };
  const reviews: Review[] = [
    {
      ...base,
      reviewId: "relevant",
      title: "App feedback",
      body: "The subscription page is unclear.",
    },
    {
      ...base,
      reviewId: "spam-high",
      title: "Promotion",
      body: "A transport-only spam fixture.",
    },
    {
      ...base,
      reviewId: "irrelevant-low",
      title: "Unclear",
      body: "A low-confidence irrelevant fixture.",
    },
    {
      ...base,
      reviewId: "uncertain",
      title: "Short",
      body: "Good",
    },
  ];
  const decisions: ReviewRelevanceDecision[] = [
    {
      reviewId: "relevant",
      status: "relevant",
      reason: "Contains app feedback.",
      confidence: 0.99,
      method: "model",
    },
    {
      reviewId: "spam-high",
      status: "spam",
      reason: "Promotional fixture.",
      confidence: 0.98,
      method: "model",
    },
    {
      reviewId: "irrelevant-low",
      status: "irrelevant",
      reason: "Not sufficiently certain.",
      confidence: 0.7,
      method: "model",
    },
    {
      reviewId: "uncertain",
      status: "uncertain",
      reason: "Too little context.",
      confidence: 0.4,
      method: "model",
    },
  ];

  const result = applyRelevanceScreening(reviews, decisions, 0.85);
  assert.deepEqual(
    result.keptReviews.map((review) => review.reviewId),
    ["relevant", "irrelevant-low", "uncertain"],
  );
  assert.deepEqual(
    result.excludedReviews.map((review) => review.reviewId),
    ["spam-high"],
  );
  assert.equal(result.uncertainCount, 2);
  assert.equal(result.relevantCount, 1);
});
