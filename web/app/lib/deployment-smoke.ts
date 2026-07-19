import {
  cleanReviews,
  collectStorefrontReviews,
  filterReviewsForScope,
} from "./reviews";
import {
  generateArtifacts,
  validateAndRepairArtifacts,
} from "./model";
import {
  buildReviewFeedCandidates,
  parseReviewFeedPayload,
} from "./rss-transport";

let smokePromise: Promise<void> | null = null;

export function runDeploymentSmokeTest(): Promise<void> {
  if (!smokePromise) {
    smokePromise = (async () => {
      const startedAt = Date.now();
      console.log("DEPLOYMENT_SMOKE_STARTED", {
        target: "apple-us-rss-and-model",
      });
      for (const candidate of buildReviewFeedCandidates(
        "839285684",
        "us",
        1,
      )) {
        const candidateStartedAt = Date.now();
        try {
          const response = await fetch(candidate.url, {
            headers: {
              "User-Agent": "Review-Intelligence-Workbench/0.2",
              "Accept-Language": "en-US,en;q=0.9",
            },
            signal: AbortSignal.timeout(10_000),
          });
          const body = await response.text();
          let parsedEntries = -1;
          try {
            parsedEntries = parseReviewFeedPayload(body).length;
          } catch {
            // The diagnostic count stays -1 for a non-feed response.
          }
          console.log("DEPLOYMENT_SMOKE_TRANSPORT", {
            transport: candidate.transport,
            host: new URL(candidate.url).hostname,
            status: response.status,
            bodyLength: body.length,
            parsedEntries,
            durationMs: Date.now() - candidateStartedAt,
          });
        } catch (error) {
          console.error("DEPLOYMENT_SMOKE_TRANSPORT_FAILED", {
            transport: candidate.transport,
            host: new URL(candidate.url).hostname,
            message: error instanceof Error ? error.message : "Unknown error",
            durationMs: Date.now() - candidateStartedAt,
          });
        }
      }

      const collected = await collectStorefrontReviews("839285684", "us", {
        reviewLimit: 6,
        dateFrom: "2026-01-01",
        dateTo: "2026-12-31",
        maxPages: 1,
      });
      const cleaned = cleanReviews(collected.reviews);
      const scoped = filterReviewsForScope(
        cleaned.cleanedReviews,
        "2026-01-01",
        "2026-12-31",
        6,
      );
      if (scoped.length < 3) {
        throw new Error(
          `DEPLOYMENT_SMOKE_INSUFFICIENT_REVIEWS:${scoped.length}`,
        );
      }
      console.log("DEPLOYMENT_SMOKE_COLLECTION_SUCCEEDED", {
        rawCount: collected.reviews.length,
        analyzedCount: scoped.length,
        completedPages: collected.completedPages,
        relayUsed: collected.relayUsed,
        firstReviewId: scoped[0]?.reviewId,
        firstReviewTerritory: scoped[0]?.territory,
      });

      const generated = await generateArtifacts(
        "验证线上环境能否根据真实评论动态发现问题，生成中文需求和可追溯测试用例。",
        scoped.slice(0, 3),
      );
      const validated = validateAndRepairArtifacts(
        generated.artifacts,
        scoped.slice(0, 3),
      );
      const failedChecks = validated.checks.filter(
        (check) => check.status === "failed",
      );
      if (
        failedChecks.length ||
        !validated.artifacts.findings.length ||
        !validated.artifacts.requirements.length ||
        !validated.artifacts.testCases.length
      ) {
        throw new Error(
          `DEPLOYMENT_SMOKE_VALIDATION_FAILED:${failedChecks
            .map((check) => check.name)
            .join(",")}`,
        );
      }

      console.log("DEPLOYMENT_SMOKE_SUCCEEDED", {
        rawCount: collected.reviews.length,
        analyzedCount: scoped.length,
        completedPages: collected.completedPages,
        relayUsed: collected.relayUsed,
        model: generated.model,
        themes: validated.artifacts.themes.length,
        findings: validated.artifacts.findings.length,
        requirements: validated.artifacts.requirements.length,
        testCases: validated.artifacts.testCases.length,
        failedChecks: failedChecks.length,
        durationMs: Date.now() - startedAt,
      });
    })().catch((error) => {
      console.error(
        "DEPLOYMENT_SMOKE_FAILED",
        error instanceof Error
          ? { message: error.message, stack: error.stack }
          : { message: "Unknown smoke-test error" },
      );
      throw error;
    });
  }

  return smokePromise;
}
