import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, "..");
const request = JSON.parse(
  await readFile(path.join(projectRoot, "web", "tests", "analyze-request.json"), "utf8"),
);
const environment = await readFile(
  path.join(projectRoot, "web", ".env.local"),
  "utf8",
);
const key = environment.match(/^AI_API_KEY=(.+)$/m)?.[1]?.trim();

async function analyze(input) {
  const response = await fetch("http://localhost:3000/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(210_000),
  });
  return { response, text: await response.text() };
}

let usedCachedReviews = false;
let { response, text: responseText } = await analyze(request);
if (response.status === 422) {
  usedCachedReviews = true;
  const previousSample = JSON.parse(
    await readFile(
      path.join(
        projectRoot,
        "web",
        "samples",
        "cached-analysis-workout-women-us.json",
      ),
      "utf8",
    ),
  );
  ({ response, text: responseText } = await analyze({
    ...request,
    importedReviews: previousSample.cleanedReviews,
    datasetName:
      previousSample.source?.appName || "Workout for Women: Fit at Home",
  }));
}
if (!response.ok) {
  throw new Error(
    `Analysis request failed with HTTP ${response.status}: ${responseText.slice(0, 300)}`,
  );
}
if (key && responseText.includes(key)) {
  throw new Error("Refusing to save a response containing the configured secret.");
}

const result = JSON.parse(responseText);
if (result.model?.status !== "completed" || !result.validation?.passed) {
  throw new Error(
    `Analysis did not pass: model=${result.model?.status}, validation=${result.validation?.passed}`,
  );
}

if (usedCachedReviews) {
  result.source.appId =
    String(request.appUrl || "").match(/\/id(\d+)(?:\/|$)/)?.[1] || null;
  result.scope.warnings = [
    "该离线样例基于先前从 Apple 美国区评论 RSS 收集并缓存的真实评论重新分析；生成本报告时未再次请求 App Store。",
  ];
}

result._cache = {
  kind: "sample_cache",
  notice:
    usedCachedReviews
      ? "Cached sample regenerated from previously collected real Apple US reviews. The report generation did not make a new App Store request."
      : "Cached sample from a live Apple US review collection and model run.",
  createdAt: result.source.collectedAt,
  source: "Apple US customer review RSS",
  provider: result.model.provider,
  model: result.model.model,
  liveProcessingSupported: true,
};

const target = path.join(
  projectRoot,
  "web",
  "samples",
  "cached-analysis-workout-women-us.json",
);
const publicTarget = path.join(
  projectRoot,
  "web",
  "public",
  "sample-analysis.json",
);
const serialized = `${JSON.stringify(result, null, 2)}\n`;
await Promise.all([
  writeFile(target, serialized, "utf8"),
  writeFile(publicTarget, serialized, "utf8"),
]);

console.log(
  JSON.stringify({
    runId: result.runId,
    modelStatus: result.model.status,
    model: result.model.model,
    structuredOutput: result.model.structuredOutput,
    rawReviews: result.rawReviews.length,
    cleanedReviews: result.cleanedReviews.length,
    themes: result.artifacts.themes.length,
    findings: result.artifacts.findings.length,
    requirements: result.artifacts.requirements.length,
    testCases: result.artifacts.testCases.length,
    validationPassed: result.validation.passed,
    checks: result.validation.checks.map(({ name, status }) => ({ name, status })),
    target,
    publicTarget,
  }),
);
