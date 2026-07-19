import type { Review, Storefront } from "./pipeline-types";

type AppStorePageReview = {
  id?: unknown;
  title?: unknown;
  date?: unknown;
  contents?: unknown;
  rating?: unknown;
  reviewerName?: unknown;
};

const REVIEW_MARKER = '{"$kind":"Review"';
const MAX_PAGE_BYTES = 2_000_000;
const PAGE_PLATFORMS = ["iphone", "ipad"] as const;

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

export function parseAppNameFromPage(html: string): string | null {
  const match = html.match(
    /<meta\s+property="og:title"\s+content="([^"]+)"[^>]*>/i,
  );
  if (!match) return null;
  const title = decodeHtmlEntities(match[1]).trim();
  const withoutSuffix = title.replace(
    /\s+-\s+Ratings\s+&\s+Reviews\s+-\s+App Store$/i,
    "",
  );
  return withoutSuffix || null;
}

export function parseAppStorePageReviews(
  html: string,
  options: {
    appId: string;
    storefront: Storefront;
    sourceUrl: string;
  },
): Review[] {
  if (html.length > MAX_PAGE_BYTES) {
    throw new Error("Apple 应用页面内容超过 2 MB 安全上限。");
  }

  const reviews: Review[] = [];
  const seenIds = new Set<string>();
  let searchFrom = 0;

  while (searchFrom < html.length) {
    const start = html.indexOf(REVIEW_MARKER, searchFrom);
    if (start < 0) break;
    searchFrom = start + REVIEW_MARKER.length;

    let depth = 0;
    let quoted = false;
    let escaped = false;
    let end = -1;

    for (let index = start; index < html.length; index += 1) {
      const char = html[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quoted = false;
        continue;
      }
      if (char === '"') quoted = true;
      else if (char === "{") depth += 1;
      else if (char === "}") {
        depth -= 1;
        if (depth === 0) {
          end = index + 1;
          break;
        }
      }
    }

    if (end < 0) continue;
    try {
      const item = JSON.parse(
        html.slice(start, end),
      ) as AppStorePageReview;
      const id = String(item.id ?? "").trim();
      const rating = Number(item.rating);
      const date = String(item.date ?? "").trim();
      const title = String(item.title ?? "").trim();
      const body = String(item.contents ?? "").trim();
      if (
        !/^\d+$/.test(id) ||
        seenIds.has(id) ||
        !Number.isInteger(rating) ||
        rating < 1 ||
        rating > 5 ||
        Number.isNaN(Date.parse(date)) ||
        (!title && !body)
      ) {
        continue;
      }

      seenIds.add(id);
      reviews.push({
        reviewId: `appstore-page:${id}`,
        author: String(item.reviewerName ?? "Anonymous").trim() || "Anonymous",
        rating,
        version: "unknown",
        title,
        body,
        date,
        territory: options.storefront.toUpperCase(),
        sourceUrl: options.sourceUrl,
      });
    } catch {
      // Skip malformed embedded objects and keep scanning official page data.
    }
  }

  return reviews;
}

export async function collectAppStorePageReviews(
  appId: string,
  storefront: Storefront,
  appPageUrl?: string,
): Promise<{
  reviews: Review[];
  appName: string | null;
  completedPages: number;
}> {
  if (!/^\d+$/.test(appId)) {
    throw new Error("App ID 必须只包含数字。");
  }

  const reviews = new Map<string, Review>();
  let appName: string | null = null;
  let completedPages = 0;
  let pageBaseUrl = `https://apps.apple.com/${storefront}/app/id${appId}`;

  if (appPageUrl) {
    try {
      const parsed = new URL(appPageUrl);
      const expectedId = parsed.pathname.match(/\/id(\d+)(?:\/|$)/)?.[1];
      const region = parsed.pathname.split("/").filter(Boolean)[0]?.toLowerCase();
      if (
        parsed.protocol === "https:" &&
        parsed.hostname === "apps.apple.com" &&
        expectedId === appId &&
        region === storefront
      ) {
        parsed.search = "";
        parsed.hash = "";
        pageBaseUrl = parsed.toString().replace(/\/$/, "");
      }
    } catch {
      // Keep the validated app-ID-only fallback URL.
    }
  }

  for (const platform of PAGE_PLATFORMS) {
    const sourceUrl =
      `${pageBaseUrl}?see-all=reviews&platform=${platform}`;
    const baseHeaders = {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
        "AppleWebKit/537.36 (KHTML, like Gecko) " +
        "Chrome/138.0.0.0 Safari/537.36",
      "Accept-Language":
        storefront === "us" ? "en-US,en;q=0.9" : "zh-CN,zh;q=0.9",
    };
    const headerCandidates = [
      baseHeaders,
      {
        ...baseHeaders,
        "X-Apple-Store-Front":
          storefront === "us" ? "143441-1,29" : "143465-19,32",
      },
    ];

    for (const headers of headerCandidates) {
      try {
        const response = await fetch(sourceUrl, {
          headers,
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) continue;

        const finalPath = new URL(response.url || sourceUrl).pathname;
        if (!finalPath.includes(`/id${appId}`)) continue;
        const html = await response.text();
        const pageReviews = parseAppStorePageReviews(html, {
          appId,
          storefront,
          sourceUrl,
        });
        if (!pageReviews.length) continue;

        completedPages += 1;
        appName ||= parseAppNameFromPage(html);
        for (const review of pageReviews) {
          reviews.set(review.reviewId, review);
        }
        break;
      } catch {
        // Try the storefront-pinned request, then let the caller surface failure.
      }
    }
  }

  return {
    reviews: [...reviews.values()].sort(
      (left, right) => Date.parse(right.date) - Date.parse(left.date),
    ),
    appName,
    completedPages,
  };
}
