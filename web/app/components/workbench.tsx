"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AppSearchCandidate,
  Finding,
  Requirement,
  Review,
  RunResult,
  Storefront,
  TestCase,
} from "../lib/pipeline-types";
import {
  buildReviewFeedCandidates,
  parseReviewFeedPayload,
} from "../lib/rss-transport";

const EXAMPLE_URL =
  "https://apps.apple.com/us/app/workout-for-women-home-gym/id839285684";
const EXAMPLE_GOAL =
  "重点分析低评分评论中的订阅转化、付费透明度和锻炼可用性；关注最近版本，并明确矛盾证据与数据限制。";
const HISTORY_KEY = "review-intelligence:validated-runs:v1";
const DEFAULT_PUBLIC_CONFIG = {
  maxReviews: 1000,
  requestsPerIpHour: 3,
  inviteRequired: false,
};

type Screen = "home" | "history" | "report";
type ArtifactTab =
  | "overview"
  | "raw"
  | "cleaned"
  | "screening"
  | "themes"
  | "findings"
  | "roadmap"
  | "versions"
  | "prd"
  | "tests"
  | "trace"
  | "audit"
  | "review";

type EvidenceSelection = {
  title: string;
  subtitle: string;
  reviewIds: string[];
  tone: "support" | "conflict" | "neutral";
};

type ArtifactFeedbackRecord = {
  id: string;
  runId: string;
  artifactType: "finding" | "requirement" | "test";
  artifactId: string;
  decision: "accepted" | "rejected" | "edited";
  reasonCode: string;
  note: string;
  updatedAt: number;
};

type FollowUpPlan = {
  id: string;
  runId: string;
  requirementId: string;
  issueLabel: string;
  releaseLabel: string;
  baselineFrom: string;
  baselineTo: string;
  followupFrom: string;
  followupTo: string;
  baselineMentions: number;
  baselineTotal: number;
  followupMentions: number;
  followupTotal: number;
  status: "planned" | "collecting" | "completed";
  notes: string;
  updatedAt: number;
};

const artifactGroups: Array<{
  label: string;
  items: Array<{ id: ArtifactTab; label: string; icon: string }>;
}> = [
  {
    label: "数据",
    items: [
      { id: "overview", label: "分析概览", icon: "◫" },
      { id: "raw", label: "原始评论", icon: "≡" },
      { id: "cleaned", label: "清洗数据", icon: "✓" },
      { id: "screening", label: "清洗审计", icon: "⌁" },
    ],
  },
  {
    label: "分析",
    items: [
      { id: "themes", label: "动态分类", icon: "◆" },
      { id: "findings", label: "问题发现", icon: "●" },
    ],
  },
  {
    label: "产品交付",
    items: [
      { id: "roadmap", label: "版本规划", icon: "→" },
      { id: "versions", label: "版本更新复盘", icon: "↻" },
      { id: "prd", label: "PRD", icon: "▣" },
      { id: "tests", label: "测试用例", icon: "◇" },
    ],
  },
  {
    label: "质量",
    items: [
      { id: "trace", label: "关联矩阵", icon: "◎" },
      { id: "audit", label: "验证记录", icon: "⚙" },
      { id: "review", label: "人工审核", icon: "◉" },
    ],
  },
];

const waitingStages = [
  ["确定范围", "解析目标与限制"],
  ["收集评论", "读取链接对应商店数据"],
  ["清洗筛选", "去重并识别无关与刷屏评论"],
  ["动态分类", "模型发现主题与问题"],
  ["产品规划", "生成 PRD 与测试"],
  ["关联校验", "复核评论到测试链路"],
];

function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"' && quoted && text[index + 1] === '"') {
      field += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(field);
      field = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  row.push(field);
  if (row.some((value) => value.trim())) rows.push(row);
  const headers = rows.shift()?.map((value) => value.trim()) ?? [];
  return rows.map((values) =>
    Object.fromEntries(
      headers.map((header, index) => [header, values[index] ?? ""]),
    ),
  );
}

type AppleLabel =
  | { label?: unknown }
  | string
  | number
  | null
  | undefined;

function appleLabel(value: AppleLabel): string {
  if (value && typeof value === "object" && "label" in value) {
    return String(value.label ?? "").trim();
  }
  return String(value ?? "").trim();
}

async function collectReviewsInBrowser(
  appUrl: string,
  resolvedAppId: string | undefined,
  reviewLimit: number,
  dateFrom: string,
  dateTo: string,
): Promise<{
  reviews: Review[];
  pages: number;
  partial: boolean;
  appName: string;
  relayUsed: boolean;
}> {
  const parsed = new URL(appUrl);
  const storefront = parsed.pathname.split("/").filter(Boolean)[0]?.toLowerCase();
  if (storefront !== "us" && storefront !== "cn") {
    throw new Error("链接中的 App Store 区域无法识别。");
  }
  const appId =
    resolvedAppId || parsed.pathname.match(/\/id(\d+)(?:\/|$)/)?.[1];
  if (!appId) {
    throw new Error("搜索链接需要先选择具体应用。");
  }

  const reviews: Review[] = [];
  const fromTime = Date.parse(`${dateFrom}T00:00:00.000Z`);
  const toTime = Date.parse(`${dateTo}T23:59:59.999Z`);
  let pages = 0;
  let partial = false;
  let relayUsed = false;

  for (let page = 1; page <= 20; page += 1) {
    const feedCandidates = buildReviewFeedCandidates(
      appId,
      storefront,
      page,
    );
    let entries: Array<Record<string, unknown>> = [];
    let receivedSuccessfulResponse = false;
    let lastStatus: number | null = null;

    for (const candidate of feedCandidates) {
      let response: Response;
      try {
        response = await fetch(candidate.url, {
          headers: {
            "Accept-Language":
              storefront === "us" ? "en-US,en;q=0.9" : "zh-CN,zh;q=0.9",
          },
          signal: AbortSignal.timeout(20_000),
        });
      } catch {
        continue;
      }
      lastStatus = response.status;
      if (!response.ok) continue;
      try {
        entries = parseReviewFeedPayload(await response.text());
        receivedSuccessfulResponse = true;
        if (entries.length > 0) {
          relayUsed ||= candidate.transport === "allorigins_relay";
          break;
        }
      } catch {
        // Try the next deterministic transport candidate.
      }
    }

    if (!receivedSuccessfulResponse) {
      if (!reviews.length) {
        throw new Error(
          `Apple RSS 请求失败${lastStatus ? `（HTTP ${lastStatus}）` : ""}。`,
        );
      }
      partial = true;
      break;
    }

    const pageReviews = entries
      .map((entry): Review | null => {
        const reviewId = appleLabel(entry.id as AppleLabel);
        const rating = Number(appleLabel(entry["im:rating"] as AppleLabel));
        if (
          !reviewId ||
          !Number.isInteger(rating) ||
          rating < 1 ||
          rating > 5
        ) {
          return null;
        }
        const author = entry.author as { name?: AppleLabel } | undefined;
        return {
          reviewId: `appstore:${reviewId}`,
          author: appleLabel(author?.name) || "Anonymous",
          rating,
          version:
            appleLabel(entry["im:version"] as AppleLabel) || "unknown",
          title: appleLabel(entry.title as AppleLabel),
          body: appleLabel(entry.content as AppleLabel),
          date: appleLabel(entry.updated as AppleLabel),
          territory: storefront.toUpperCase(),
          sourceUrl:
            `https://itunes.apple.com/${storefront}/review?id=${appId}` +
            "&type=Purple%20Software",
        };
      })
      .filter((review): review is Review => Boolean(review));

    if (!pageReviews.length) break;
    reviews.push(...pageReviews);
    pages = page;

    const inRangeCount = reviews.filter((review) => {
      const time = Date.parse(review.date);
      return time >= fromTime && time <= toTime;
    }).length;
    const pageTimes = pageReviews
      .map((review) => Date.parse(review.date))
      .filter((time) => !Number.isNaN(time));
    const oldestPageTime = pageTimes.length ? Math.min(...pageTimes) : null;
    if (inRangeCount >= reviewLimit) break;
    if (oldestPageTime !== null && oldestPageTime < fromTime) break;
  }

  let appName = "";
  try {
    const lookup = await fetch(
      `https://itunes.apple.com/lookup?id=${appId}&country=${storefront}`,
      { signal: AbortSignal.timeout(12_000) },
    );
    if (lookup.ok) {
      const payload = (await lookup.json()) as {
        results?: Array<{ trackName?: unknown }>;
      };
      appName = String(payload.results?.[0]?.trackName ?? "").trim();
    }
  } catch {
    // The report can retain the App ID if optional name lookup fails.
  }

  return { reviews, pages, partial, appName, relayUsed };
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function appNameOf(result: RunResult) {
  const name = String(result.source.appName || "").trim();
  if (name && name !== "应用名称未获取" && !/^App \d+$/.test(name)) return name;
  return "App Store 应用";
}

function storefrontLabel(storefront: Storefront) {
  return storefront === "us" ? "美国区" : "中国区";
}

function inferLinkContext(value: string): {
  storefront: Storefront | null;
  kind: "detail" | "search" | "unknown";
} {
  try {
    const parsed = new URL(value);
    const region = parsed.pathname.split("/").filter(Boolean)[0];
    const storefront = region === "us" || region === "cn" ? region : null;
    const kind = /\/id\d+(?:\/|$)/.test(parsed.pathname)
      ? "detail"
      : parsed.pathname.includes("/search") && parsed.searchParams.get("term")
        ? "search"
        : "unknown";
    return { storefront, kind };
  } catch {
    return { storefront: null, kind: "unknown" };
  }
}

function localDateString(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateOffset(days: number) {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return localDateString(date);
}

function dateFromString(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

function DateRangePicker({
  from,
  to,
  limit,
  maxLimit,
  disabled,
  onChange,
  onLimitChange,
}: {
  from: string;
  to: string;
  limit: number;
  maxLimit: number;
  disabled: boolean;
  onChange: (from: string, to: string) => void;
  onLimitChange: (limit: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [selectingEnd, setSelectingEnd] = useState(false);
  const [month, setMonth] = useState(() => {
    const source = dateFromString(from);
    return new Date(source.getFullYear(), source.getMonth(), 1);
  });

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  const monthLabel = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
  }).format(month);
  const gridStart = new Date(month.getFullYear(), month.getMonth(), 1);
  gridStart.setDate(gridStart.getDate() - gridStart.getDay());
  const calendarDays = Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart);
    date.setDate(gridStart.getDate() + index);
    return date;
  });

  function applyPreset(days: number) {
    onChange(dateOffset(-(days - 1)), dateOffset(0));
    setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
    setSelectingEnd(false);
  }

  function selectDay(day: Date) {
    const value = localDateString(day);
    if (!selectingEnd) {
      onChange(value, value);
      setSelectingEnd(true);
      return;
    }
    if (value < from) {
      onChange(value, value);
      return;
    }
    onChange(from, value);
    setSelectingEnd(false);
  }

  return (
    <div className="date-picker">
      <button
        type="button"
        className="date-picker-trigger"
        onClick={() => {
          setOpen((value) => !value);
          setSelectingEnd(false);
        }}
        disabled={disabled}
        aria-expanded={open}
      >
        <span className="calendar-icon">□</span>
        <span><small>时间范围与采集数量</small><b>{from}　→　{to} · 最多 {limit} 条</b></span>
        <i>{open ? "⌃" : "⌄"}</i>
      </button>

      {open && (
        <div
          className="calendar-modal-layer"
          onMouseDown={(event) => {
            if (event.currentTarget === event.target) setOpen(false);
          }}
        >
          <section
            className="calendar-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="calendar-dialog-title"
          >
            <header className="calendar-modal-header">
              <div>
                <small>评论筛选</small>
                <h2 id="calendar-dialog-title">设置评论采集范围</h2>
                <p>选择时间区间，并设置在该区间内最多拉取多少条评论。</p>
              </div>
              <button type="button" aria-label="关闭日期选择" onClick={() => setOpen(false)}>×</button>
            </header>
            <div className="calendar-presets">
              <button type="button" onClick={() => applyPreset(7)}>最近 7 天</button>
              <button type="button" onClick={() => applyPreset(30)}>最近 30 天</button>
              <button type="button" onClick={() => applyPreset(90)}>最近 90 天</button>
            </div>
            <div className="calendar-manual">
              <label><span>开始日期</span><input type="date" value={from} onChange={(event) => onChange(event.target.value, event.target.value > to ? event.target.value : to)} /></label>
              <i>→</i>
              <label><span>结束日期</span><input type="date" value={to} onChange={(event) => onChange(event.target.value < from ? event.target.value : from, event.target.value)} /></label>
            </div>
            <div className="calendar-limit-control">
              <div>
                <span>该时间段最多拉取</span>
                <small>按实际可用数据返回，上限为 {maxLimit} 条，不足时不会补造评论。</small>
              </div>
              <div className="number-stepper">
                <button
                  type="button"
                  aria-label="减少 50 条"
                  onClick={() => onLimitChange(Math.max(1, limit - 50))}
                  disabled={limit <= 1}
                >
                  −
                </button>
                <label>
                  <input
                    type="number"
                    min="1"
                    max={maxLimit}
                    value={limit}
                    onChange={(event) =>
                      onLimitChange(
                        Math.min(
                          maxLimit,
                          Math.max(1, Math.floor(Number(event.target.value) || 1)),
                        ),
                      )
                    }
                    aria-label="该时间段评论采集上限"
                  />
                  <span>条</span>
                </label>
                <button
                  type="button"
                  aria-label="增加 50 条"
                  onClick={() => onLimitChange(Math.min(maxLimit, limit + 50))}
                  disabled={limit >= maxLimit}
                >
                  ＋
                </button>
              </div>
            </div>
            <div className="calendar-header">
              <button
                type="button"
                aria-label="上一个月"
                onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
              >
                ←
              </button>
              <b>{monthLabel}</b>
              <button
                type="button"
                aria-label="下一个月"
                onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
              >
                →
              </button>
            </div>
            <div className="calendar-weekdays">
              {["日", "一", "二", "三", "四", "五", "六"].map((day) => <span key={day}>{day}</span>)}
            </div>
            <div className="calendar-grid">
              {calendarDays.map((day) => {
                const value = localDateString(day);
                const outside = day.getMonth() !== month.getMonth();
                const selected = value === from || value === to;
                const inRange = value > from && value < to;
                return (
                  <button
                    type="button"
                    key={value}
                    className={`${outside ? "outside" : ""} ${selected ? "selected" : ""} ${inRange ? "in-range" : ""}`}
                    onClick={() => selectDay(day)}
                    aria-label={value}
                  >
                    {day.getDate()}
                  </button>
                );
              })}
            </div>
            <footer>
              <span>{selectingEnd ? "请选择结束日期" : "选择开始日期后，再选择结束日期"}</span>
              <button type="button" onClick={() => setOpen(false)}>完成</button>
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}

function requirementField(
  requirement: Requirement,
  field: "userProblem" | "analysis" | "solution",
) {
  return requirement[field] || requirement.description;
}

function listField(value: string[] | undefined) {
  return Array.isArray(value) ? value : [];
}

function normalizeResult(result: RunResult): RunResult {
  const fallbackTo = result.stats?.dateRange?.to?.slice(0, 10) || dateOffset(0);
  const fallbackFrom =
    result.stats?.dateRange?.from?.slice(0, 10) || dateOffset(-6);
  return {
    ...result,
    excludedReviews: Array.isArray(result.excludedReviews)
      ? result.excludedReviews
      : (result.duplicateReviewIds ?? []).map((reviewId) => ({
          reviewId,
          category: "duplicate" as const,
          reason: "历史报告仅记录了重复评论编号。",
          confidence: 1,
          method: "deterministic" as const,
        })),
    relevanceScreening: result.relevanceScreening ?? {
      status: "unavailable",
      threshold: 0.85,
      reviewedCount: 0,
      relevantCount: 0,
      uncertainCount: 0,
      excludedCount: 0,
      decisions: [],
      message: "该历史报告生成时尚未启用评论相关性筛选。",
    },
    versionHistory: result.versionHistory ?? {
      observedVersionCount: (result.stats?.versions ?? []).filter(
        (item) => item.version && item.version !== "unknown",
      ).length,
      observedVersions: (result.stats?.versions ?? [])
        .filter((item) => item.version && item.version !== "unknown")
        .map((item) => ({
          version: item.version,
          reviewCount: item.count,
          firstReviewDate: "",
          lastReviewDate: "",
        })),
      latestRelease: null,
      limitations: [
        "该历史样例生成时尚未采集官方版本说明；版本信息来自评论携带的版本号。",
      ],
    },
    source: {
      ...result.source,
      appName: appNameOf(result),
      requestedReviewCount:
        result.source.requestedReviewCount || result.stats?.total || 50,
    },
    scope: {
      ...result.scope,
      reviewLimit: result.scope.reviewLimit || result.stats?.total || 50,
      dateRange: result.scope.dateRange || {
        from: fallbackFrom,
        to: fallbackTo,
      },
    },
    artifacts: result.artifacts
      ? {
          ...result.artifacts,
          versionInsights: Array.isArray(result.artifacts.versionInsights)
            ? result.artifacts.versionInsights
            : [],
          requirements: result.artifacts.requirements.map((requirement) => ({
            ...requirement,
            userProblem: requirement.userProblem || requirement.description,
            analysis: requirement.analysis || requirement.description,
            solution: requirement.solution || requirement.description,
            inScope: listField(requirement.inScope),
            outOfScope: listField(requirement.outOfScope),
          })),
        }
      : null,
  };
}

function Dot({ status }: { status: string }) {
  return <i className={`status-dot status-${status}`} aria-hidden="true" />;
}

function StatusBadge({
  status,
  children,
}: {
  status: string;
  children: React.ReactNode;
}) {
  return <span className={`status-badge status-badge-${status}`}>{children}</span>;
}

function Empty({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="empty-state">
      <span className="empty-icon">○</span>
      <h3>{title}</h3>
      <p>{detail || "该内容尚未生成。系统不会使用占位结论替代真实分析结果。"}</p>
    </div>
  );
}

function PanelHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <header className="panel-header">
      <div>
        <span className="overline">{eyebrow}</span>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      {action}
    </header>
  );
}

function ReviewExplorer({
  reviews,
  title,
  description,
}: {
  reviews: Review[];
  title: string;
  description: string;
}) {
  const [query, setQuery] = useState("");
  const [rating, setRating] = useState("all");
  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return reviews.filter((review) => {
      const ratingMatches = rating === "all" || String(review.rating) === rating;
      const queryMatches =
        !normalized ||
        [review.reviewId, review.author, review.title, review.body, review.version].some(
          (value) => value.toLowerCase().includes(normalized),
        );
      return ratingMatches && queryMatches;
    });
  }, [query, rating, reviews]);

  return (
    <section>
      <PanelHeader
        eyebrow="REVIEW DATASET"
        title={title}
        description={description}
        action={<span className="count-chip">{filtered.length} / {reviews.length}</span>}
      />
      <div className="table-toolbar">
        <label className="search-field">
          <span>⌕</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索评论、版本或作者"
            aria-label="搜索评论"
          />
        </label>
        <label className="select-field">
          <span>评分</span>
          <select
            value={rating}
            onChange={(event) => setRating(event.target.value)}
            aria-label="按评分筛选"
          >
            <option value="all">全部</option>
            {[1, 2, 3, 4, 5].map((value) => (
              <option key={value} value={value}>{value} 星</option>
            ))}
          </select>
        </label>
      </div>
      <div className="data-table-wrap">
        <table className="data-table review-table">
          <thead>
            <tr>
              <th>评论 ID</th>
              <th>评分</th>
              <th>版本</th>
              <th>日期</th>
              <th>用户原文</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((review) => (
              <tr key={review.reviewId}>
                <td><code>{review.reviewId.replace(/^\w+:/, "")}</code></td>
                <td><span className={`rating rating-${review.rating}`}>{review.rating}.0</span></td>
                <td><code>{review.version || "—"}</code></td>
                <td>{review.date.slice(0, 10)}</td>
                <td className="review-copy">
                  <strong>{review.title || "（无标题）"}</strong>
                  <p>{review.body}</p>
                  <small>{review.author || "匿名用户"} · {review.territory}</small>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function EvidenceDrawer({
  selection,
  reviews,
  onClose,
}: {
  selection: EvidenceSelection;
  reviews: Review[];
  onClose: () => void;
}) {
  const evidence = selection.reviewIds
    .map((id) => reviews.find((review) => review.reviewId === id))
    .filter((review): review is Review => Boolean(review));

  return (
    <div className="drawer-layer" role="presentation" onMouseDown={onClose}>
      <aside
        className="evidence-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="来源评论"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <span className={`evidence-kind evidence-${selection.tone}`}>
              {selection.tone === "conflict" ? "矛盾评论" : "关联评论"}
            </span>
            <h2>{selection.title}</h2>
            <p>{selection.subtitle}</p>
          </div>
          <button onClick={onClose} aria-label="关闭">×</button>
        </header>
        <div className="drawer-summary">
          <span><b>{selection.reviewIds.length}</b> 个引用</span>
          <span><b>{evidence.length}</b> 个有效匹配</span>
        </div>
        <div className="evidence-list">
          {evidence.map((review) => (
            <article key={review.reviewId}>
              <header>
                <code>{review.reviewId}</code>
                <span className={`rating rating-${review.rating}`}>{review.rating}.0</span>
              </header>
              <h3>{review.title || "（无标题）"}</h3>
              <blockquote>{review.body}</blockquote>
              <footer>
                <span>{review.author || "匿名用户"}</span>
                <span>v{review.version || "未知"} · {review.date.slice(0, 10)}</span>
              </footer>
            </article>
          ))}
          {!evidence.length && <Empty title="没有匹配到有效评论" detail="这些引用不会继续支持下游结论。" />}
        </div>
      </aside>
    </div>
  );
}

function artifactCount(result: RunResult, tab: ArtifactTab): number | null {
  if (tab === "raw") return result.rawReviews.length;
  if (tab === "cleaned") return result.cleanedReviews.length;
  if (tab === "screening") return result.excludedReviews.length;
  if (tab === "themes") return result.artifacts?.themes.length ?? 0;
  if (tab === "findings") return result.artifacts?.findings.length ?? 0;
  if (tab === "roadmap" || tab === "prd") return result.artifacts?.requirements.length ?? 0;
  if (tab === "versions") return result.versionHistory.observedVersionCount;
  if (tab === "tests") return result.artifacts?.testCases.length ?? 0;
  if (tab === "trace") return result.artifacts?.requirements.length ?? 0;
  if (tab === "audit") return result.validation.checks.length;
  if (tab === "review") {
    return (
      (result.artifacts?.findings.length ?? 0) +
      (result.artifacts?.requirements.length ?? 0) +
      (result.artifacts?.testCases.length ?? 0)
    );
  }
  return null;
}

function percent(valid: number, total: number) {
  return total > 0 ? Math.round((valid / total) * 100) : 0;
}

function runMetrics(result: RunResult) {
  const findings = result.artifacts?.findings ?? [];
  const requirements = result.artifacts?.requirements ?? [];
  const tests = result.artifacts?.testCases ?? [];
  const groundedFindings = findings.filter(
    (finding) =>
      finding.evidenceReviewIds.length > 0 &&
      finding.supportCount === finding.evidenceReviewIds.length,
  ).length;
  const tracedRequirements = requirements.filter(
    (requirement) =>
      requirement.findingIds.length > 0 && requirement.reviewIds.length > 0,
  ).length;
  const coveredRequirements = requirements.filter((requirement) =>
    tests.some((test) => test.requirementIds.includes(requirement.id)),
  ).length;
  const durationDetail =
    result.stages.find((stage) => stage.id === "duration")?.detail ?? "0";
  return {
    evidenceGroundingRate: percent(groundedFindings, findings.length),
    requirementTraceRate: percent(tracedRequirements, requirements.length),
    testCoverageRate: percent(coveredRequirements, requirements.length),
    duplicateRate: percent(
      result.duplicateReviewIds.length,
      result.rawReviews.length,
    ),
    irrelevantRate: percent(
      result.relevanceScreening.excludedCount,
      result.rawReviews.length,
    ),
    uncertainRate: percent(
      result.relevanceScreening.uncertainCount,
      result.relevanceScreening.reviewedCount,
    ),
    durationMs: Number(String(durationDetail).match(/\d+/)?.[0] ?? 0),
  };
}

function followUpRate(mentions: number, total: number) {
  return total > 0 ? (mentions / total) * 100 : null;
}

function confidenceLabel(confidence: Finding["confidence"]) {
  return confidence === "high" ? "高置信" : confidence === "medium" ? "中置信" : "低置信";
}

function requirementTests(result: RunResult, requirement: Requirement) {
  return (
    result.artifacts?.testCases.filter((test) =>
      test.requirementIds.includes(requirement.id),
    ) ?? []
  );
}

function testTypeLabel(type: TestCase["type"]) {
  const labels: Record<TestCase["type"], string> = {
    positive: "正向",
    negative: "反向",
    boundary: "边界",
    failure: "失败恢复",
    accessibility: "无障碍",
    analytics: "数据埋点",
  };
  return labels[type];
}

export function Workbench() {
  const [screen, setScreen] = useState<Screen>("home");
  const [appUrl, setAppUrl] = useState(EXAMPLE_URL);
  const [goal, setGoal] = useState(EXAMPLE_GOAL);
  const [reviewLimit, setReviewLimit] = useState(1000);
  const [dateFrom, setDateFrom] = useState(() => dateOffset(-6));
  const [dateTo, setDateTo] = useState(() => dateOffset(0));
  const [imported, setImported] = useState<unknown[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<RunResult | null>(null);
  const [history, setHistory] = useState<RunResult[]>([]);
  const [expandedHistoryGroup, setExpandedHistoryGroup] = useState("");
  const [active, setActive] = useState<ArtifactTab>("overview");
  const [running, setRunning] = useState(false);
  const [progressIndex, setProgressIndex] = useState(0);
  const [error, setError] = useState("");
  const [evidence, setEvidence] = useState<EvidenceSelection | null>(null);
  const [appCandidates, setAppCandidates] = useState<AppSearchCandidate[]>([]);
  const [publicConfig, setPublicConfig] = useState(DEFAULT_PUBLIC_CONFIG);
  const [inviteCode, setInviteCode] = useState("");
  const [feedbackByKey, setFeedbackByKey] = useState<
    Record<string, ArtifactFeedbackRecord>
  >({});
  const [feedbackReasons, setFeedbackReasons] = useState<Record<string, string>>(
    {},
  );
  const [feedbackNotes, setFeedbackNotes] = useState<Record<string, string>>({});
  const [feedbackBusy, setFeedbackBusy] = useState("");
  const [evaluationError, setEvaluationError] = useState("");
  const [comparisonRunId, setComparisonRunId] = useState("");
  const [followUps, setFollowUps] = useState<FollowUpPlan[]>([]);
  const [followUpDraft, setFollowUpDraft] = useState({
    requirementId: "",
    issueLabel: "",
    releaseLabel: "",
    baselineFrom: dateOffset(-30),
    baselineTo: dateOffset(-1),
    followupFrom: dateOffset(1),
    followupTo: dateOffset(30),
    baselineMentions: 0,
    baselineTotal: 0,
    followupMentions: 0,
    followupTotal: 0,
    status: "planned" as FollowUpPlan["status"],
    notes: "",
  });
  const analysisInFlight = useRef(false);
  const linkContext = useMemo(() => inferLinkContext(appUrl), [appUrl]);
  const historyGroups = useMemo(() => {
    const groups = new Map<string, { key: string; name: string; runs: RunResult[] }>();
    for (const item of history) {
      const key = item.source.appId
        ? `${item.source.storefront}:${item.source.appId}`
        : `${item.source.storefront}:${appNameOf(item).toLowerCase()}`;
      const current = groups.get(key) ?? {
        key,
        name: appNameOf(item),
        runs: [],
      };
      current.runs.push(item);
      current.runs.sort(
        (left, right) =>
          Date.parse(right.source.collectedAt) -
          Date.parse(left.source.collectedAt),
      );
      groups.set(key, current);
    }
    return [...groups.values()].sort(
      (left, right) =>
        Date.parse(right.runs[0]?.source.collectedAt || "1970-01-01") -
        Date.parse(left.runs[0]?.source.collectedAt || "1970-01-01"),
    );
  }, [history]);

  useEffect(() => {
    let stored: RunResult[] = [];
    try {
      stored = JSON.parse(window.localStorage.getItem(HISTORY_KEY) || "[]");
    } catch {
      stored = [];
    }
    const normalizedStored = Array.isArray(stored) ? stored.map(normalizeResult) : [];

    fetch("/samples/index.json")
      .then((response) => (response.ok ? response.json() : { samples: [] }))
      .then((manifest: { samples?: string[] }) =>
        Promise.all(
          (manifest.samples ?? []).map((path) =>
            fetch(path).then((response) => (response.ok ? response.json() : null)),
          ),
        ),
      )
      .then((samples: Array<RunResult | null>) => {
        const normalizedSamples = samples
          .filter((sample): sample is RunResult => Boolean(sample?.validation?.passed))
          .map(normalizeResult);
        setHistory(() => {
          const migrated = normalizedStored.filter(
            (item) =>
              !normalizedSamples.some(
                (sample) =>
                  sample.source.appId &&
                  item.source.appId === sample.source.appId &&
                  appNameOf(item) === `App ${sample.source.appId}`,
              ),
          );
          const seen = new Set<string>();
          const next = [...normalizedSamples, ...migrated].filter((item) => {
            if (seen.has(item.runId)) return false;
            seen.add(item.runId);
            return true;
          });
          try {
            window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
          } catch {
            // Keep the records in this session if browser storage is unavailable.
          }
          return next;
        });
      })
      .catch(() => setHistory(normalizedStored));
  }, []);

  useEffect(() => {
    fetch("/api/public-config")
      .then((response) =>
        response.ok
          ? response.json()
          : Promise.reject(new Error("公开测试配置不可用")),
      )
      .then(
        (config: {
          maxReviews?: number;
          requestsPerIpHour?: number;
          inviteRequired?: boolean;
        }) => {
          const maxReviews = Math.min(
            Math.max(Math.floor(Number(config.maxReviews) || 1000), 3),
            1000,
          );
          setPublicConfig({
            maxReviews,
            requestsPerIpHour: Math.max(
              Math.floor(Number(config.requestsPerIpHour) || 3),
              1,
            ),
            inviteRequired: Boolean(config.inviteRequired),
          });
          setReviewLimit((value) => Math.min(value, maxReviews));
        },
      )
      .catch(() => {
        // Keep conservative client defaults; the server remains authoritative.
      });
  }, []);

  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(
      () => setProgressIndex((value) => Math.min(value + 1, waitingStages.length - 1)),
      1700,
    );
    return () => window.clearInterval(interval);
  }, [running]);

  const lowShare = useMemo(() => {
    if (!result?.stats.total) return 0;
    const low =
      (result.stats.ratingDistribution["1"] ?? 0) +
      (result.stats.ratingDistribution["2"] ?? 0);
    return Math.round((low / result.stats.total) * 100);
  }, [result]);

  const contradictionCount =
    result?.artifacts?.findings.reduce(
      (sum, finding) => sum + finding.contradictoryReviewIds.length,
      0,
    ) ?? 0;

  const currentMetrics = result ? runMetrics(result) : null;
  const comparisonResult =
    history.find((item) => item.runId === comparisonRunId) ?? null;
  const comparisonMetrics = comparisonResult
    ? runMetrics(comparisonResult)
    : null;
  const totalArtifacts = result?.artifacts
    ? result.artifacts.findings.length +
      result.artifacts.requirements.length +
      result.artifacts.testCases.length
    : 0;
  const reviewedArtifacts = Object.values(feedbackByKey).filter(
    (item) => item.runId === result?.runId,
  );
  const acceptedArtifacts = reviewedArtifacts.filter(
    (item) => item.decision === "accepted",
  ).length;
  const editedArtifacts = reviewedArtifacts.filter(
    (item) => item.decision === "edited",
  ).length;
  const rejectedArtifacts = reviewedArtifacts.filter(
    (item) => item.decision === "rejected",
  ).length;
  const humanReviewRate = percent(reviewedArtifacts.length, totalArtifacts);
  const decisionReady =
    Boolean(result?.validation.passed) &&
    currentMetrics?.evidenceGroundingRate === 100 &&
    currentMetrics?.requirementTraceRate === 100 &&
    currentMetrics?.testCoverageRate === 100 &&
    totalArtifacts > 0 &&
    humanReviewRate === 100 &&
    rejectedArtifacts === 0;
  const humanReviewItems = result?.artifacts
    ? [
        ...result.artifacts.findings.map((item) => ({
          artifactType: "finding" as const,
          artifactId: item.id,
          title: item.title,
          summary: item.statement,
        })),
        ...result.artifacts.requirements.map((item) => ({
          artifactType: "requirement" as const,
          artifactId: item.id,
          title: item.title,
          summary: item.solution || item.description,
        })),
        ...result.artifacts.testCases.map((item) => ({
          artifactType: "test" as const,
          artifactId: item.id,
          title: item.title,
          summary: item.expectedResult,
        })),
      ]
    : [];
  const retainedAuditItems = result
    ? result.relevanceScreening.decisions
        .filter(
          (item) =>
            item.status === "uncertain" ||
            ((item.status === "irrelevant" || item.status === "spam") &&
              item.confidence < result.relevanceScreening.threshold),
        )
        .map((item) => ({
          reviewId: item.reviewId,
          reason:
            item.status === "uncertain"
              ? item.reason
              : `${item.reason}（置信度未达到自动删除阈值）`,
        }))
    : [];
  const unclassifiedRetained =
    result && result.relevanceScreening.status !== "completed"
      ? result.cleanedReviews.map((review) => ({
          reviewId: review.reviewId,
          reason: "本次相关性模型未完成，因此按保守策略保留，尚待人工判断。",
        }))
      : [];
  const retainedForAudit = retainedAuditItems.length
    ? retainedAuditItems
    : unclassifiedRetained;

  async function loadEvaluationRecords(runId: string) {
    setEvaluationError("");
    try {
      const [feedbackResponse, followUpResponse] = await Promise.all([
        fetch(`/api/evaluation?kind=feedback&runId=${encodeURIComponent(runId)}`),
        fetch(`/api/evaluation?kind=followups&runId=${encodeURIComponent(runId)}`),
      ]);
      if (!feedbackResponse.ok || !followUpResponse.ok) {
        throw new Error("本地评估记录暂时无法读取。");
      }
      const feedbackPayload = (await feedbackResponse.json()) as {
        items?: ArtifactFeedbackRecord[];
      };
      const followUpPayload = (await followUpResponse.json()) as {
        items?: FollowUpPlan[];
      };
      const nextFeedback: Record<string, ArtifactFeedbackRecord> = {};
      for (const item of feedbackPayload.items ?? []) {
        nextFeedback[`${item.artifactType}:${item.artifactId}`] = item;
      }
      setFeedbackByKey(nextFeedback);
      setFollowUps(followUpPayload.items ?? []);
    } catch (cause) {
      setEvaluationError(
        cause instanceof Error ? cause.message : "本地评估记录读取失败。",
      );
    }
  }

  async function saveFeedback(
    artifactType: ArtifactFeedbackRecord["artifactType"],
    artifactId: string,
    decision: ArtifactFeedbackRecord["decision"],
  ) {
    if (!result) return;
    const key = `${artifactType}:${artifactId}`;
    setFeedbackBusy(key);
    setEvaluationError("");
    try {
      const response = await fetch("/api/evaluation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "feedback",
          runId: result.runId,
          artifactType,
          artifactId,
          decision,
          reasonCode: feedbackReasons[key] || "none",
          note: feedbackNotes[key] || "",
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "人工审核保存失败。");
      await loadEvaluationRecords(result.runId);
    } catch (cause) {
      setEvaluationError(
        cause instanceof Error ? cause.message : "人工审核保存失败。",
      );
    } finally {
      setFeedbackBusy("");
    }
  }

  async function saveFollowUp() {
    if (!result || !followUpDraft.requirementId || !followUpDraft.issueLabel) {
      setEvaluationError("请选择需求并填写需要回访的问题口径。");
      return;
    }
    setFeedbackBusy("followup");
    setEvaluationError("");
    try {
      const response = await fetch("/api/evaluation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "followup",
          runId: result.runId,
          ...followUpDraft,
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "回访计划保存失败。");
      await loadEvaluationRecords(result.runId);
    } catch (cause) {
      setEvaluationError(
        cause instanceof Error ? cause.message : "回访计划保存失败。",
      );
    } finally {
      setFeedbackBusy("");
    }
  }

  function saveValidated(nextResult: RunResult) {
    if (!nextResult.validation.passed || nextResult.model.status !== "completed") return;
    setHistory((current) => {
      const next = [
        nextResult,
        ...current.filter((item) => item.runId !== nextResult.runId),
      ];
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch {
        // Keep the record in this session if browser storage is unavailable.
      }
      return next;
    });
  }

  function openReport(nextResult: RunResult) {
    const normalized = normalizeResult(nextResult);
    setResult(normalized);
    setActive("overview");
    setEvidence(null);
    setScreen("report");
    setComparisonRunId(
      history.find((item) => item.runId !== normalized.runId)?.runId ?? "",
    );
    setFollowUpDraft((current) => ({
      ...current,
      requirementId: normalized.artifacts?.requirements[0]?.id ?? "",
      issueLabel:
        normalized.artifacts?.requirements[0]?.userProblem ??
        normalized.artifacts?.requirements[0]?.title ??
        "",
      releaseLabel: normalized.artifacts?.requirements[0]?.release ?? "",
      baselineFrom: normalized.scope.dateRange.from,
      baselineTo: normalized.scope.dateRange.to,
    }));
    void loadEvaluationRecords(normalized.runId);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function backHome() {
    setScreen("home");
    setResult(null);
    setActive("overview");
    setEvidence(null);
    setError("");
  }

  async function loadFile(file?: File) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = file.name.toLowerCase().endsWith(".json")
        ? JSON.parse(text)
        : parseCsv(text);
      const rows = Array.isArray(parsed) ? parsed : parsed.reviews;
      if (!Array.isArray(rows) || !rows.length) {
        throw new Error("文件中没有评论数据。");
      }
      setImported(rows);
      setFileName(file.name);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法解析文件。");
    }
  }

  function updateAppUrl(value: string) {
    setAppUrl(value);
    setAppCandidates([]);
    setError("");
  }

  async function run(resolvedAppId?: string) {
    if (analysisInFlight.current) return;
    analysisInFlight.current = true;
    setProgressIndex(0);
    setRunning(true);
    setError("");
    if (resolvedAppId) setAppCandidates([]);
    let failureStage = "browser_collection";
    try {
      let browserCollection:
        | Awaited<ReturnType<typeof collectReviewsInBrowser>>
        | undefined;
      let browserCollectionError = "";
      if (!imported?.length) {
        try {
          browserCollection = await collectReviewsInBrowser(
            appUrl,
            resolvedAppId,
            reviewLimit,
            dateFrom,
            dateTo,
          );
        } catch (cause) {
          browserCollectionError =
            cause instanceof Error ? cause.message : "浏览器直连 Apple 失败。";
        }
      }

      failureStage = "api_request";
      const response = await fetch("/api/analyze", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(publicConfig.inviteRequired
            ? { "X-Invite-Code": inviteCode.trim() }
            : {}),
        },
        body: JSON.stringify({
          appUrl,
          goal,
          reviewLimit,
          dateFrom,
          dateTo,
          importedReviews: imported,
          datasetName: fileName,
          resolvedAppId,
          browserCollectedReviews: browserCollection?.reviews,
          browserCollection: browserCollection
            ? {
                pages: browserCollection.pages,
                partial: browserCollection.partial,
                relayUsed: browserCollection.relayUsed,
              }
            : undefined,
          browserAppName: browserCollection?.appName,
          browserCollectionError,
        }),
      });
      failureStage = "api_response";
      const payload = await response.json();
      if (
        response.status === 409 &&
        payload.code === "APP_SELECTION_REQUIRED" &&
        Array.isArray(payload.candidates)
      ) {
        setAppCandidates(payload.candidates);
        return;
      }
      if (!response.ok) throw new Error(payload.error || "运行失败。");
      failureStage = "result_normalization";
      const nextResult = normalizeResult(payload as RunResult);
      failureStage = "result_persistence";
      saveValidated(nextResult);
      failureStage = "report_open";
      openReport(nextResult);
    } catch (cause) {
      console.error(
        `Analysis run failed ${JSON.stringify(
          cause instanceof Error
            ? {
                stage: failureStage,
                name: cause.name,
                message: cause.message,
                stack: cause.stack,
              }
            : { stage: failureStage, message: "Unknown analysis error" },
        )}`,
      );
      setError(cause instanceof Error ? cause.message : "运行失败。");
    } finally {
      analysisInFlight.current = false;
      setRunning(false);
    }
  }

  function download() {
    if (!result) return;
    const href = URL.createObjectURL(
      new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
    );
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `${result.runId}.json`;
    anchor.click();
    URL.revokeObjectURL(href);
  }

  function openEvidence(
    title: string,
    subtitle: string,
    reviewIds: string[],
    tone: EvidenceSelection["tone"] = "support",
  ) {
    setEvidence({ title, subtitle, reviewIds, tone });
  }

  return (
    <main className="app">
      <header className="app-header">
        <button className="brand brand-button" onClick={backHome} aria-label="返回首页">
          <span className="brand-mark">R</span>
          <span>
            <strong>App AI Review Copilot</strong>
            <small>AI 评论洞察与产品规划平台</small>
          </span>
        </button>
        <div className="header-context">
          {screen === "home" && (
            <button className="header-button" onClick={() => setScreen("history")}>
              已验证样例 <b>{historyGroups.length}</b>
            </button>
          )}
          {screen === "history" && (
            <button className="header-button" onClick={backHome}>返回首页</button>
          )}
          {screen === "report" && (
            <>
              <button className="header-button" onClick={() => setScreen("history")}>已验证样例</button>
              <button className="header-button header-button-primary" onClick={backHome}>新建分析</button>
            </>
          )}
          <span className="storefront">
            {screen === "report" && result
              ? `${result.source.storefront.toUpperCase()} STOREFRONT`
              : screen === "home"
                ? imported
                  ? "IMPORTED DATA"
                  : linkContext.storefront
                    ? `${linkContext.storefront.toUpperCase()} STOREFRONT`
                    : "AUTO DETECT"
                : "US / CN"}
          </span>
          <span className="avatar">BA</span>
        </div>
      </header>

      {screen === "home" && (
        <section className="home-page">
          <div className="home-heading">
            <span className="overline">NEW ANALYSIS</span>
            <h1>新建 App Store 评论分析</h1>
            <p>输入 App Store 应用详情或搜索链接，系统会自动识别美国区或中国区；也可以导入评论数据。</p>
          </div>

          <section className="analysis-form-card">
            <div className="source-choice">
              <div>
                <span className="form-step">01</span>
                <h2>选择评论数据</h2>
                <p>商店区域由链接中的 /us/ 或 /cn/ 自动识别；搜索链接会先让你确认具体应用。</p>
              </div>
              <div className="source-fields">
                <label className="field">
                  <span>App Store 链接</span>
                  <input
                    type="url"
                    value={appUrl}
                    onChange={(event) => updateAppUrl(event.target.value)}
                    disabled={Boolean(imported) || running}
                    placeholder="应用详情链接或 App Store 搜索结果链接"
                  />
                  {!imported && linkContext.storefront && (
                    <small className="link-detection">
                      <b>{storefrontLabel(linkContext.storefront)}</b>
                      <span>·</span>
                      <span>{linkContext.kind === "detail" ? "应用详情链接" : linkContext.kind === "search" ? "搜索结果链接" : "链接格式待确认"}</span>
                      <span>· 已自动识别</span>
                    </small>
                  )}
                </label>
                <div className="choice-divider"><span>或</span></div>
                <label className="upload-field upload-field-wide">
                  <input
                    type="file"
                    accept=".json,.csv"
                    onChange={(event) => loadFile(event.target.files?.[0])}
                    disabled={running}
                  />
                  <span>↑</span>
                  <b>{fileName || "上传 JSON / CSV 评论数据"}</b>
                  <small>{imported ? `已读取 ${imported.length} 条记录` : "支持未见过的兼容数据集"}</small>
                </label>
                {imported && (
                  <button
                    className="text-button"
                    onClick={() => {
                      setImported(null);
                      setFileName("");
                    }}
                    disabled={running}
                  >
                    移除导入文件，改用 App Store 链接
                  </button>
                )}
              </div>
            </div>

            {appCandidates.length > 0 && (
              <section className="app-candidate-panel" aria-live="polite">
                <header>
                  <div>
                    <span className="form-step">应用确认</span>
                    <h2>搜索链接匹配到多个应用</h2>
                    <p>请选择你真正想分析的应用。平台不会根据搜索词擅自决定。</p>
                  </div>
                  <button type="button" onClick={() => setAppCandidates([])} aria-label="关闭应用选择">×</button>
                </header>
                <div className="app-candidate-grid">
                  {appCandidates.map((candidate) => (
                    <button
                      type="button"
                      key={candidate.appId}
                      onClick={() => run(candidate.appId)}
                      disabled={running}
                    >
                      <span className="candidate-mark">{candidate.appName.slice(0, 1).toUpperCase()}</span>
                      <span>
                        <b>{candidate.appName}</b>
                        <small>{candidate.sellerName || candidate.bundleId}</small>
                        <em>{candidate.primaryGenreName || "App Store 应用"} · ID {candidate.appId}</em>
                      </span>
                      <i>选择 →</i>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <div className="constraint-section">
              <div>
                <span className="form-step">02</span>
                <h2>填写分析约束</h2>
                <p>描述关注目标、指定版本、评分范围或不希望纳入的内容。</p>
              </div>
              <div className="constraint-fields">
                <label className="field">
                  <span>目标与限制</span>
                  <textarea
                    rows={6}
                    value={goal}
                    onChange={(event) => setGoal(event.target.value)}
                    disabled={running}
                  />
                  <small>{goal.length} 个字符 · 会作为本次模型分析指令传入</small>
                </label>
                {publicConfig.inviteRequired && (
                  <label className="field">
                    <span>公开测试邀请码</span>
                    <input
                      type="password"
                      value={inviteCode}
                      onChange={(event) => setInviteCode(event.target.value)}
                      disabled={running}
                      autoComplete="off"
                      placeholder="请输入邀请码"
                    />
                    <small>邀请码只用于本次请求，不会写入报告或浏览器历史记录。</small>
                  </label>
                )}
                <div className="scope-controls">
                  <DateRangePicker
                    from={dateFrom}
                    to={dateTo}
                    limit={reviewLimit}
                    maxLimit={publicConfig.maxReviews}
                    disabled={running}
                    onChange={(from, to) => {
                      setDateFrom(from);
                      setDateTo(to);
                    }}
                    onLimitChange={setReviewLimit}
                  />
                </div>
              </div>
            </div>

            {running && (
              <section className="live-run home-live-run">
                <header>
                  <div><span className="pulse" /><b>分析正在进行</b></div>
                  <small>请保持当前页面打开</small>
                </header>
                <div className="live-stage-grid">
                  {waitingStages.map(([label, detail], index) => (
                    <article
                      key={label}
                      className={
                        index < progressIndex ? "done" : index === progressIndex ? "active" : ""
                      }
                    >
                      <span>{index < progressIndex ? "✓" : String(index + 1)}</span>
                      <div><b>{label}</b><small>{detail}</small></div>
                    </article>
                  ))}
                </div>
              </section>
            )}

            {error && (
              <section className="error-banner" role="alert">
                <span>!</span>
                <div><b>本次分析未完成</b><p>{error}</p><small>系统已停止本次运行，未生成或补造结论。请根据上方错误调整后重试。</small></div>
              </section>
            )}

            <div className="form-submit-row">
              <button
                className="primary-action start-button"
                onClick={() => run()}
                disabled={
                  running ||
                  (publicConfig.inviteRequired && !inviteCode.trim())
                }
              >
                <span>{running ? "分析运行中…" : "开始分析"}</span>
                <b>→</b>
              </button>
            </div>
          </section>
        </section>
      )}

      {screen === "history" && (
        <section className="history-page">
          <header className="page-title-row">
            <div>
              <span className="overline">VALIDATED EXAMPLES</span>
              <h1>已验证样例</h1>
              <p>仅记录模型分析完成且关联校验通过的运行。点击任意记录可查看完整报告。</p>
            </div>
            <button className="primary-action compact-action" onClick={backHome}>新建分析 <b>＋</b></button>
          </header>

          {history.length ? (
            <div className="history-group-list">
              {historyGroups.map((group) => {
                const latest = group.runs[0];
                const expanded = expandedHistoryGroup === group.key;
                return (
                  <article className={`history-group ${expanded ? "expanded" : ""}`} key={group.key}>
                    <button
                      type="button"
                      className="history-group-header"
                      onClick={() =>
                        setExpandedHistoryGroup((current) =>
                          current === group.key ? "" : group.key,
                        )
                      }
                      aria-expanded={expanded}
                    >
                      <span className="history-app-mark">{group.name.slice(0, 1).toUpperCase()}</span>
                      <span className="history-group-title">
                        <small>{latest.source.kind === "import" ? "导入数据" : "APP STORE"} · {latest.source.storefront.toUpperCase()}</small>
                        <b>{group.name}</b>
                        <em>{group.runs.length} 次分析 · 最近于 {formatDate(latest.source.collectedAt)}</em>
                      </span>
                      <span className="history-group-summary">
                        <i><b>{group.runs.reduce((sum, item) => sum + item.stats.total, 0)}</b> 条累计有效评论</i>
                        <strong>{expanded ? "收起记录 ↑" : "查看分析记录 ↓"}</strong>
                      </span>
                    </button>
                    {expanded && (
                      <div className="history-run-list">
                        {group.runs.map((item, index) => (
                          <button
                            type="button"
                            className="history-run-row"
                            key={item.runId}
                            onClick={() => openReport(item)}
                          >
                            <span className="history-run-index">{String(index + 1).padStart(2, "0")}</span>
                            <span className="history-run-goal">
                              <b>{item.scope.goal}</b>
                              <small>{item.scope.dateRange.from} → {item.scope.dateRange.to} · 最多采集 {item.scope.reviewLimit} 条</small>
                            </span>
                            <span className="history-run-metrics">
                              <i><b>{item.stats.total}</b><small>评论</small></i>
                              <i><b>{item.artifacts?.findings.length ?? 0}</b><small>发现</small></i>
                              <i><b>{item.artifacts?.requirements.length ?? 0}</b><small>需求</small></i>
                            </span>
                            <span className="history-run-open">查看报告 →</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <Empty title="暂无已验证样例" detail="完成一次模型分析并通过关联校验后，记录会自动保存在这里。" />
          )}
        </section>
      )}

      {screen === "report" && result && (
        <section className="report-page">
          <header className="report-header">
            <div>
              <button className="back-button" onClick={backHome}>← 返回首页</button>
              <span className="overline">ANALYSIS REPORT</span>
              <h1>{appNameOf(result)}</h1>
              <p>{result.scope.goal}</p>
            </div>
            <div className="report-actions">
              <StatusBadge status={result.validation.passed ? "completed" : "warning"}>
                {result.validation.passed ? "已验证" : "需要复核"}
              </StatusBadge>
              <button className="outline-button" onClick={download}>导出 JSON</button>
              <button className="primary-action compact-action" onClick={backHome}>新建分析 <b>＋</b></button>
            </div>
          </header>

          <section className="run-meta">
            <div><span>运行编号</span><code>{result.runId}</code></div>
            <div><span>分析数量</span><b>{result.stats.total} / {result.scope.reviewLimit} 条</b></div>
            <div>
              <span>数据来源</span>
              <b>
                {result.source.kind === "import"
                  ? `导入文件 · ${storefrontLabel(result.source.storefront)}`
                  : result.source.kind === "app_store_browser"
                    ? `Apple RSS（浏览器直连）· ${storefrontLabel(result.source.storefront)}`
                    : result.source.kind === "app_store_page"
                      ? `Apple 官方应用页面（备用）· ${storefrontLabel(result.source.storefront)}`
                    : `Apple RSS · ${storefrontLabel(result.source.storefront)}`}
              </b>
            </div>
            <div>
              <span>评论日期</span>
              <b>{result.scope.dateRange.from} → {result.scope.dateRange.to}</b>
            </div>
            <div><span>完成时间</span><b>{formatDate(result.source.collectedAt)}</b></div>
          </section>

          <section className="pipeline-log">
            {result.stages.map((stage, index) => (
              <article key={stage.id}>
                <div className="stage-index">{String(index + 1).padStart(2, "0")}</div>
                <div className="stage-line"><Dot status={stage.status} /></div>
                <div><b>{stage.label}</b><p>{stage.detail}</p></div>
              </article>
            ))}
          </section>

          <section className="artifact-workbench">
            <nav className="artifact-navigation" aria-label="报告目录">
              {artifactGroups.map((group) => (
                <div key={group.label}>
                  <span>{group.label}</span>
                  {group.items.map((item) => {
                    const count = artifactCount(result, item.id);
                    return (
                      <button
                        key={item.id}
                        className={active === item.id ? "active" : ""}
                        onClick={() => setActive(item.id)}
                      >
                        <i>{item.icon}</i><b>{item.label}</b>
                        {count !== null && <em>{count}</em>}
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>

            <div className="artifact-panel">
              {active === "overview" && (
                <section>
                  <PanelHeader
                    eyebrow="RUN OVERVIEW"
                    title="分析概览"
                    description="展示本次数据范围、确定性统计、模型运行状态与关键限制。"
                  />
                  <div className="metric-grid">
                    <article className="metric-card metric-primary">
                      <span>有效评论</span><b>{result.stats.total}</b>
                      <small>原始 {result.rawReviews.length} · 去重 {result.duplicateReviewIds.length}</small>
                    </article>
                    <article className="metric-card">
                      <span>平均评分</span><b>{result.stats.averageRating.toFixed(2)}</b><small>确定性统计</small>
                    </article>
                    <article className="metric-card">
                      <span>1–2 星占比</span><b>{lowShare}%</b><small>低评分信号</small>
                    </article>
                    <article className="metric-card">
                      <span>矛盾评论</span><b>{contradictionCount}</b><small>模型识别，建议复核</small>
                    </article>
                    <article className={`metric-card ${result.validation.passed ? "metric-success" : "metric-warning"}`}>
                      <span>验证状态</span><b>{result.validation.passed ? "通过" : "复核"}</b>
                      <small>{result.validation.checks.length} 项校验</small>
                    </article>
                  </div>

                  <div className="overview-grid">
                    <article className="overview-card">
                      <header><div><span className="overline">RATING</span><h3>评分分布</h3></div><em>规则统计</em></header>
                      {[5, 4, 3, 2, 1].map((rating) => {
                        const count = result.stats.ratingDistribution[String(rating)] ?? 0;
                        const width = result.stats.total ? (count / result.stats.total) * 100 : 0;
                        return (
                          <div className="rating-bar" key={rating}>
                            <span>{rating} 星</span><i><b style={{ width: `${width}%` }} /></i><strong>{count}</strong>
                          </div>
                        );
                      })}
                    </article>
                    <article className="overview-card">
                      <header><div><span className="overline">MODEL</span><h3>模型运行</h3></div><em>语义分析</em></header>
                      <div className="health-list">
                        <div><Dot status={result.model.status === "completed" ? "completed" : "warning"} /><span><b>{result.model.provider} · {result.model.model}</b><small>{result.model.message}</small></span></div>
                        <div><Dot status={result.artifacts ? "completed" : "warning"} /><span><b>{result.model.structuredOutput}</b><small>结构化输出模式</small></span></div>
                      </div>
                    </article>
                    <article className="overview-card limitations-card">
                      <header><div><span className="overline">LIMITATIONS</span><h3>数据限制</h3></div></header>
                      {result.scope.warnings.length ? (
                        <ul>{result.scope.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
                      ) : <p className="muted-copy">本次收集过程未记录额外限制。</p>}
                    </article>
                    <article className="overview-card method-card">
                      <header><div><span className="overline">METHOD</span><h3>方法分工</h3></div></header>
                      <div>
                        <span><b>规则与统计</b><p>收集、规范化、去重、计数与关联验证。</p></span>
                        <span><b>语言模型</b><p>动态主题、问题归纳、需求方案与测试设计。</p></span>
                      </div>
                    </article>
                  </div>
                </section>
              )}

              {active === "raw" && (
                <ReviewExplorer reviews={result.rawReviews} title="原始评论" description="保留采集或导入时的用户原文和来源字段。" />
              )}

              {active === "cleaned" && (
                <ReviewExplorer
                  reviews={result.cleanedReviews}
                  title="进入分析的评论"
                  description={`已按 ${result.scope.dateRange.from} 至 ${result.scope.dateRange.to} 筛选，最多保留 ${result.scope.reviewLimit} 条；删除 ${result.duplicateReviewIds.length} 条重复记录及 ${result.relevanceScreening.excludedCount} 条高置信度无关/刷屏评论。`}
                />
              )}

              {active === "screening" && (
                <section>
                  <PanelHeader
                    eyebrow="CLEANING AUDIT"
                    title="清洗审计"
                    description="重复项由规则删除；评论相关性由模型判断。仅高置信度的无关或刷屏内容会被移除，不确定项全部保留供人工复核。"
                  />
                  <div className="metric-grid cleaning-metrics">
                    <article className="metric-card metric-primary">
                      <span>原始评论</span><b>{result.rawReviews.length}</b>
                      <small>采集或导入的原始数据</small>
                    </article>
                    <article className="metric-card">
                      <span>重复删除</span><b>{result.duplicateReviewIds.length}</b>
                      <small>确定性 ID/文本指纹去重</small>
                    </article>
                    <article className="metric-card">
                      <span>无关/刷屏删除</span><b>{result.relevanceScreening.excludedCount}</b>
                      <small>阈值 ≥ {Math.round(result.relevanceScreening.threshold * 100)}%</small>
                    </article>
                    <article className="metric-card metric-warning">
                      <span>待人工复核</span><b>{retainedForAudit.length}</b>
                      <small>不确定项未被删除</small>
                    </article>
                    <article className="metric-card metric-success">
                      <span>进入分析</span><b>{result.cleanedReviews.length}</b>
                      <small>{result.relevanceScreening.message}</small>
                    </article>
                  </div>

                  <div className="screening-policy">
                    <article>
                      <b>保留原则</b>
                      <p>短评、差评、讽刺、评分与文本矛盾、中英混合，以及同时包含无关内容和产品反馈的评论均予以保留。</p>
                    </article>
                    <article>
                      <b>删除原则</b>
                      <p>只有明确讨论其他产品/无关事项，或属于广告引流、联系方式刷屏且不含任何产品反馈的高置信度评论才会删除。</p>
                    </article>
                  </div>

                  <div className="audit-grid cleaning-audit-grid">
                    <div className="check-list">
                      <header><b>已移除记录</b><span>{result.excludedReviews.length} ITEMS</span></header>
                      {result.excludedReviews.length ? (
                        result.excludedReviews.map((item, index) => {
                          const review = result.rawReviews.find(
                            (candidate) => candidate.reviewId === item.reviewId,
                          );
                          return (
                            <article key={`${item.reviewId}:${index}`}>
                              <Dot status={item.category === "duplicate" ? "warning" : "failed"} />
                              <div>
                                <h3>{item.category === "duplicate" ? "重复评论" : item.category === "spam" ? "疑似刷屏/垃圾" : "与应用无关"}</h3>
                                <p>{item.reason}</p>
                                {review && <small>“{review.title || review.body.slice(0, 80)}”</small>}
                              </div>
                              <StatusBadge status={item.method === "model" ? "medium" : "completed"}>
                                {item.method === "model" ? `${Math.round(item.confidence * 100)}%` : "规则"}
                              </StatusBadge>
                            </article>
                          );
                        })
                      ) : (
                        <Empty title="本次没有删除无关或刷屏评论" detail="这不代表数据中一定不存在水军，仅表示没有达到自动删除阈值。" />
                      )}
                    </div>
                    <div className="revision-list">
                      <header><b>不确定但已保留</b><span>{retainedForAudit.length} ITEMS</span></header>
                      {retainedForAudit
                        .map((item) => {
                          const review = result.rawReviews.find(
                            (candidate) => candidate.reviewId === item.reviewId,
                          );
                          return (
                            <article key={item.reviewId}>
                              <code>{item.reviewId.replace(/^\w+:/, "")}</code>
                              <div>
                                <h3>{review?.title || "无标题评论"}</h3>
                                <p>{item.reason}</p>
                              </div>
                              <span className="revision-action revision-flagged">已保留</span>
                            </article>
                          );
                        })}
                      {!retainedForAudit.length && (
                        <Empty title="没有待人工复核项" />
                      )}
                    </div>
                  </div>
                </section>
              )}

              {active === "themes" && (
                <section>
                  <PanelHeader eyebrow="DYNAMIC THEMES" title="动态分类" description="主题由模型根据本次评论和分析目标动态发现，不依赖固定关键词或预设问题分类。" />
                  {result.artifacts?.themes.length ? (
                    <div className="theme-grid">
                      {result.artifacts.themes.map((theme, index) => (
                        <article className="theme-card" key={theme.id}>
                          <header><span className="theme-number">{String(index + 1).padStart(2, "0")}</span><code>{theme.id}</code></header>
                          <h3>{theme.label}</h3><p>{theme.summary}</p>
                          <footer>
                            <span><b>{theme.reviewIds.length}</b> 条关联评论</span>
                            <button onClick={() => openEvidence(theme.label, "该主题引用的用户原文", theme.reviewIds)}>查看评论 →</button>
                          </footer>
                        </article>
                      ))}
                    </div>
                  ) : <Empty title="暂无动态分类" />}
                </section>
              )}

              {active === "findings" && (
                <section>
                  <PanelHeader eyebrow="EVIDENCE FINDINGS" title="问题发现" description="每项发现分别呈现支持样本、相反反馈、置信度与不确定性。" />
                  {result.artifacts?.findings.length ? (
                    <div className="finding-list">
                      {result.artifacts.findings.map((finding) => (
                        <article className="finding-card" key={finding.id}>
                          <header>
                            <div><code>{finding.id}</code><StatusBadge status={finding.confidence}>{confidenceLabel(finding.confidence)}</StatusBadge></div>
                            <span>支持样本 {finding.supportCount}</span>
                          </header>
                          <h3>{finding.title}</h3><p className="finding-statement">{finding.statement}</p>
                          <div className="evidence-summary">
                            <div><span>支持证据</span><b>{finding.evidenceReviewIds.length} 条评论</b><small>确定性复算支持数量</small></div>
                            <div><span>不确定性</span><p>{finding.uncertainty}</p></div>
                          </div>
                          <footer>
                            <button onClick={() => openEvidence(finding.title, finding.statement, finding.evidenceReviewIds)}>查看支持评论</button>
                            <button
                              className="conflict-button"
                              disabled={!finding.contradictoryReviewIds.length}
                              onClick={() => openEvidence(finding.title, "与该发现方向相反的评论", finding.contradictoryReviewIds, "conflict")}
                            >
                              相反反馈 {finding.contradictoryReviewIds.length}
                            </button>
                          </footer>
                        </article>
                      ))}
                    </div>
                  ) : <Empty title="暂无问题发现" />}
                </section>
              )}

              {active === "roadmap" && (
                <section>
                  <PanelHeader eyebrow="RELEASE PLAN" title="版本规划" description="按优先级和交付版本拆分需求，避免一次版本承载过大的范围。" />
                  {result.artifacts?.requirements.length ? (
                    <div className="release-board">
                      {[...new Set(result.artifacts.requirements.map((item) => item.release))].map((release) => {
                        const requirements = result.artifacts!.requirements.filter((item) => item.release === release);
                        return (
                          <section className="release-column" key={release}>
                            <header><span>RELEASE</span><h3>{release}</h3><small>{requirements.length} 项需求</small></header>
                            <div>{requirements.map((requirement) => (
                              <article key={requirement.id}>
                                <div><code>{requirement.id}</code><span className={`priority priority-${requirement.priority}`}>{requirement.priority}</span></div>
                                <h4>{requirement.title}</h4>
                                <p><b>用户问题：</b>{requirementField(requirement, "userProblem")}</p>
                                <p><b>方案：</b>{requirementField(requirement, "solution")}</p>
                                <footer><span>{requirement.reviewIds.length} 条评论</span><span>{requirementTests(result, requirement).length} 个测试</span></footer>
                              </article>
                            ))}</div>
                          </section>
                        );
                      })}
                    </div>
                  ) : <Empty title="暂无版本规划" />}
                </section>
              )}

              {active === "versions" && (
                <section>
                  <PanelHeader
                    eyebrow="VERSION REVIEW"
                    title="版本更新复盘"
                    description={`复盘 ${result.scope.dateRange.from} 至 ${result.scope.dateRange.to} 内评论样本中可观察到的版本变化，并区分官方更新说明与模型根据评论归纳的用户感知。`}
                  />
                  <div className="version-review-summary">
                    <article>
                      <span>可观测版本更新</span>
                      <b>{Math.max(result.versionHistory.observedVersionCount - 1, 0)}</b>
                      <small>由 {result.versionHistory.observedVersionCount} 个不同评论版本推导；没有评论的更新无法观测</small>
                    </article>
                    <article>
                      <span>覆盖评论</span>
                      <b>{result.versionHistory.observedVersions.reduce((sum, item) => sum + item.reviewCount, 0)}</b>
                      <small>仅统计带有明确版本号的清洗后评论</small>
                    </article>
                    <article>
                      <span>官方更新说明</span>
                      <b>{result.versionHistory.latestRelease?.releaseNotes ? "1" : "0"}</b>
                      <small>iTunes Lookup 通常只稳定返回当前版本</small>
                    </article>
                  </div>
                  {result.versionHistory.observedVersions.length ? (
                    <div className="version-review-list">
                      {result.versionHistory.observedVersions.map((version) => {
                        const insight = result.artifacts?.versionInsights.find(
                          (item) => item.version === version.version,
                        );
                        const official =
                          result.versionHistory.latestRelease?.version === version.version
                            ? result.versionHistory.latestRelease
                            : null;
                        return (
                          <article key={version.version} className="version-review-card">
                            <header>
                              <div>
                                <span className="overline">APP VERSION</span>
                                <h3>v{version.version}</h3>
                                <p>
                                  {version.firstReviewDate ? version.firstReviewDate.slice(0, 10) : "日期未知"}
                                  {" → "}
                                  {version.lastReviewDate ? version.lastReviewDate.slice(0, 10) : "日期未知"}
                                </p>
                              </div>
                              <StatusBadge status={insight ? "completed" : "warning"}>
                                {version.reviewCount} 条相关评论
                              </StatusBadge>
                            </header>
                            <section className="version-release-notes">
                              <b>{official?.releaseNotes ? "官方更新说明" : "公开数据限制"}</b>
                              <p>
                                {official?.releaseNotes ||
                                  "Apple 公开 Lookup 未返回该历史版本的官方更新说明；下方只展示评论证据支持的用户感知，不把推断伪装成官方发布内容。"}
                              </p>
                              {official?.releaseDate && <small>发布日期：{official.releaseDate.slice(0, 10)}</small>}
                            </section>
                            {insight ? (
                              <>
                                <p className="version-summary">{insight.summary}</p>
                                <div className="version-insight-grid">
                                  <section className="version-positive">
                                    <b>做得好的地方</b>
                                    <ul>{insight.strengths.map((item) => <li key={item}>{item}</li>)}</ul>
                                    <button onClick={() => openEvidence(`v${version.version} 正向反馈`, "模型归纳所依据的正向评论", insight.positiveReviewIds)}>
                                      查看 {insight.positiveReviewIds.length} 条正向证据
                                    </button>
                                  </section>
                                  <section className="version-negative">
                                    <b>做得不好的地方</b>
                                    <ul>{insight.weaknesses.map((item) => <li key={item}>{item}</li>)}</ul>
                                    <button onClick={() => openEvidence(`v${version.version} 负向反馈`, "模型归纳所依据的负向评论", insight.negativeReviewIds, "conflict")}>
                                      查看 {insight.negativeReviewIds.length} 条负向证据
                                    </button>
                                  </section>
                                  <section className="version-persistent">
                                    <b>持续被诟病的问题</b>
                                    {insight.persistentIssues.length ? (
                                      <ul>{insight.persistentIssues.map((item) => <li key={item}>{item}</li>)}</ul>
                                    ) : (
                                      <p>当前证据不足以确认存在跨版本持续问题。</p>
                                    )}
                                  </section>
                                </div>
                                <footer className="version-uncertainty">
                                  <b>不确定性</b><span>{insight.uncertainty}</span>
                                  <button onClick={() => openEvidence(`v${version.version} 全部证据`, "该版本复盘引用的全部评论", insight.reviewIds)}>
                                    全部证据 {insight.reviewIds.length}
                                  </button>
                                </footer>
                              </>
                            ) : (
                              <Empty
                                title="该版本尚无模型复盘"
                                detail="历史样例可能生成于版本复盘功能上线前；重新分析后会基于该版本评论生成优点、问题和持续投诉。"
                              />
                            )}
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <Empty
                      title="所选时间范围内没有可识别的版本号"
                      detail="部分 App Store 页面备用数据源不提供评论对应版本；系统不会据此猜测更新次数。"
                    />
                  )}
                  <div className="version-limitations">
                    <b>数据边界</b>
                    <ul>{result.versionHistory.limitations.map((item) => <li key={item}>{item}</li>)}</ul>
                  </div>
                </section>
              )}

              {active === "prd" && (
                <section>
                  <PanelHeader eyebrow="PRODUCT REQUIREMENTS" title="PRD" description="从用户问题出发，完整呈现需求分析、解决方案、范围边界、优先级、版本和验收标准。" />
                  {result.artifacts ? (
                    <div className="prd-layout">
                      <article className="prd-document">
                        <header className="document-cover">
                          <span>PRODUCT REQUIREMENTS DOCUMENT</span>
                          <h2>{result.artifacts.prd.title}</h2>
                          <p>{result.artifacts.prd.problem}</p>
                        </header>
                        <section><h3>产品目标</h3><ul>{result.artifacts.prd.goals.map((item) => <li key={item}>{item}</li>)}</ul></section>
                        <section><h3>本次不做</h3><ul>{result.artifacts.prd.nonGoals.map((item) => <li key={item}>{item}</li>)}</ul></section>
                        <section><h3>风险</h3><ul>{result.artifacts.prd.risks.map((item) => <li key={item}>{item}</li>)}</ul></section>
                        <section><h3>待确认问题</h3><ul>{result.artifacts.prd.openQuestions.map((item) => <li key={item}>{item}</li>)}</ul></section>
                      </article>
                      <div className="requirement-index">
                        <header><b>需求明细</b><span>{result.artifacts.requirements.length} ITEMS</span></header>
                        {result.artifacts.requirements.map((requirement) => (
                          <article key={requirement.id}>
                            <div><code>{requirement.id}</code><span className={`priority priority-${requirement.priority}`}>{requirement.priority} · {requirement.release}</span></div>
                            <h3>{requirement.title}</h3>
                            <div className="requirement-flow">
                              <section><span>01 用户问题</span><p>{requirementField(requirement, "userProblem")}</p></section>
                              <section><span>02 需求分析</span><p>{requirementField(requirement, "analysis")}</p></section>
                              <section><span>03 解决方案</span><p>{requirementField(requirement, "solution")}</p></section>
                            </div>
                            <div className="scope-grid">
                              <section><h4>范围内</h4>{listField(requirement.inScope).length ? <ul>{listField(requirement.inScope).map((item) => <li key={item}>{item}</li>)}</ul> : <p>由验收标准界定。</p>}</section>
                              <section><h4>范围外</h4>{listField(requirement.outOfScope).length ? <ul>{listField(requirement.outOfScope).map((item) => <li key={item}>{item}</li>)}</ul> : <p>未声明额外范围。</p>}</section>
                            </div>
                            <h4>验收标准</h4>
                            <ul>{requirement.acceptanceCriteria.map((item) => <li key={item}>{item}</li>)}</ul>
                            <div className="requirement-coverage">
                              <span>{requirement.reviewIds.length} 条来源评论</span>
                              <span>{requirementTests(result, requirement).length} 个测试覆盖</span>
                            </div>
                            <button onClick={() => openEvidence(requirement.title, requirementField(requirement, "userProblem"), requirement.reviewIds)}>查看来源评论 →</button>
                          </article>
                        ))}
                      </div>
                    </div>
                  ) : <Empty title="暂无 PRD" />}
                </section>
              )}

              {active === "tests" && (
                <section>
                  <PanelHeader eyebrow="TEST COVERAGE" title="测试用例" description="每个用例关联对应需求与来源评论，用于验证需求是否真正解决评论中的问题。" />
                  {result.artifacts?.testCases.length ? (
                    <div className="data-table-wrap">
                      <table className="data-table test-table">
                        <thead><tr><th>用例</th><th>验证目标</th><th>步骤</th><th>预期结果</th><th>关联</th></tr></thead>
                        <tbody>{result.artifacts.testCases.map((test) => (
                          <tr key={test.id}>
                            <td><code>{test.id}</code><span className="test-type">{testTypeLabel(test.type)}</span></td>
                            <td><strong>{test.title}</strong><small>前置：{test.preconditions.join("；") || "无"}</small></td>
                            <td><ol>{test.steps.map((step) => <li key={step}>{step}</li>)}</ol></td>
                            <td>{test.expectedResult}</td>
                            <td>
                              <div className="trace-chips">{test.requirementIds.map((id) => <code key={id}>{id}</code>)}</div>
                              <button className="inline-button" onClick={() => openEvidence(test.title, "该测试用例关联需求的来源评论", test.reviewIds)}>{test.reviewIds.length} 条来源评论 →</button>
                            </td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                  ) : <Empty title="暂无测试用例" />}
                </section>
              )}

              {active === "trace" && (
                <section>
                  <PanelHeader eyebrow="TRACEABILITY" title="关联矩阵" description="逐项检查评论证据、问题发现、产品需求与测试用例之间的完整关联。" />
                  {result.artifacts?.requirements.length ? (
                    <>
                      <div className="trace-legend"><span>评论</span><i>→</i><span>问题发现</span><i>→</i><span>产品需求</span><i>→</i><span>测试用例</span></div>
                      <div className="trace-matrix">
                        {result.artifacts.requirements.map((requirement) => {
                          const findings = result.artifacts!.findings.filter((finding) => requirement.findingIds.includes(finding.id));
                          const tests = requirementTests(result, requirement);
                          return (
                            <article key={requirement.id}>
                              <div className="trace-source">
                                <b>{requirement.reviewIds.length}</b><span>条来源评论</span>
                                <button onClick={() => openEvidence(requirement.title, "该需求的全部来源评论", requirement.reviewIds)}>查看原文</button>
                              </div>
                              <i>→</i>
                              <div className="trace-node">{findings.map((finding) => <span key={finding.id}><code>{finding.id}</code><strong>{finding.title}</strong></span>)}</div>
                              <i>→</i>
                              <div className="trace-node trace-requirement"><code>{requirement.id}</code><strong>{requirement.title}</strong><small>{requirement.priority} · {requirement.release}</small></div>
                              <i>→</i>
                              <div className="trace-node">{tests.map((test) => <span key={test.id}><code>{test.id}</code><strong>{test.title}</strong></span>)}</div>
                            </article>
                          );
                        })}
                      </div>
                    </>
                  ) : <Empty title="暂无关联矩阵" />}
                </section>
              )}

              {active === "audit" && (
                <section>
                  <PanelHeader eyebrow="VALIDATION LOG" title="验证记录" description="展示确定性校验结果、错误、修正和保留项。" />
                  <div className="audit-grid">
                    <div className="check-list">
                      <header><b>校验结果</b><span>{result.validation.checks.length} CHECKS</span></header>
                      {result.validation.checks.map((check) => (
                        <article key={check.name}>
                          <Dot status={check.status} />
                          <div><h3>{check.name}</h3><p>{check.detail}</p></div>
                          <StatusBadge status={check.status}>{check.status === "passed" ? "通过" : check.status === "failed" ? "失败" : "提示"}</StatusBadge>
                        </article>
                      ))}
                    </div>
                    <div className="revision-list">
                      <header><b>修订记录</b><span>{result.validation.revisions.length} EVENTS</span></header>
                      {result.validation.revisions.map((revision) => (
                        <article key={revision.id}>
                          <code>{revision.id}</code>
                          <div><h3>{revision.artifact}</h3><p>{revision.detail}</p></div>
                          <span className={`revision-action revision-${revision.action}`}>
                            {revision.action === "removed" ? "已删除" : revision.action === "corrected" ? "已修正" : revision.action === "flagged" ? "已标记" : "已保留"}
                          </span>
                        </article>
                      ))}
                    </div>
                  </div>
                </section>
              )}

              {active === "review" && (
                <section>
                  <PanelHeader
                    eyebrow="HUMAN REVIEW"
                    title="人工审核反馈"
                    description="对模型生成的发现、需求和测试逐项接受、驳回或标记为修改后采纳；审核原因将进入本地评估数据，用于下一版本迭代。"
                  />
                  {evaluationError && <div className="inline-error">{evaluationError}</div>}
                  <div className="human-review-summary">
                    <article><span>审核进度</span><b>{reviewedArtifacts.length}/{totalArtifacts}</b><small>{humanReviewRate}%</small></article>
                    <article><span>直接接受</span><b>{acceptedArtifacts}</b><small>无需修改</small></article>
                    <article><span>修改后采纳</span><b>{editedArtifacts}</b><small>记录修订原因</small></article>
                    <article><span>驳回</span><b>{rejectedArtifacts}</b><small>进入问题清单</small></article>
                    <article className={decisionReady ? "ready" : "pending"}>
                      <span>决策就绪</span><b>{decisionReady ? "是" : "否"}</b>
                      <small>{decisionReady ? "可进入需求评审" : "仍需完成人工复核或修订"}</small>
                    </article>
                  </div>
                  {humanReviewItems.length ? (
                    <div className="human-review-list">
                      {humanReviewItems.map((item) => {
                        const key = `${item.artifactType}:${item.artifactId}`;
                        const saved = feedbackByKey[key];
                        return (
                          <article key={key}>
                            <header>
                              <div>
                                <code>{item.artifactId}</code>
                                <span>{item.artifactType === "finding" ? "问题发现" : item.artifactType === "requirement" ? "产品需求" : "测试用例"}</span>
                              </div>
                              {saved && (
                                <StatusBadge status={saved.decision === "accepted" ? "completed" : saved.decision === "rejected" ? "failed" : "warning"}>
                                  {saved.decision === "accepted" ? "已接受" : saved.decision === "rejected" ? "已驳回" : "修改后采纳"}
                                </StatusBadge>
                              )}
                            </header>
                            <h3>{item.title}</h3>
                            <p>{item.summary}</p>
                            <div className="review-feedback-fields">
                              <label>
                                <span>主要原因</span>
                                <select
                                  value={feedbackReasons[key] ?? saved?.reasonCode ?? "none"}
                                  onChange={(event) =>
                                    setFeedbackReasons((current) => ({
                                      ...current,
                                      [key]: event.target.value,
                                    }))
                                  }
                                >
                                  <option value="none">无额外原因</option>
                                  <option value="evidence_weak">证据不足或引用不相关</option>
                                  <option value="priority_wrong">优先级判断不合理</option>
                                  <option value="scope_too_large">需求范围过大</option>
                                  <option value="solution_unfeasible">方案不可落地</option>
                                  <option value="test_incomplete">测试覆盖不完整</option>
                                  <option value="wording_only">仅需调整表达</option>
                                </select>
                              </label>
                              <label>
                                <span>审核备注</span>
                                <input
                                  value={feedbackNotes[key] ?? saved?.note ?? ""}
                                  onChange={(event) =>
                                    setFeedbackNotes((current) => ({
                                      ...current,
                                      [key]: event.target.value,
                                    }))
                                  }
                                  placeholder="记录需要如何修改，便于后续统计和迭代"
                                />
                              </label>
                            </div>
                            <footer>
                              <button disabled={feedbackBusy === key} onClick={() => saveFeedback(item.artifactType, item.artifactId, "accepted")}>接受</button>
                              <button disabled={feedbackBusy === key} onClick={() => saveFeedback(item.artifactType, item.artifactId, "edited")}>修改后采纳</button>
                              <button className="danger-button" disabled={feedbackBusy === key} onClick={() => saveFeedback(item.artifactType, item.artifactId, "rejected")}>驳回</button>
                            </footer>
                          </article>
                        );
                      })}
                    </div>
                  ) : <Empty title="暂无可审核交付物" detail="模型阶段完成后，这里会出现发现、需求和测试用例。" />}
                </section>
              )}

              {(active as string) === "__removed_metrics" && currentMetrics && result && (
                <section>
                  <PanelHeader
                    eyebrow="EVALUATION DASHBOARD"
                    title="指标看板与版本对比"
                    description="区分数据质量、模型分析质量、交付完整性和人工采纳结果；目标值是发布门槛，不代表当前已经达到。"
                  />
                  <div className="metric-standard-grid">
                    {[
                      ["证据准确链", currentMetrics.evidenceGroundingRate, 90, "有证据且支持数复算一致的发现占比"],
                      ["需求追溯", currentMetrics.requirementTraceRate, 100, "关联有效发现和原始评论的需求占比"],
                      ["测试覆盖", currentMetrics.testCoverageRate, 100, "至少被一个测试覆盖的需求占比"],
                      ["人工审核", humanReviewRate, 100, "已完成人工判断的交付物占比"],
                    ].map(([label, value, target, detail]) => (
                      <article key={String(label)}>
                        <header><span>{label}</span><b>{value}%</b></header>
                        <div><i style={{ width: `${Math.min(Number(value), 100)}%` }} /></div>
                        <p>{detail}</p><small>发布目标 ≥ {target}%</small>
                      </article>
                    ))}
                  </div>
                  <div className="quality-scorecard">
                    <section>
                      <h3>数据质量</h3>
                      <div><span>重复评论率</span><b>{currentMetrics.duplicateRate}%</b></div>
                      <div><span>无关/刷屏删除率</span><b>{currentMetrics.irrelevantRate}%</b></div>
                      <div><span>相关性待复核率</span><b>{currentMetrics.uncertainRate}%</b></div>
                    </section>
                    <section>
                      <h3>交付与效率</h3>
                      <div><span>端到端运行时间</span><b>{(currentMetrics.durationMs / 1000).toFixed(1)} 秒</b></div>
                      <div><span>直接接受</span><b>{acceptedArtifacts}</b></div>
                      <div><span>修改/驳回</span><b>{editedArtifacts + rejectedArtifacts}</b></div>
                    </section>
                    <section>
                      <h3>决策就绪标准</h3>
                      <div><span>自动校验通过</span><b>{result.validation.passed ? "是" : "否"}</b></div>
                      <div><span>人工审核完成</span><b>{humanReviewRate === 100 ? "是" : "否"}</b></div>
                      <div><span>最终状态</span><b>{decisionReady ? "可进入评审" : "待复核"}</b></div>
                    </section>
                  </div>

                  <div className="version-compare">
                    <header>
                      <div><span className="overline">VERSION COMPARISON</span><h3>分析版本对比</h3></div>
                      <select value={comparisonRunId} onChange={(event) => setComparisonRunId(event.target.value)}>
                        <option value="">选择历史运行</option>
                        {history.filter((item) => item.runId !== result.runId).map((item) => (
                          <option key={item.runId} value={item.runId}>{appNameOf(item)} · {item.runId}</option>
                        ))}
                      </select>
                    </header>
                    {comparisonResult && comparisonMetrics ? (
                      <table className="comparison-table">
                        <thead><tr><th>指标</th><th>当前版本</th><th>{appNameOf(comparisonResult)}</th><th>变化</th></tr></thead>
                        <tbody>
                          {[
                            ["证据准确链", currentMetrics.evidenceGroundingRate, comparisonMetrics.evidenceGroundingRate, "%"],
                            ["需求追溯", currentMetrics.requirementTraceRate, comparisonMetrics.requirementTraceRate, "%"],
                            ["测试覆盖", currentMetrics.testCoverageRate, comparisonMetrics.testCoverageRate, "%"],
                            ["运行时间", currentMetrics.durationMs, comparisonMetrics.durationMs, " ms"],
                            ["无关评论删除率", currentMetrics.irrelevantRate, comparisonMetrics.irrelevantRate, "%"],
                          ].map(([label, current, previous, unit]) => {
                            const delta = Number(current) - Number(previous);
                            return (
                              <tr key={String(label)}>
                                <td>{label}</td><td>{current}{unit}</td><td>{previous}{unit}</td>
                                <td className={delta > 0 ? "delta-up" : delta < 0 ? "delta-down" : ""}>{delta > 0 ? "+" : ""}{delta}{unit}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : <Empty title="请选择一个历史运行进行对比" detail="相同评估口径会应用到当前和历史报告，避免只凭感受判断版本是否更好。" />}
                  </div>
                </section>
              )}

              {(active as string) === "__removed_benchmark" && result && (
                <section>
                  <PanelHeader
                    eyebrow="EVALUATION DATASETS"
                    title="评估数据集"
                    description="使用仓库内明确标注的真实缓存样例作为回归基线；不会为了测试清洗功能伪造用户评论，无关/刷屏金标案例需从后续真实数据中经人工确认后加入。"
                  />
                  <div className="benchmark-grid">
                    {history.slice(0, 8).map((item) => {
                      const metrics = runMetrics(item);
                      const relevanceReady =
                        item.relevanceScreening.status === "completed";
                      return (
                        <article key={item.runId}>
                          <header>
                            <div><span>{storefrontLabel(item.source.storefront)}</span><h3>{appNameOf(item)}</h3></div>
                            <StatusBadge status={item.validation.passed ? "completed" : "warning"}>{item.validation.passed ? "基线通过" : "待复核"}</StatusBadge>
                          </header>
                          <div className="benchmark-stats">
                            <span><b>{item.rawReviews.length}</b><small>真实评论</small></span>
                            <span><b>{item.artifacts?.findings.length ?? 0}</b><small>问题发现</small></span>
                            <span><b>{metrics.evidenceGroundingRate}%</b><small>证据链</small></span>
                            <span><b>{metrics.testCoverageRate}%</b><small>测试覆盖</small></span>
                          </div>
                          <p>{relevanceReady ? `已由相关性清洗 v2 复核，移除 ${item.relevanceScreening.excludedCount} 条。` : "历史基线：尚未由相关性清洗 v2 重跑，不将“0条无关评论”解释为识别结果。"}</p>
                          <footer><code>{item.runId}</code><span>{item.model.provider} · {item.model.model}</span></footer>
                        </article>
                      );
                    })}
                  </div>
                  <div className="benchmark-protocol">
                    <h3>评估集纳入标准</h3>
                    <ol>
                      <li>必须保存真实来源、评论ID、商店区域和采集日期。</li>
                      <li>由人工分别标注“相关、无法判断、无关、刷屏”，有争议时保留而不自动删除。</li>
                      <li>每次修改模型、提示词或阈值后，对同一评估集重跑并比较误删率、漏删率和待复核率。</li>
                      <li>模型判断不能覆盖人工金标；错误案例进入下一版本Bad Case清单。</li>
                    </ol>
                  </div>
                </section>
              )}

              {(active as string) === "__removed_followup" && result && (
                <section>
                  <PanelHeader
                    eyebrow="POST-RELEASE FOLLOW-UP"
                    title="上线后评论回访"
                    description="为已规划需求建立上线前后同口径观察窗口，用相关问题评论占比判断问题是否下降，不用整体星级代替需求效果。"
                  />
                  {evaluationError && <div className="inline-error">{evaluationError}</div>}
                  {result.artifacts?.requirements.length ? (
                    <>
                      <div className="followup-form">
                        <label>
                          <span>关联需求</span>
                          <select
                            value={followUpDraft.requirementId}
                            onChange={(event) => {
                              const requirement = result.artifacts?.requirements.find((item) => item.id === event.target.value);
                              setFollowUpDraft((current) => ({
                                ...current,
                                requirementId: event.target.value,
                                issueLabel: requirement?.userProblem || requirement?.title || "",
                                releaseLabel: requirement?.release || "",
                              }));
                            }}
                          >
                            {result.artifacts.requirements.map((item) => <option value={item.id} key={item.id}>{item.id} · {item.title}</option>)}
                          </select>
                        </label>
                        <label className="wide-field"><span>问题口径</span><input value={followUpDraft.issueLabel} onChange={(event) => setFollowUpDraft((current) => ({ ...current, issueLabel: event.target.value }))} placeholder="例如：提及试用期误扣费、价格不透明或无法取消的评论" /></label>
                        <label><span>上线版本</span><input value={followUpDraft.releaseLabel} onChange={(event) => setFollowUpDraft((current) => ({ ...current, releaseLabel: event.target.value }))} /></label>
                        <label><span>基线开始</span><input type="date" value={followUpDraft.baselineFrom} onChange={(event) => setFollowUpDraft((current) => ({ ...current, baselineFrom: event.target.value }))} /></label>
                        <label><span>基线结束</span><input type="date" value={followUpDraft.baselineTo} onChange={(event) => setFollowUpDraft((current) => ({ ...current, baselineTo: event.target.value }))} /></label>
                        <label><span>回访开始</span><input type="date" value={followUpDraft.followupFrom} onChange={(event) => setFollowUpDraft((current) => ({ ...current, followupFrom: event.target.value }))} /></label>
                        <label><span>回访结束</span><input type="date" value={followUpDraft.followupTo} onChange={(event) => setFollowUpDraft((current) => ({ ...current, followupTo: event.target.value }))} /></label>
                        <label><span>基线问题评论</span><input type="number" min="0" value={followUpDraft.baselineMentions} onChange={(event) => setFollowUpDraft((current) => ({ ...current, baselineMentions: Number(event.target.value) }))} /></label>
                        <label><span>基线评论总数</span><input type="number" min="0" value={followUpDraft.baselineTotal} onChange={(event) => setFollowUpDraft((current) => ({ ...current, baselineTotal: Number(event.target.value) }))} /></label>
                        <label><span>回访问题评论</span><input type="number" min="0" value={followUpDraft.followupMentions} onChange={(event) => setFollowUpDraft((current) => ({ ...current, followupMentions: Number(event.target.value) }))} /></label>
                        <label><span>回访评论总数</span><input type="number" min="0" value={followUpDraft.followupTotal} onChange={(event) => setFollowUpDraft((current) => ({ ...current, followupTotal: Number(event.target.value) }))} /></label>
                        <label><span>状态</span><select value={followUpDraft.status} onChange={(event) => setFollowUpDraft((current) => ({ ...current, status: event.target.value as FollowUpPlan["status"] }))}><option value="planned">待上线</option><option value="collecting">回访中</option><option value="completed">已完成</option></select></label>
                        <label className="wide-field"><span>备注</span><input value={followUpDraft.notes} onChange={(event) => setFollowUpDraft((current) => ({ ...current, notes: event.target.value }))} placeholder="记录版本发布日期、外部活动或其他可能影响评论的因素" /></label>
                        <button className="primary-action" disabled={feedbackBusy === "followup"} onClick={saveFollowUp}>保存回访计划</button>
                      </div>
                      <div className="followup-list">
                        {followUps.map((plan) => {
                          const baselineRate = followUpRate(plan.baselineMentions, plan.baselineTotal);
                          const afterRate = followUpRate(plan.followupMentions, plan.followupTotal);
                          const delta = baselineRate !== null && afterRate !== null ? afterRate - baselineRate : null;
                          return (
                            <article key={plan.id}>
                              <header><div><code>{plan.requirementId}</code><h3>{plan.issueLabel}</h3></div><StatusBadge status={plan.status === "completed" ? "completed" : "warning"}>{plan.status === "completed" ? "已完成" : plan.status === "collecting" ? "回访中" : "待上线"}</StatusBadge></header>
                              <div className="followup-measure">
                                <span><small>上线前</small><b>{baselineRate === null ? "待录入" : `${baselineRate.toFixed(1)}%`}</b><em>{plan.baselineFrom} → {plan.baselineTo}</em></span>
                                <i>→</i>
                                <span><small>上线后</small><b>{afterRate === null ? "待录入" : `${afterRate.toFixed(1)}%`}</b><em>{plan.followupFrom} → {plan.followupTo}</em></span>
                                <span className={delta !== null && delta < 0 ? "impact-good" : "impact-neutral"}><small>问题占比变化</small><b>{delta === null ? "待计算" : `${delta > 0 ? "+" : ""}${delta.toFixed(1)}pp`}</b><em>负值表示问题下降</em></span>
                              </div>
                              <footer><span>版本 {plan.releaseLabel || "未填写"}</span><p>{plan.notes || "暂无其他影响因素说明。"}</p></footer>
                            </article>
                          );
                        })}
                        {!followUps.length && <Empty title="尚未创建回访计划" detail="选择一个需求并定义上线前后相同的问题口径。" />}
                      </div>
                    </>
                  ) : <Empty title="暂无可回访需求" />}
                </section>
              )}
            </div>
          </section>
        </section>
      )}

      {evidence && result && (
        <EvidenceDrawer selection={evidence} reviews={result.cleanedReviews} onClose={() => setEvidence(null)} />
      )}
    </main>
  );
}
