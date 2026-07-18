import type { Review } from "./pipeline-types";

type LabelValue = { label?: unknown } | string | number | null | undefined;

function label(value: LabelValue): string {
  if (value && typeof value === "object" && "label" in value) {
    return String(value.label ?? "").trim();
  }
  return String(value ?? "").trim();
}

export function extractAppId(appUrl: string): {
  appId: string;
  warning: string | null;
} {
  let parsed: URL;
  try {
    parsed = new URL(appUrl);
  } catch {
    throw new Error("请输入完整的 App Store 链接。");
  }

  if (parsed.hostname !== "apps.apple.com") {
    throw new Error("仅支持 apps.apple.com 链接。");
  }

  const match = parsed.pathname.match(/\/id(\d+)(?:\/|$)/);
  if (!match) {
    throw new Error("链接中没有找到数字 App ID。");
  }

  const storefront = parsed.pathname.split("/").filter(Boolean)[0]?.toLowerCase();
  return {
    appId: match[1],
    warning:
      storefront === "us"
        ? null
        : `输入链接的商店区域是 ${storefront || "未知"}；评论仍强制从美国区获取。`,
  };
}

function normalizeRssEntry(entry: Record<string, any>, appId: string): Review | null {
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
    territory: "US",
    sourceUrl: `https://itunes.apple.com/us/review?id=${appId}&type=Purple%20Software`,
  };
}

export async function collectUsReviews(
  appId: string,
  maxPages: number,
): Promise<{ reviews: Review[]; completedPages: number; partial: boolean }> {
  const reviews: Review[] = [];
  const seenPageSignatures = new Set<string>();
  let completedPages = 0;
  let partial = false;

  for (let page = 1; page <= maxPages; page += 1) {
    const url =
      `https://itunes.apple.com/us/rss/customerreviews/page=${page}/` +
      `id=${appId}/sortby=mostrecent/json`;

    let response: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        response = await fetch(url, {
          headers: { "User-Agent": "Review-to-PRD-Workbench/0.1" },
          signal: AbortSignal.timeout(20_000),
        });
        if (response.ok) break;
        if (response.status < 500 && response.status !== 429) break;
      } catch {
        response = null;
      }
      await new Promise((resolve) => setTimeout(resolve, 350 * 2 ** attempt));
    }

    if (!response?.ok) {
      partial = reviews.length > 0;
      if (reviews.length === 0) {
        throw new Error(`美国区评论收集失败（第 ${page} 页）。`);
      }
      break;
    }

    const payload = (await response.json()) as { feed?: { entry?: unknown } };
    const entries = Array.isArray(payload.feed?.entry)
      ? (payload.feed?.entry as Array<Record<string, any>>)
      : [];
    const pageReviews = entries
      .map((entry) => normalizeRssEntry(entry, appId))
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

    if (page < maxPages) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  return { reviews, completedPages, partial };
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
      territory: "US",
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

export function normalizeImportedReviews(input: unknown[]): Review[] {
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
      territory: "US",
      sourceUrl: String(item.source_url ?? item.sourceUrl ?? "imported-file"),
    };
  });
}

