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
  maxReviews: 100,
  requestsPerIpHour: 3,
  inviteRequired: false,
};

type Screen = "home" | "history" | "report";
type ArtifactTab =
  | "overview"
  | "raw"
  | "cleaned"
  | "themes"
  | "findings"
  | "roadmap"
  | "prd"
  | "tests"
  | "trace"
  | "audit";

type EvidenceSelection = {
  title: string;
  subtitle: string;
  reviewIds: string[];
  tone: "support" | "conflict" | "neutral";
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
      { id: "prd", label: "PRD", icon: "▣" },
      { id: "tests", label: "测试用例", icon: "◇" },
    ],
  },
  {
    label: "质量",
    items: [
      { id: "trace", label: "关联矩阵", icon: "◎" },
      { id: "audit", label: "验证记录", icon: "⚙" },
    ],
  },
];

const waitingStages = [
  ["确定范围", "解析目标与限制"],
  ["收集评论", "读取链接对应商店数据"],
  ["清洗去重", "规范字段和重复项"],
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

  for (let page = 1; page <= 10; page += 1) {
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
  return result.source.appName || "应用名称未获取";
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
  disabled,
  onChange,
}: {
  from: string;
  to: string;
  disabled: boolean;
  onChange: (from: string, to: string) => void;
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
    setOpen(false);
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
    setOpen(false);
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
        <span><small>评论日期范围</small><b>{from}　→　{to}</b></span>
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
                <h2 id="calendar-dialog-title">选择评论日期范围</h2>
                <p>快捷选择最近一段时间，或在日历中依次选择开始与结束日期。</p>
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
  if (tab === "themes") return result.artifacts?.themes.length ?? 0;
  if (tab === "findings") return result.artifacts?.findings.length ?? 0;
  if (tab === "roadmap" || tab === "prd") return result.artifacts?.requirements.length ?? 0;
  if (tab === "tests") return result.artifacts?.testCases.length ?? 0;
  if (tab === "trace") return result.artifacts?.requirements.length ?? 0;
  if (tab === "audit") return result.validation.checks.length;
  return null;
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
  const [reviewLimit, setReviewLimit] = useState(50);
  const [dateFrom, setDateFrom] = useState(() => dateOffset(-6));
  const [dateTo, setDateTo] = useState(() => dateOffset(0));
  const [imported, setImported] = useState<unknown[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<RunResult | null>(null);
  const [history, setHistory] = useState<RunResult[]>([]);
  const [active, setActive] = useState<ArtifactTab>("overview");
  const [running, setRunning] = useState(false);
  const [progressIndex, setProgressIndex] = useState(0);
  const [error, setError] = useState("");
  const [evidence, setEvidence] = useState<EvidenceSelection | null>(null);
  const [appCandidates, setAppCandidates] = useState<AppSearchCandidate[]>([]);
  const [publicConfig, setPublicConfig] = useState(DEFAULT_PUBLIC_CONFIG);
  const [inviteCode, setInviteCode] = useState("");
  const analysisInFlight = useRef(false);
  const linkContext = useMemo(() => inferLinkContext(appUrl), [appUrl]);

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
            Math.max(Math.floor(Number(config.maxReviews) || 100), 3),
            500,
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
    setResult(normalizeResult(nextResult));
    setActive("overview");
    setEvidence(null);
    setScreen("report");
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
            <strong>Review Intelligence</strong>
            <small>App Store 产品分析平台</small>
          </span>
        </button>
        <div className="header-context">
          {screen === "home" && (
            <button className="header-button" onClick={() => setScreen("history")}>
              已验证样例 <b>{history.length}</b>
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
                  <section className="review-count-control">
                    <div>
                      <span>评论数量上限</span>
                      <small>
                        公开测试单次最多 {publicConfig.maxReviews} 条；每个网络地址每小时最多运行 {publicConfig.requestsPerIpHour} 次。
                      </small>
                    </div>
                    <div className="number-stepper">
                      <button
                        type="button"
                        aria-label="减少 50 条"
                        onClick={() => setReviewLimit((value) => value - 50)}
                        disabled={running || reviewLimit <= 50}
                      >
                        −
                      </button>
                      <label>
                        <input
                          type="number"
                          min="1"
                          max={publicConfig.maxReviews}
                          value={reviewLimit}
                          onChange={(event) =>
                            setReviewLimit(
                              Math.min(
                                publicConfig.maxReviews,
                                Math.max(1, Math.floor(Number(event.target.value) || 1)),
                              ),
                            )
                          }
                          disabled={running}
                          aria-label="评论数量上限"
                        />
                        <span>条</span>
                      </label>
                      <button
                        type="button"
                        aria-label="增加 50 条"
                        onClick={() =>
                          setReviewLimit((value) =>
                            Math.min(publicConfig.maxReviews, value + 50),
                          )
                        }
                        disabled={
                          running || reviewLimit >= publicConfig.maxReviews
                        }
                      >
                        ＋
                      </button>
                    </div>
                  </section>

                  <DateRangePicker
                    from={dateFrom}
                    to={dateTo}
                    disabled={running}
                    onChange={(from, to) => {
                      setDateFrom(from);
                      setDateTo(to);
                    }}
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
            <div className="history-grid">
              {history.map((item) => (
                <button
                  className="history-card"
                  key={item.runId}
                  onClick={() => openReport(item)}
                >
                  <header>
                    <span className="history-source">
                      {item.source.kind === "import"
                        ? `导入数据 · ${item.source.storefront.toUpperCase()}`
                        : `APP STORE · ${item.source.storefront.toUpperCase()}`}
                    </span>
                    <StatusBadge status="completed">已验证</StatusBadge>
                  </header>
                  <h2>{appNameOf(item)}</h2>
                  <div className="history-metrics">
                    <span><b>{item.stats.total}</b><small>有效评论</small></span>
                    <span><b>{item.artifacts?.findings.length ?? 0}</b><small>问题发现</small></span>
                    <span><b>{item.artifacts?.requirements.length ?? 0}</b><small>产品需求</small></span>
                    <span><b>{item.artifacts?.testCases.length ?? 0}</b><small>测试用例</small></span>
                  </div>
                  <div className="history-goal">
                    <span>目标与限制</span>
                    <p>{item.scope.goal}</p>
                  </div>
                  <div className="history-scope">
                    <span>最多 {item.scope.reviewLimit} 条</span>
                    <span>{item.scope.dateRange.from} → {item.scope.dateRange.to}</span>
                  </div>
                  <footer>
                    <span>{formatDate(item.source.collectedAt)}</span>
                    <strong>查看完整报告 →</strong>
                  </footer>
                </button>
              ))}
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
                  description={`已按 ${result.scope.dateRange.from} 至 ${result.scope.dateRange.to} 筛选，最多保留 ${result.scope.reviewLimit} 条，并删除 ${result.duplicateReviewIds.length} 条重复记录。`}
                />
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
