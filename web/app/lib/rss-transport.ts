import type { Storefront } from "./pipeline-types";

export type ReviewFeedTransport = "apple_direct" | "allorigins_relay";

export type ReviewFeedCandidate = {
  url: string;
  transport: ReviewFeedTransport;
  appleUrl: string;
};

export function buildReviewFeedCandidates(
  appId: string,
  storefront: Storefront,
  page: number,
): ReviewFeedCandidate[] {
  if (!/^\d+$/.test(appId)) {
    throw new Error("App ID 必须只包含数字。");
  }

  const safePage = Math.min(Math.max(Math.floor(page), 1), 10);
  const baseUrl =
    `https://itunes.apple.com/${storefront}/rss/customerreviews/page=${safePage}/` +
    `id=${appId}/sortby=mostrecent/json`;
  const language = storefront === "us" ? "en" : "zh_CN";
  const localizedAppleUrl =
    `${baseUrl}?cc=${storefront}&l=${encodeURIComponent(language)}`;

  return [
    {
      url: localizedAppleUrl,
      transport: "apple_direct",
      appleUrl: localizedAppleUrl,
    },
    {
      url:
        "https://api.allorigins.win/raw?url=" +
        encodeURIComponent(localizedAppleUrl),
      transport: "allorigins_relay",
      appleUrl: localizedAppleUrl,
    },
    {
      url: baseUrl,
      transport: "apple_direct",
      appleUrl: baseUrl,
    },
  ];
}

export function parseReviewFeedPayload(
  text: string,
): Array<Record<string, unknown>> {
  if (text.length > 2_000_000) {
    throw new Error("Apple RSS 返回内容超过 2 MB 安全上限。");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("Apple RSS 返回了无效 JSON。");
  }

  const feed =
    payload && typeof payload === "object"
      ? (payload as { feed?: unknown }).feed
      : null;
  const entry =
    feed && typeof feed === "object"
      ? (feed as { entry?: unknown }).entry
      : null;

  return Array.isArray(entry)
    ? entry.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === "object",
      )
    : [];
}
