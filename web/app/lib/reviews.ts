import type {
  AppSearchCandidate,
  ExcludedReview,
  Review,
  ReviewRelevanceDecision,
  Storefront,
} from "./pipeline-types";
import {
  buildReviewFeedCandidates,
  parseReviewFeedPayload,
} from "./rss-transport";
import { collectAppStorePageReviews } from "./app-store-page";

type LabelValue = { label?: unknown } | string | number | null | undefined;

type RssEntry = {
  id?: LabelValue;
  content?: LabelValue;
  title?: LabelValue;
  "im:rating"?: LabelValue;
  author?: { name?: LabelValue };
  "im:version"?: LabelValue;
  updated?: LabelValue;
};

function label(value: LabelValue): string {
  if (value && typeof value === "object" && "label" in value) {
    return String(value.label ?? "").trim();
  }
  return String(value ?? "").trim();
}

export type AppStoreLinkReference =
  | { kind: "detail"; appId: string; storefront: Storefront }
  | { kind: "search"; searchTerm: string; storefront: Storefront };

export function parseAppStoreLink(appUrl: string): AppStoreLinkReference {
  let parsed: URL;
  try {
    parsed = new URL(appUrl);
  } catch {
    throw new Error("请输入完整的 App Store 链接。");
  }

  if (parsed.hostname !== "apps.apple.com") {
    throw new Error("仅支持 apps.apple.com 链接。");
  }

  const region = parsed.pathname.split("/").filter(Boolean)[0]?.toLowerCase();
  const storefront = region === "us" || region === "cn" ? region : null;
  if (!storefront) {
    throw new Error(
      `链接中的商店区域 ${region || "未知"} 暂不支持，目前可识别美国区 /us/ 和中国区 /cn/。`,
    );
  }

  const match = parsed.pathname.match(/\/id(\d+)(?:\/|$)/);
  if (match) {
    return { kind: "detail", appId: match[1], storefront };
  }

  const searchTerm = parsed.searchParams.get("term")?.trim();
  if (parsed.pathname.includes("/search") && searchTerm) {
    return { kind: "search", searchTerm, storefront };
  }

  throw new Error(
    "该链接既不是应用详情页，也不是带搜索词的 App Store 搜索页。请复制包含 /id数字 的详情链接，或完整的搜索结果链接。",
  );
}

export function extractAppId(appUrl: string): {
  appId: string;
  storefront: Storefront;
} {
  const reference = parseAppStoreLink(appUrl);
  if (reference.kind !== "detail") {
    throw new Error("该链接是搜索结果页，需要先选择具体应用。");
  }
  return { appId: reference.appId, storefront: reference.storefront };
}

export async function searchApps(
  searchTerm: string,
  storefront: Storefront,
): Promise<AppSearchCandidate[]> {
  const response = await fetch(
    `https://itunes.apple.com/search?term=${encodeURIComponent(searchTerm)}` +
      `&country=${storefront}&entity=software&limit=8`,
    { signal: AbortSignal.timeout(20_000) },
  );
  if (!response.ok) {
    throw new Error(
      `${storefront === "us" ? "美国区" : "中国区"}应用搜索失败（${response.status}）。`,
    );
  }
  const payload = (await response.json()) as {
    results?: Array<Record<string, unknown>>;
  };
  return (payload.results ?? [])
    .map((item) => ({
      appId: String(item.trackId ?? ""),
      appName: String(item.trackName ?? "").trim(),
      appUrl: String(item.trackViewUrl ?? ""),
      sellerName: String(item.sellerName ?? "").trim(),
      bundleId: String(item.bundleId ?? "").trim(),
      primaryGenreName: String(item.primaryGenreName ?? "").trim(),
    }))
    .filter((item) => item.appId && item.appName);
}

export async function lookupAppName(
  appId: string,
  storefront: Storefront,
): Promise<string | null> {
  return (await lookupAppMetadata(appId, storefront)).appName;
}

export type AppMetadata = {
  appName: string | null;
  currentVersion: string | null;
  currentVersionReleaseDate: string | null;
  releaseNotes: string | null;
};

export function appNameFromAppStoreUrl(appUrl: string): string | null {
  try {
    const parsed = new URL(appUrl);
    if (parsed.hostname !== "apps.apple.com") return null;
    const segments = parsed.pathname.split("/").filter(Boolean);
    const idIndex = segments.findIndex((segment) => /^id\d+$/.test(segment));
    if (idIndex < 1) return null;
    const slug = decodeURIComponent(segments[idIndex - 1] || "").trim();
    if (!slug || slug.toLowerCase() === "app") return null;
    return slug
      .replace(/[-_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  } catch {
    return null;
  }
}

export async function lookupAppMetadata(
  appId: string,
  storefront: Storefront,
): Promise<AppMetadata> {
  try {
    const response = await fetch(
      `https://itunes.apple.com/lookup?id=${encodeURIComponent(appId)}&country=${storefront}`,
      {
        headers: { "User-Agent": "Review-Intelligence-Workbench/0.2" },
        signal: AbortSignal.timeout(12_000),
      },
    );
    if (!response.ok) {
      return {
        appName: null,
        currentVersion: null,
        currentVersionReleaseDate: null,
        releaseNotes: null,
      };
    }
    const payload = (await response.json()) as {
      results?: Array<{
        trackName?: unknown;
        version?: unknown;
        currentVersionReleaseDate?: unknown;
        releaseNotes?: unknown;
      }>;
    };
    const item = payload.results?.[0];
    const text = (value: unknown) => String(value ?? "").trim() || null;
    return {
      appName: text(item?.trackName),
      currentVersion: text(item?.version),
      currentVersionReleaseDate: text(item?.currentVersionReleaseDate),
      releaseNotes: text(item?.releaseNotes),
    };
  } catch {
    return {
      appName: null,
      currentVersion: null,
      currentVersionReleaseDate: null,
      releaseNotes: null,
    };
  }
}

function normalizeRssEntry(
  entry: RssEntry,
  appId: string,
  storefront: Storefront,
): Review | null {
  const reviewId = label(entry.id);
  const body = label(entry.content);
  const title = label(entry.title);
  const rating = Number(label(entry["im:rating"]));
  if (!reviewId || !Number.isInteger(rating) || rating < 1 || rating > 5) {
    return null;
  }

  return {
    reviewId: `appstore:${reviewId}`,
    author: label(entry.author?.name) || "Anonymous",
    rating,
    version: label(entry["im:version"]) || "unknown",
    title,
    body,
    date: label(entry.updated),
    territory: storefront.toUpperCase(),
    sourceUrl: `https://itunes.apple.com/${storefront}/review?id=${appId}&type=Purple%20Software`,
  };
}

export async function collectStorefrontReviews(
  appId: string,
  storefront: Storefront,
  options: {
    reviewLimit: number;
    dateFrom: string;
    dateTo: string;
    maxPages?: number;
    appPageUrl?: string;
  },
): Promise<{
  reviews: Review[];
  completedPages: number;
  partial: boolean;
  relayUsed: boolean;
  pageFallbackUsed: boolean;
  fallbackAppName: string | null;
}> {
  const reviews: Review[] = [];
  const seenPageSignatures = new Set<string>();
  let completedPages = 0;
  let partial = false;
  let relayUsed = false;
  let pageFallbackUsed = false;
  let fallbackAppName: string | null = null;
  const maxPages = Math.min(Math.max(options.maxPages ?? 20, 1), 20);
  const fromTime = Date.parse(`${options.dateFrom}T00:00:00.000Z`);
  const toTime = Date.parse(`${options.dateTo}T23:59:59.999Z`);

  for (let page = 1; page <= maxPages; page += 1) {
    const feedCandidates = buildReviewFeedCandidates(
      appId,
      storefront,
      page,
    );

    let entries: RssEntry[] = [];
    let receivedSuccessfulResponse = false;
    let lastStatus: number | null = null;
    let lastFailure = "";

    for (const candidate of feedCandidates) {
      let response: Response | null = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          response = await fetch(candidate.url, {
            headers: {
              "User-Agent": "Review-Intelligence-Workbench/0.2",
              "Accept-Language":
                storefront === "us" ? "en-US,en;q=0.9" : "zh-CN,zh;q=0.9",
            },
            signal: AbortSignal.timeout(20_000),
          });
          lastStatus = response.status;
          if (response.ok) break;
          lastFailure = `HTTP ${response.status}`;
          if (response.status < 500 && response.status !== 429) break;
        } catch (cause) {
          response = null;
          lastFailure =
            cause instanceof Error ? cause.message : "网络请求失败";
        }
        await new Promise((resolve) => setTimeout(resolve, 350 * 2 ** attempt));
      }

      if (!response?.ok) continue;
      try {
        entries = parseReviewFeedPayload(await response.text()) as RssEntry[];
        receivedSuccessfulResponse = true;
        if (entries.length > 0) {
          relayUsed ||= candidate.transport === "allorigins_relay";
          break;
        }
      } catch (cause) {
        lastFailure =
          cause instanceof Error ? cause.message : "RSS 结构校验失败";
      }
    }

    if (!receivedSuccessfulResponse) {
      partial = reviews.length > 0;
      if (reviews.length === 0) {
        const fallback = await collectAppStorePageReviews(
          appId,
          storefront,
          options.appPageUrl,
        );
        if (fallback.reviews.length > 0) {
          reviews.push(...fallback.reviews);
          completedPages = fallback.completedPages;
          partial = true;
          pageFallbackUsed = true;
          fallbackAppName = fallback.appName;
          break;
        }
        throw new Error(
          `${storefront === "us" ? "美国区" : "中国区"}评论收集失败（第 ${page} 页${lastStatus ? `，HTTP ${lastStatus}` : ""}${lastFailure ? `，${lastFailure}` : ""}）；Apple 官方应用页面备用采集也未返回可用评论。`,
        );
      }
      break;
    }

    const pageReviews = entries
      .map((entry) => normalizeRssEntry(entry, appId, storefront))
      .filter((review): review is Review => Boolean(review));

    if (pageReviews.length === 0) break;
    const signature = pageReviews.map((review) => review.reviewId).join("|");
    if (seenPageSignatures.has(signature)) {
      partial = true;
      break;
    }
    seenPageSignatures.add(signature);
    reviews.push(...pageReviews);
    completedPages = page;

    const inRangeCount = reviews.filter((review) => {
      const time = Date.parse(review.date);
      return time >= fromTime && time <= toTime;
    }).length;
    const pageDates = pageReviews
      .map((review) => Date.parse(review.date))
      .filter((time) => !Number.isNaN(time));
    const oldestPageTime = pageDates.length ? Math.min(...pageDates) : null;

    if (inRangeCount >= options.reviewLimit) break;
    if (oldestPageTime !== null && oldestPageTime < fromTime) break;

    if (page < maxPages) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  return {
    reviews,
    completedPages,
    partial,
    relayUsed,
    pageFallbackUsed,
    fallbackAppName,
  };
}

function textFingerprint(review: Review): string {
  return `${review.rating}|${review.title}|${review.body}`
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[^\p{L}\p{N}\s|]/gu, "")
    .trim();
}

export function cleanReviews(rawReviews: Review[]): {
  cleanedReviews: Review[];
  duplicateReviewIds: string[];
} {
  const seenIds = new Set<string>();
  const seenText = new Set<string>();
  const cleanedReviews: Review[] = [];
  const duplicateReviewIds: string[] = [];

  for (const source of rawReviews) {
    const review: Review = {
      ...source,
      reviewId: String(source.reviewId).trim(),
      author: String(source.author || "Anonymous").trim(),
      title: String(source.title || "").normalize("NFKC").trim(),
      body: String(source.body || "").normalize("NFKC").trim(),
      version: String(source.version || "unknown").trim(),
      territory: String(source.territory || "US").toUpperCase(),
      rating: Number(source.rating),
      date: new Date(source.date).toISOString(),
    };

    const fingerprint = textFingerprint(review);
    if (
      !review.reviewId ||
      seenIds.has(review.reviewId) ||
      (fingerprint.length > 12 && seenText.has(fingerprint))
    ) {
      duplicateReviewIds.push(review.reviewId || "missing-id");
      continue;
    }

    seenIds.add(review.reviewId);
    if (fingerprint.length > 12) seenText.add(fingerprint);
    cleanedReviews.push(review);
  }

  return { cleanedReviews, duplicateReviewIds };
}

export function filterReviewsForScope(
  reviews: Review[],
  dateFrom: string,
  dateTo: string,
  reviewLimit: number,
): Review[] {
  const fromTime = Date.parse(`${dateFrom}T00:00:00.000Z`);
  const toTime = Date.parse(`${dateTo}T23:59:59.999Z`);
  return reviews
    .filter((review) => {
      const time = Date.parse(review.date);
      return time >= fromTime && time <= toTime;
    })
    .sort((left, right) => Date.parse(right.date) - Date.parse(left.date))
    .slice(0, reviewLimit);
}

export function applyRelevanceScreening(
  reviews: Review[],
  decisions: ReviewRelevanceDecision[],
  threshold = 0.85,
): {
  keptReviews: Review[];
  excludedReviews: ExcludedReview[];
  uncertainCount: number;
  relevantCount: number;
} {
  if (decisions.length === 0) {
    return {
      keptReviews: reviews,
      excludedReviews: [],
      uncertainCount: 0,
      relevantCount: 0,
    };
  }
  const boundedThreshold = Math.min(Math.max(threshold, 0.5), 1);
  const decisionById = new Map(
    decisions.map((decision) => [decision.reviewId, decision]),
  );
  const excludedReviews: ExcludedReview[] = [];
  let uncertainCount = 0;
  let relevantCount = 0;

  const keptReviews = reviews.filter((review) => {
    const decision = decisionById.get(review.reviewId);
    if (!decision) {
      uncertainCount += 1;
      return true;
    }
    if (decision.status === "relevant") {
      relevantCount += 1;
      return true;
    }
    if (decision.status === "uncertain") {
      uncertainCount += 1;
      return true;
    }
    if (decision.confidence < boundedThreshold) {
      uncertainCount += 1;
      return true;
    }
    excludedReviews.push({
      reviewId: review.reviewId,
      category: decision.status,
      reason: decision.reason,
      confidence: decision.confidence,
      method: decision.method,
    });
    return false;
  });

  return {
    keptReviews,
    excludedReviews,
    uncertainCount,
    relevantCount,
  };
}

export function describeReviews(reviews: Review[]) {
  const ratingDistribution: Record<string, number> = {
    "1": 0,
    "2": 0,
    "3": 0,
    "4": 0,
    "5": 0,
  };
  const versionCounts = new Map<string, number>();
  const dates: string[] = [];
  let ratingTotal = 0;

  for (const review of reviews) {
    ratingDistribution[String(review.rating)] =
      (ratingDistribution[String(review.rating)] ?? 0) + 1;
    ratingTotal += review.rating;
    versionCounts.set(review.version, (versionCounts.get(review.version) ?? 0) + 1);
    if (!Number.isNaN(Date.parse(review.date))) dates.push(review.date);
  }

  dates.sort();
  return {
    total: reviews.length,
    averageRating:
      reviews.length === 0 ? 0 : Number((ratingTotal / reviews.length).toFixed(2)),
    ratingDistribution,
    versions: [...versionCounts.entries()]
      .map(([version, count]) => ({ version, count }))
      .sort((a, b) => b.count - a.count || b.version.localeCompare(a.version))
      .slice(0, 12),
    dateRange: {
      from: dates[0] ?? null,
      to: dates[dates.length - 1] ?? null,
    },
  };
}

export function normalizeImportedReviews(
  input: unknown[],
  storefront: Storefront,
): Review[] {
  return input.map((row, index) => {
    const item = row as Record<string, unknown>;
    const reviewId = String(item.review_id ?? item.reviewId ?? `import:${index + 1}`);
    const rating = Number(item.rating);
    const body = String(item.body ?? item.content ?? "");
    const title = String(item.title ?? "");
    const date = String(item.date ?? item.updated ?? "");

    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      throw new Error(`导入第 ${index + 1} 行的 rating 必须是 1–5 的整数。`);
    }
    if (!body.trim() && !title.trim()) {
      throw new Error(`导入第 ${index + 1} 行缺少 title/body。`);
    }
    if (Number.isNaN(Date.parse(date))) {
      throw new Error(`导入第 ${index + 1} 行的 date 无效。`);
    }

    return {
      reviewId: reviewId.startsWith("import:") ? reviewId : `import:${reviewId}`,
      author: String(item.author ?? "Anonymous"),
      rating,
      version: String(item.version ?? "unknown"),
      title,
      body,
      date,
      territory: storefront.toUpperCase(),
      sourceUrl: String(item.source_url ?? item.sourceUrl ?? "imported-file"),
    };
  });
}
