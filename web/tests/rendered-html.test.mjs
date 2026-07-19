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

test("server-renders the focused analysis home page", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>Review Intelligence \| App Store 产品分析<\/title>/i);
  assert.match(html, /新建 App Store 评论分析/);
  assert.match(html, /App Store 链接/);
  assert.match(html, /自动识别美国区或中国区/);
  assert.match(html, /目标与限制/);
  assert.match(html, /会作为本次模型分析指令传入/);
  assert.match(html, /评论数量上限/);
  assert.match(html, /减少 50 条/);
  assert.match(html, /增加 50 条/);
  assert.match(html, /评论日期范围/);
  assert.match(html, /已验证样例/);
  assert.match(html, /开始分析/);
  assert.doesNotMatch(html, /API 密钥只从服务端环境读取/);
  assert.doesNotMatch(html, /可复现|可审计|可追溯|黑盒摘要/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape/i);
});

test("keeps runtime analysis generic and requires Chinese structured product output", async () => {
  const [
    page,
    styles,
    model,
    reviews,
    rssTransport,
    route,
    guardConfig,
    guards,
    schema,
    hosting,
    packageJson,
  ] =
    await Promise.all([
      readFile(new URL("../app/components/workbench.tsx", import.meta.url), "utf8"),
      readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
      readFile(new URL("../app/lib/model.ts", import.meta.url), "utf8"),
      readFile(new URL("../app/lib/reviews.ts", import.meta.url), "utf8"),
      readFile(new URL("../app/lib/rss-transport.ts", import.meta.url), "utf8"),
      readFile(new URL("../app/api/analyze/route.ts", import.meta.url), "utf8"),
      readFile(new URL("../app/lib/public-guard-config.ts", import.meta.url), "utf8"),
      readFile(new URL("../app/lib/public-guards.ts", import.meta.url), "utf8"),
      readFile(new URL("../db/schema.ts", import.meta.url), "utf8"),
      readFile(new URL("../.openai/hosting.json", import.meta.url), "utf8"),
      readFile(new URL("../package.json", import.meta.url), "utf8"),
    ]);

  await assert.rejects(
    access(new URL("../app/_sites-preview/SkeletonPreview.tsx", import.meta.url)),
  );
  assert.doesNotMatch(packageJson, /react-loading-skeleton/);
  assert.match(model, /json_schema/);
  assert.match(model, /chat\/completions/);
  assert.match(model, /AI_BASE_URL/);
  assert.match(model, /AI_API_KEY/);
  assert.match(model, /不得使用预设的应用分类法/);
  assert.match(model, /所有面向用户的内容必须使用简体中文/);
  assert.match(model, /userProblem/);
  assert.match(model, /analysis/);
  assert.match(model, /solution/);
  assert.match(model, /inScope/);
  assert.match(model, /outOfScope/);
  assert.match(reviews, /collectStorefrontReviews/);
  assert.match(reviews, /parseAppStoreLink/);
  assert.match(reviews, /searchApps/);
  assert.match(reviews, /inRangeCount >= options\.reviewLimit/);
  assert.match(reviews, /oldestPageTime < fromTime/);
  assert.match(reviews, /filterReviewsForScope/);
  assert.match(
    rssTransport,
    /\?cc=\$\{storefront\}&l=\$\{encodeURIComponent\(language\)\}/,
  );
  assert.match(
    rssTransport,
    /itunes\.apple\.com\/\$\{storefront\}\/rss\/customerreviews/,
  );
  assert.match(rssTransport, /api\.allorigins\.win\/raw\?url=/);
  assert.match(reviews, /relayUsed/);
  assert.match(reviews, /country=\$\{storefront\}/);
  assert.match(route, /reference\.storefront/);
  assert.match(route, /APP_SELECTION_REQUIRED/);
  assert.match(route, /resolvedAppId/);
  assert.match(route, /Apple 中国区 RSS/);
  assert.match(route, /reviewLimit/);
  assert.match(route, /dateFrom/);
  assert.match(route, /dateTo/);
  assert.match(route, /filterReviewsForScope/);
  assert.match(route, /beginAnalysisGuard/);
  assert.match(route, /reserveModelBudget/);
  assert.match(route, /X-Request-Id/);
  assert.match(route, /fallbackRequestId|requestId/);
  assert.match(guards, /status >= 500 \? "error" : "info"/);
  assert.match(guardConfig, /PUBLIC_MAX_REVIEWS/);
  assert.match(guardConfig, /DAILY_MODEL_BUDGET_USD/);
  assert.match(guardConfig, /PUBLIC_INVITE_CODE_SHA256/);
  assert.match(guards, /analysis_rate_limits/);
  assert.match(guards, /analysis_locks/);
  assert.match(guards, /reserved_cost_microusd/);
  assert.match(guards, /outcome === "failed"/);
  assert.doesNotMatch(
    guards,
    /writeErrorEvent\([\s\S]{0,180}"DAILY_MODEL_BUDGET"/,
  );
  assert.match(schema, /dailyUsage/);
  assert.match(hosting, /"d1":\s*"DB"/);
  assert.match(model, /modelMaxRetries/);
  assert.match(model, /modelTimeoutMs/);
  assert.match(model, /event: "model_retry"/);
  assert.match(model, /requestId/);
  assert.match(page, /analysisInFlight/);
  assert.match(page, /X-Invite-Code/);
  assert.match(page, /JSON \/ CSV/);
  assert.match(page, /动态分类/);
  assert.match(page, /关联矩阵/);
  assert.match(page, /用户问题/);
  assert.match(page, /需求分析/);
  assert.match(page, /解决方案/);
  assert.match(page, /最近 7 天/);
  assert.match(page, /开始日期/);
  assert.match(page, /结束日期/);
  assert.match(page, /calendar-modal-layer/);
  assert.match(page, /aria-modal="true"/);
  assert.match(page, /if \(!imported\?\.length\)/);
  assert.match(page, /buildReviewFeedCandidates/);
  assert.match(page, /relayUsed/);
  assert.doesNotMatch(page, /if \(!imported\.length\)/);
  assert.match(styles, /\.calendar-modal-layer\s*\{[\s\S]*position:\s*fixed/);
  assert.doesNotMatch(page, /收集页数/);
  assert.doesNotMatch(page, /API 密钥只从服务端环境读取/);
  assert.doesNotMatch(page, /可复现|可审计|可追溯|黑盒摘要/);
  assert.doesNotMatch(model, /subscription|paywall|workout/i);
});

test("ships two labeled validated samples without replacing live analysis", async () => {
  const [sampleText, narutoText, manifestText] = await Promise.all([
    readFile(
      new URL("../samples/cached-analysis-workout-women-us.json", import.meta.url),
      "utf8",
    ),
    readFile(
      new URL("../samples/cached-analysis-naruto-cn.json", import.meta.url),
      "utf8",
    ),
    readFile(new URL("../public/samples/index.json", import.meta.url), "utf8"),
  ]);
  const sample = JSON.parse(sampleText);
  const naruto = JSON.parse(narutoText);
  const manifest = JSON.parse(manifestText);
  const requirement = sample.artifacts.requirements[0];
  const chinese = /[\u4e00-\u9fff]/;

  assert.equal(sample._cache.kind, "sample_cache");
  assert.equal(sample._cache.liveProcessingSupported, true);
  assert.equal(sample.source.storefront, "us");
  assert.equal(sample.source.appName, "Workout for Women: Fit at Home");
  assert.equal(sample.source.requestedReviewCount, 50);
  assert.equal(sample.scope.reviewLimit, 50);
  assert.deepEqual(sample.scope.dateRange, {
    from: "2026-06-09",
    to: "2026-07-16",
  });
  assert.ok(sample.cleanedReviews.length <= sample.scope.reviewLimit);
  assert.ok(
    sample.cleanedReviews.every((review) => {
      const date = review.date.slice(0, 10);
      return (
        date >= sample.scope.dateRange.from &&
        date <= sample.scope.dateRange.to
      );
    }),
  );
  assert.doesNotMatch(sample.source.appName, /839285684/);
  assert.match(
    sample.scope.warnings[0],
    /先前从 Apple 美国区评论 RSS 收集并缓存的真实评论/,
  );
  assert.equal(sample.model.status, "completed");
  assert.equal(sample.validation.passed, true);
  assert.ok(sample.validation.revisions.length > 0);
  assert.ok(sample.cleanedReviews.length >= 3);
  assert.ok(sample.artifacts.findings.length > 0);
  assert.ok(sample.artifacts.requirements.length > 0);
  assert.ok(sample.artifacts.testCases.length > 0);
  assert.match(sample.artifacts.themes[0].label, chinese);
  assert.match(sample.artifacts.findings[0].title, chinese);
  assert.match(sample.artifacts.prd.title, chinese);
  assert.match(requirement.userProblem, chinese);
  assert.match(requirement.analysis, chinese);
  assert.match(requirement.solution, chinese);
  assert.ok(Array.isArray(requirement.inScope));
  assert.ok(Array.isArray(requirement.outOfScope));
  assert.equal(naruto._cache.kind, "sample_cache");
  assert.equal(naruto.source.storefront, "cn");
  assert.equal(naruto.source.appName, "火影忍者");
  assert.equal(naruto.stats.total, 200);
  assert.equal(naruto.scope.reviewLimit, 200);
  assert.equal(naruto.validation.passed, true);
  assert.deepEqual(manifest.samples, [
    "/samples/naruto-cn.json",
    "/samples/workout-women-us.json",
  ]);
});
