import { collectAppStorePageReviews } from "./app-store-page";
import { filterReviewsForScope } from "./reviews";

let smokePromise: Promise<void> | null = null;

export function runDeploymentSmokeTest(): Promise<void> {
  if (!smokePromise) {
    smokePromise = (async () => {
      const startedAt = Date.now();
      const collected = await collectAppStorePageReviews(
        "839285684",
        "us",
        "https://apps.apple.com/us/app/workout-for-women-home-gym/id839285684",
      );
      const scoped = filterReviewsForScope(
        collected.reviews,
        "2026-04-21",
        "2026-07-19",
        50,
      );
      console.log("DEPLOYMENT_PAGE_FALLBACK_RESULT", {
        completedPages: collected.completedPages,
        appName: collected.fallbackAppName,
        allReviews: collected.reviews.length,
        scopedReviews: scoped.length,
        reviewIds: scoped.map((review) => review.reviewId),
        dates: scoped.map((review) => review.date),
        durationMs: Date.now() - startedAt,
      });
      if (scoped.length < 3) {
        throw new Error(
          `DEPLOYMENT_PAGE_FALLBACK_FAILED:${scoped.length}`,
        );
      }
    })().catch((error) => {
      console.error(
        "DEPLOYMENT_PAGE_FALLBACK_ERROR",
        error instanceof Error
          ? { message: error.message, stack: error.stack }
          : { message: "Unknown deployment smoke error" },
      );
      throw error;
    });
  }
  return smokePromise;
}
