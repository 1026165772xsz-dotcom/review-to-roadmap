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

const response = await fetch("http://localhost:3000/api/analyze", {
  method: "POST",
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify(request),
  signal: AbortSignal.timeout(210_000),
});
const responseText = await response.text();
if (!response.ok) {
  throw new Error(`Analysis request failed with HTTP ${response.status}.`);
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

result._cache = {
  kind: "sample_cache",
  notice:
    "Cached sample from a real run. It is for offline review only and does not replace live processing of unseen inputs.",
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
