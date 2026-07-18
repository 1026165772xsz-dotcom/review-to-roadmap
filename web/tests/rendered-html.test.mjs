import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders the evidence workbench", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Review → Roadmap \| Evidence Workbench<\/title>/i);
  assert.match(html, /证据驱动的产品决策中心/);
  assert.match(html, /开始证据分析/);
  assert.match(html, /US STOREFRONT/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape/i);
});

test("removes starter assets and keeps runtime analysis generic", async () => {
  const [page, model, reviews, packageJson] = await Promise.all([
    readFile(new URL("../app/components/workbench.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/model.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/lib/reviews.ts", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  await assert.rejects(access(new URL("../app/_sites-preview/SkeletonPreview.tsx", import.meta.url)));
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);
  assert.match(model, /json_schema/);
  assert.match(model, /chat\/completions/);
  assert.match(model, /AI_BASE_URL/);
  assert.match(model, /AI_API_KEY/);
  assert.match(model, /evidenceReviewIds/);
  assert.match(reviews, /itunes\.apple\.com\/us\/rss\/customerreviews/);
  assert.match(page, /JSON \/ CSV/);
  assert.match(page, /动态主题分类/);
  assert.match(page, /追溯矩阵/);
  assert.match(page, /验证与修订日志/);
  assert.doesNotMatch(model, /subscription|paywall|workout/i);
});

test("ships a labeled, validated offline sample without replacing live analysis", async () => {
  const sample = JSON.parse(
    await readFile(
      new URL("../samples/cached-analysis-workout-women-us.json", import.meta.url),
      "utf8",
    ),
  );

  assert.equal(sample._cache.kind, "sample_cache");
  assert.equal(sample._cache.liveProcessingSupported, true);
  assert.equal(sample.source.storefront, "us");
  assert.equal(sample.model.status, "completed");
  assert.equal(sample.validation.passed, true);
  assert.ok(sample.validation.revisions.length > 0);
  assert.ok(sample.cleanedReviews.length >= 3);
  assert.ok(sample.artifacts.findings.length > 0);
  assert.ok(sample.artifacts.requirements.length > 0);
  assert.ok(sample.artifacts.testCases.length > 0);
});
