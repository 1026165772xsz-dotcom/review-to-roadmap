"use client";

import { useEffect, useMemo, useState } from "react";
import type {
  Finding,
  Requirement,
  Review,
  RunResult,
} from "../lib/pipeline-types";

const EXAMPLE_URL =
  "https://apps.apple.com/us/app/workout-for-women-home-gym/id839285684";
const EXAMPLE_GOAL =
  "重点分析低评分评价中的订阅转化、付费墙透明度和锻炼可用性；关注最近版本，并明确冲突证据与数据限制。";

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
    label: "数据层",
    items: [
      { id: "overview", label: "运行概览", icon: "⌂" },
      { id: "raw", label: "原始评论", icon: "≡" },
      { id: "cleaned", label: "清洗数据", icon: "✓" },
    ],
  },
  {
    label: "语义分析",
    items: [
      { id: "themes", label: "动态分类", icon: "◇" },
      { id: "findings", label: "问题发现", icon: "◎" },
    ],
  },
  {
    label: "产品交付",
    items: [
      { id: "roadmap", label: "版本路线图", icon: "↗" },
      { id: "prd", label: "PRD 草案", icon: "▤" },
      { id: "tests", label: "测试用例", icon: "⊞" },
    ],
  },
  {
    label: "质量治理",
    items: [
      { id: "trace", label: "追溯矩阵", icon: "⌘" },
      { id: "audit", label: "验证与修订", icon: "⚑" },
    ],
  },
];

const waitingStages = [
  ["范围", "解析目标与约束"],
  ["收集", "读取美国区评论"],
  ["清洗", "规范化与去重"],
  ["分类", "模型动态发现主题"],
  ["规划", "生成 PRD 与测试"],
  ["验证", "修复证据链"],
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
    } else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) {
      row.push(field);
      field = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      field = "";
    } else field += char;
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

function Empty({
  title,
  detail,
}: {
  title: string;
  detail?: string;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon">◇</span>
      <h3>{title}</h3>
      <p>
        {detail ??
          "该交付物尚未生成。系统不会使用占位结论冒充真实分析结果。"}
      </p>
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
        [
          review.reviewId,
          review.author,
          review.title,
          review.body,
          review.version,
        ].some((value) => value.toLowerCase().includes(normalized));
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
              <th>用户原话</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((review) => (
              <tr key={review.reviewId}>
                <td><code>{review.reviewId.replace(/^\w+:/, "")}</code></td>
                <td>
                  <span className={`rating rating-${review.rating}`}>
                    {review.rating}.0
                  </span>
                </td>
                <td><code>{review.version || "—"}</code></td>
                <td>{review.date.slice(0, 10)}</td>
                <td className="review-copy">
                  <strong>{review.title || "（无标题）"}</strong>
                  <p>{review.body}</p>
                  <small>{review.author || "匿名用户"} · US</small>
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
        aria-label="来源评论证据"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <div>
            <span className={`evidence-kind evidence-${selection.tone}`}>
              {selection.tone === "conflict" ? "矛盾证据" : "来源证据"}
            </span>
            <h2>{selection.title}</h2>
            <p>{selection.subtitle}</p>
          </div>
          <button onClick={onClose} aria-label="关闭证据抽屉">×</button>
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
                <span className={`rating rating-${review.rating}`}>
                  {review.rating}.0
                </span>
              </header>
              <h3>{review.title || "（无标题）"}</h3>
              <blockquote>{review.body}</blockquote>
              <footer>
                <span>{review.author || "匿名用户"}</span>
                <span>v{review.version || "未知"} · {review.date.slice(0, 10)}</span>
              </footer>
            </article>
          ))}
          {!evidence.length && (
            <Empty
              title="没有匹配到有效评论"
              detail="这些引用已被验证器标记；它们不会继续支撑下游结论。"
            />
          )}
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
  if (tab === "roadmap" || tab === "prd")
    return result.artifacts?.requirements.length ?? 0;
  if (tab === "tests") return result.artifacts?.testCases.length ?? 0;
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

export function Workbench() {
  const [appUrl, setAppUrl] = useState(EXAMPLE_URL);
  const [goal, setGoal] = useState(EXAMPLE_GOAL);
  const [pages, setPages] = useState(2);
  const [imported, setImported] = useState<unknown[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<RunResult | null>(null);
  const [active, setActive] = useState<ArtifactTab>("overview");
  const [running, setRunning] = useState(false);
  const [progressIndex, setProgressIndex] = useState(0);
  const [error, setError] = useState("");
  const [evidence, setEvidence] = useState<EvidenceSelection | null>(null);

  useEffect(() => {
    if (!running) {
      setProgressIndex(0);
      return;
    }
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

  async function loadFile(file?: File) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = file.name.toLowerCase().endsWith(".json")
        ? JSON.parse(text)
        : parseCsv(text);
      const rows = Array.isArray(parsed) ? parsed : parsed.reviews;
      if (!Array.isArray(rows) || !rows.length)
        throw new Error("文件中没有评论数组。");
      setImported(rows);
      setFileName(`${file.name} · ${rows.length} 行`);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法解析文件。");
    }
  }

  async function loadSample() {
    setRunning(true);
    setError("");
    try {
      const response = await fetch("/sample-analysis.json");
      if (!response.ok) throw new Error("离线样例不可用。");
      setResult(await response.json());
      setActive("overview");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法加载样例。");
    } finally {
      setRunning(false);
    }
  }

  async function run() {
    setRunning(true);
    setResult(null);
    setError("");
    setActive("overview");
    try {
      const response = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appUrl,
          goal,
          maxPages: pages,
          importedReviews: imported,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "运行失败。");
      setResult(payload);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "运行失败。");
    } finally {
      setRunning(false);
    }
  }

  function download() {
    if (!result) return;
    const href = URL.createObjectURL(
      new Blob([JSON.stringify(result, null, 2)], {
        type: "application/json",
      }),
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
        <div className="brand">
          <span className="brand-mark">R</span>
          <span>
            <strong>Review Intelligence</strong>
            <small>Evidence-to-Roadmap Platform</small>
          </span>
        </div>
        <div className="header-context">
          <span className="environment"><i /> Local workspace</span>
          <span className="storefront">US STOREFRONT</span>
          <span className="avatar">BA</span>
        </div>
      </header>

      <div className="app-body">
        <aside className="command-sidebar">
          <div className="sidebar-heading">
            <span>分析任务</span>
            <StatusBadge status={running ? "warning" : "completed"}>
              {running ? "执行中" : "就绪"}
            </StatusBadge>
          </div>

          <section className="form-section">
            <div className="form-section-title">
              <span>01</span>
              <div><b>数据源</b><small>链接或导入文件</small></div>
            </div>
            <label className="field">
              <span>美国 App Store 链接</span>
              <input
                type="url"
                value={appUrl}
                onChange={(event) => setAppUrl(event.target.value)}
                disabled={Boolean(imported)}
              />
            </label>
            <label className="upload-field">
              <input
                type="file"
                accept=".json,.csv"
                onChange={(event) => loadFile(event.target.files?.[0])}
              />
              <span>⇧</span>
              <b>{fileName || "导入 JSON / CSV"}</b>
              <small>支持未见过的兼容数据集</small>
            </label>
            {imported && (
              <button
                className="text-button"
                onClick={() => {
                  setImported(null);
                  setFileName("");
                }}
              >
                移除导入文件
              </button>
            )}
          </section>

          <section className="form-section">
            <div className="form-section-title">
              <span>02</span>
              <div><b>分析约束</b><small>决定模型探索边界</small></div>
            </div>
            <label className="field">
              <span>目标与限制</span>
              <textarea
                rows={6}
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
              />
              <small>{goal.length} 字符 · 会随评论一起进入语义分析</small>
            </label>
            <label className="field">
              <span className="range-label">
                收集页数 <b>{pages}</b>
              </span>
              <input
                type="range"
                min="1"
                max="10"
                value={pages}
                onChange={(event) => setPages(Number(event.target.value))}
                disabled={Boolean(imported)}
              />
              <small>每页约 50 条，最高 10 页</small>
            </label>
          </section>

          <div className="sidebar-actions">
            <button className="primary-action" onClick={run} disabled={running}>
              <span>{running ? "分析运行中…" : "开始证据分析"}</span>
              <b>{running ? "···" : "→"}</b>
            </button>
            <button className="secondary-action" onClick={loadSample} disabled={running}>
              查看已验证样例
            </button>
            <p>密钥仅从服务器环境读取，不进入浏览器、导出文件或仓库。</p>
          </div>
        </aside>

        <section className="work-area">
          <header className="work-header">
            <div>
              <span className="overline">APP STORE / PRODUCT INTELLIGENCE</span>
              <h1>证据驱动的产品决策中心</h1>
              <p>
                让每个主题、发现、需求和测试都能回到真实用户评论，并显式暴露冲突、不确定性与数据边界。
              </p>
            </div>
            {result && (
              <div className="work-actions">
                <button onClick={download}>导出运行 JSON</button>
                <StatusBadge status={result.validation.passed ? "completed" : "warning"}>
                  {result.validation.passed ? "追溯通过" : "需要审阅"}
                </StatusBadge>
              </div>
            )}
          </header>

          {running && (
            <section className="live-run">
              <header>
                <div>
                  <span className="pulse" />
                  <b>正在执行真实分析管线</b>
                </div>
                <small>最终状态以后端运行日志为准</small>
              </header>
              <div className="live-stage-grid">
                {waitingStages.map(([label, detail], index) => (
                  <article
                    key={label}
                    className={
                      index < progressIndex
                        ? "done"
                        : index === progressIndex
                          ? "active"
                          : ""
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
              <div>
                <b>运行已停止</b>
                <p>{error}</p>
                <small>部分数据不会被伪装成完整结论。</small>
              </div>
            </section>
          )}

          {!running && !result && !error && (
            <section className="onboarding">
              <div className="onboarding-copy">
                <span className="onboarding-kicker">可复现 · 可审计 · 可追溯</span>
                <h2>从评论数据到产品计划，<br />不是一条“黑盒摘要”。</h2>
                <p>
                  输入任意有效美国区 App Store 链接或导入兼容数据集。系统会区分确定性事实与模型推断，并记录每一步验证和修订。
                </p>
                <button onClick={loadSample}>打开真实运行样例 →</button>
              </div>
              <div className="onboarding-flow">
                {[
                  ["01", "真实评论", "保留来源与原文"],
                  ["02", "动态主题", "无预设问题分类"],
                  ["03", "证据发现", "支持 / 冲突 / 不确定性"],
                  ["04", "版本与 PRD", "需求链接到发现"],
                  ["05", "测试与审计", "验证完整追溯链"],
                ].map(([number, title, detail]) => (
                  <article key={number}>
                    <span>{number}</span>
                    <div><b>{title}</b><small>{detail}</small></div>
                    <i>→</i>
                  </article>
                ))}
              </div>
            </section>
          )}

          {result && (
            <>
              <section className="run-meta">
                <div>
                  <span>RUN ID</span>
                  <code>{result.runId}</code>
                </div>
                <div>
                  <span>数据源</span>
                  <b>{result.source.kind === "import" ? "导入文件" : "Apple RSS · US"}</b>
                </div>
                <div>
                  <span>语义模型</span>
                  <b>{result.model.provider} · {result.model.model}</b>
                </div>
                <div>
                  <span>输出约束</span>
                  <b>{result.model.structuredOutput}</b>
                </div>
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
                <nav className="artifact-navigation" aria-label="分析交付物">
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
                            <i>{item.icon}</i>
                            <b>{item.label}</b>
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
                        title="运行概览"
                        description="确定性统计、模型解释与证据质量分层展示。"
                      />
                      <div className="metric-grid">
                        <article className="metric-card metric-primary">
                          <span>有效评论</span>
                          <b>{result.stats.total}</b>
                          <small>原始 {result.rawReviews.length} · 去重 {result.duplicateReviewIds.length}</small>
                        </article>
                        <article className="metric-card">
                          <span>平均评分</span>
                          <b>{result.stats.averageRating.toFixed(2)}</b>
                          <small>确定性统计</small>
                        </article>
                        <article className="metric-card">
                          <span>1–2 星占比</span>
                          <b>{lowShare}%</b>
                          <small>低评分信号</small>
                        </article>
                        <article className="metric-card">
                          <span>矛盾证据</span>
                          <b>{contradictionCount}</b>
                          <small>由模型识别，待人工复核</small>
                        </article>
                        <article className={`metric-card ${result.validation.passed ? "metric-success" : "metric-warning"}`}>
                          <span>追溯状态</span>
                          <b>{result.validation.passed ? "PASS" : "REVIEW"}</b>
                          <small>{result.validation.checks.length} 项验证</small>
                        </article>
                      </div>

                      <div className="overview-grid">
                        <article className="overview-card">
                          <header><div><span className="overline">DETERMINISTIC</span><h3>评分结构</h3></div><em>规则计算</em></header>
                          {[5, 4, 3, 2, 1].map((rating) => {
                            const count =
                              result.stats.ratingDistribution[String(rating)] ?? 0;
                            return (
                              <div className="rating-bar" key={rating}>
                                <span>{rating} 星</span>
                                <i><b style={{ width: `${result.stats.total ? (count / result.stats.total) * 100 : 0}%` }} /></i>
                                <strong>{count}</strong>
                              </div>
                            );
                          })}
                        </article>
                        <article className="overview-card">
                          <header><div><span className="overline">EVIDENCE HEALTH</span><h3>证据健康度</h3></div><em>验证器</em></header>
                          <div className="health-list">
                            {result.validation.checks.slice(0, 5).map((check) => (
                              <div key={check.name}>
                                <Dot status={check.status} />
                                <span><b>{check.name}</b><small>{check.detail}</small></span>
                              </div>
                            ))}
                          </div>
                        </article>
                        <article className="overview-card limitations-card">
                          <header><div><span className="overline">BOUNDARIES</span><h3>数据限制与解释边界</h3></div><em>必须披露</em></header>
                          <ul>
                            <li>公开 RSS 仅代表可取得的最近评论，不等同于全量用户总体。</li>
                            <li>用户描述是问题信号，不等同于已经复现的产品事实。</li>
                            {result.scope.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                            <li>{result.model.message}</li>
                          </ul>
                        </article>
                        <article className="overview-card method-card">
                          <header><div><span className="overline">METHOD</span><h3>规则与模型的职责边界</h3></div></header>
                          <div>
                            <span><b>确定性规则</b><p>收集、字段规范化、去重、统计、引用过滤、支持数复算与链路校验。</p></span>
                            <span><b>语言模型</b><p>动态主题发现、问题整合、不确定性表达、需求、PRD 与测试草拟。</p></span>
                          </div>
                        </article>
                      </div>
                    </section>
                  )}

                  {active === "raw" && (
                    <ReviewExplorer
                      reviews={result.rawReviews}
                      title="原始评论"
                      description="保持采集时的来源字段与用户原话，作为不可变证据入口。"
                    />
                  )}

                  {active === "cleaned" && (
                    <ReviewExplorer
                      reviews={result.cleanedReviews}
                      title="清洗后的结构化数据"
                      description={`规范化后保留 ${result.cleanedReviews.length} 条，移除 ${result.duplicateReviewIds.length} 条重复记录。`}
                    />
                  )}

                  {active === "themes" && (
                    <section>
                      <PanelHeader
                        eyebrow="MODEL-DRIVEN DISCOVERY"
                        title="动态主题分类"
                        description="主题由本次评论和分析目标动态产生；代码中没有应用专属问题词典。"
                        action={<StatusBadge status="completed">模型生成</StatusBadge>}
                      />
                      {result.artifacts ? (
                        <div className="theme-grid">
                          {result.artifacts.themes.map((theme, index) => (
                            <article className="theme-card" key={theme.id}>
                              <header>
                                <span className="theme-number">{String(index + 1).padStart(2, "0")}</span>
                                <code>{theme.id}</code>
                              </header>
                              <h3>{theme.label}</h3>
                              <p>{theme.summary}</p>
                              <footer>
                                <span><b>{theme.reviewIds.length}</b> 条关联评论</span>
                                <button onClick={() => openEvidence(theme.label, theme.summary, theme.reviewIds, "neutral")}>
                                  查看来源 →
                                </button>
                              </footer>
                            </article>
                          ))}
                        </div>
                      ) : <Empty title="动态主题尚未生成" />}
                    </section>
                  )}

                  {active === "findings" && (
                    <section>
                      <PanelHeader
                        eyebrow="EVIDENCE SYNTHESIS"
                        title="问题发现"
                        description="每项发现同时展示支持样本、反例、置信度和不确定性。"
                      />
                      {result.artifacts ? (
                        <div className="finding-list">
                          {result.artifacts.findings.map((finding) => (
                            <article className="finding-card" key={finding.id}>
                              <header>
                                <div><code>{finding.id}</code><StatusBadge status={finding.confidence}>{confidenceLabel(finding.confidence)}</StatusBadge></div>
                                <span>{finding.supportCount} SUPPORT / {finding.contradictoryReviewIds.length} CONFLICT</span>
                              </header>
                              <h3>{finding.title}</h3>
                              <p className="finding-statement">{finding.statement}</p>
                              <div className="evidence-summary">
                                <div>
                                  <span>证据充分性</span>
                                  <b>{finding.supportCount >= 5 ? "较充分" : finding.supportCount >= 3 ? "有限" : "不足"}</b>
                                  <small>基于本次有效引用数量的界面提示</small>
                                </div>
                                <div>
                                  <span>关键不确定性</span>
                                  <p>{finding.uncertainty}</p>
                                </div>
                              </div>
                              <footer>
                                <button onClick={() => openEvidence(finding.title, finding.statement, finding.evidenceReviewIds)}>
                                  查看 {finding.evidenceReviewIds.length} 条支持证据
                                </button>
                                <button
                                  className={finding.contradictoryReviewIds.length ? "conflict-button" : ""}
                                  disabled={!finding.contradictoryReviewIds.length}
                                  onClick={() => openEvidence(finding.title, "与该发现方向相反或不一致的评论。", finding.contradictoryReviewIds, "conflict")}
                                >
                                  {finding.contradictoryReviewIds.length
                                    ? `查看 ${finding.contradictoryReviewIds.length} 条矛盾证据`
                                    : "未发现矛盾证据"}
                                </button>
                              </footer>
                            </article>
                          ))}
                        </div>
                      ) : <Empty title="问题发现尚未生成" />}
                    </section>
                  )}

                  {active === "roadmap" && (
                    <section>
                      <PanelHeader
                        eyebrow="RELEASE PLANNING"
                        title="版本路线图"
                        description="按模型建议的发布范围拆分需求；每个需求必须先链接到有效发现。"
                      />
                      {result.artifacts ? (
                        <div className="release-board">
                          {[...new Set(result.artifacts.requirements.map((item) => item.release))].map((release, releaseIndex) => (
                            <section className="release-column" key={release}>
                              <header>
                                <span>RELEASE {String(releaseIndex + 1).padStart(2, "0")}</span>
                                <h3>{release}</h3>
                                <small>{result.artifacts?.requirements.filter((item) => item.release === release).length} 项需求</small>
                              </header>
                              <div>
                                {result.artifacts?.requirements
                                  .filter((item) => item.release === release)
                                  .map((requirement) => (
                                    <article key={requirement.id}>
                                      <div><code>{requirement.id}</code><b className={`priority priority-${requirement.priority}`}>{requirement.priority}</b></div>
                                      <h4>{requirement.title}</h4>
                                      <p>{requirement.description}</p>
                                      <footer>
                                        <span>{requirement.findingIds.length} 发现</span>
                                        <span>{requirement.reviewIds.length} 评论</span>
                                        <span>{requirementTests(result, requirement).length} 测试</span>
                                      </footer>
                                    </article>
                                  ))}
                              </div>
                            </section>
                          ))}
                        </div>
                      ) : <Empty title="版本路线图尚未生成" />}
                    </section>
                  )}

                  {active === "prd" && (
                    <section>
                      <PanelHeader
                        eyebrow="PRODUCT REQUIREMENTS DOCUMENT"
                        title="PRD 草案"
                        description="问题定义、目标、非目标、风险与开放问题均来自本次证据分析。"
                        action={<button className="outline-button" onClick={download}>导出 JSON</button>}
                      />
                      {result.artifacts ? (
                        <div className="prd-layout">
                          <article className="prd-document">
                            <div className="document-cover">
                              <span>DRAFT / {result.runId}</span>
                              <h2>{result.artifacts.prd.title}</h2>
                              <p>{result.artifacts.prd.problem}</p>
                            </div>
                            <section><h3>目标</h3><ul>{result.artifacts.prd.goals.map((item) => <li key={item}>{item}</li>)}</ul></section>
                            <section><h3>非目标</h3><ul>{result.artifacts.prd.nonGoals.map((item) => <li key={item}>{item}</li>)}</ul></section>
                            <section><h3>风险</h3><ul>{result.artifacts.prd.risks.map((item) => <li key={item}>{item}</li>)}</ul></section>
                            <section><h3>开放问题</h3><ul>{result.artifacts.prd.openQuestions.map((item) => <li key={item}>{item}</li>)}</ul></section>
                          </article>
                          <aside className="requirement-index">
                            <header><span>REQUIREMENT INDEX</span><b>{result.artifacts.requirements.length}</b></header>
                            {result.artifacts.requirements.map((requirement) => (
                              <article key={requirement.id}>
                                <div><code>{requirement.id}</code><b className={`priority priority-${requirement.priority}`}>{requirement.priority}</b></div>
                                <h3>{requirement.title}</h3>
                                <p>{requirement.description}</p>
                                <h4>验收标准</h4>
                                <ul>{requirement.acceptanceCriteria.map((item) => <li key={item}>{item}</li>)}</ul>
                                <button onClick={() => openEvidence(requirement.title, "该需求由以下用户评论证据推导。", requirement.reviewIds)}>
                                  查看来源评论 ({requirement.reviewIds.length})
                                </button>
                              </article>
                            ))}
                          </aside>
                        </div>
                      ) : <Empty title="PRD 草案尚未生成" />}
                    </section>
                  )}

                  {active === "tests" && (
                    <section>
                      <PanelHeader
                        eyebrow="QUALITY PLAN"
                        title="测试用例"
                        description="测试直接验证需求，并继承需求背后的来源评论。"
                      />
                      {result.artifacts ? (
                        <div className="data-table-wrap">
                          <table className="data-table test-table">
                            <thead><tr><th>用例</th><th>验证目标</th><th>执行步骤</th><th>预期结果</th><th>追溯</th></tr></thead>
                            <tbody>
                              {result.artifacts.testCases.map((test) => (
                                <tr key={test.id}>
                                  <td><code>{test.id}</code><StatusBadge status="neutral">{test.type}</StatusBadge></td>
                                  <td><strong>{test.title}</strong><small>{test.preconditions.join("；") || "无特殊前置条件"}</small></td>
                                  <td><ol>{test.steps.map((step) => <li key={step}>{step}</li>)}</ol></td>
                                  <td>{test.expectedResult}</td>
                                  <td>
                                    <div className="trace-chips">{test.requirementIds.map((id) => <code key={id}>{id}</code>)}</div>
                                    <button className="inline-button" onClick={() => openEvidence(test.title, "该测试通过需求继承以下来源评论。", test.reviewIds)}>
                                      {test.reviewIds.length} 条评论 →
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : <Empty title="测试用例尚未生成" />}
                    </section>
                  )}

                  {active === "trace" && (
                    <section>
                      <PanelHeader
                        eyebrow="END-TO-END TRACEABILITY"
                        title="追溯矩阵"
                        description="逐行核对评论、发现、需求和测试之间是否存在完整链路。"
                        action={<StatusBadge status={result.validation.passed ? "completed" : "warning"}>{result.validation.passed ? "完整" : "待修复"}</StatusBadge>}
                      />
                      {result.artifacts ? (
                        <>
                          <div className="trace-legend">
                            <span>用户评论</span><i>→</i><span>问题发现</span><i>→</i><span>产品需求</span><i>→</i><span>测试验证</span>
                          </div>
                          <div className="trace-matrix">
                            {result.artifacts.requirements.map((requirement) => {
                              const findings = result.artifacts?.findings.filter((finding) => requirement.findingIds.includes(finding.id)) ?? [];
                              const tests = requirementTests(result, requirement);
                              return (
                                <article key={requirement.id}>
                                  <div className="trace-source">
                                    <b>{requirement.reviewIds.length}</b>
                                    <span>评论证据</span>
                                    <button onClick={() => openEvidence(requirement.title, "本链路使用的源评论。", requirement.reviewIds)}>展开</button>
                                  </div>
                                  <i>→</i>
                                  <div className="trace-node">
                                    {findings.map((finding) => <code key={finding.id}>{finding.id}</code>)}
                                    <strong>{findings.map((finding) => finding.title).join(" / ")}</strong>
                                  </div>
                                  <i>→</i>
                                  <div className="trace-node trace-requirement">
                                    <code>{requirement.id}</code>
                                    <strong>{requirement.title}</strong>
                                  </div>
                                  <i>→</i>
                                  <div className="trace-node">
                                    {tests.map((test) => <code key={test.id}>{test.id}</code>)}
                                    <strong>{tests.length} 个测试覆盖</strong>
                                  </div>
                                </article>
                              );
                            })}
                          </div>
                        </>
                      ) : <Empty title="完整追溯链尚未形成" />}
                    </section>
                  )}

                  {active === "audit" && (
                    <section>
                      <PanelHeader
                        eyebrow="VALIDATION & REVISION"
                        title="验证与修订日志"
                        description="确定性验证器会删除无证据结论、纠正错误计数，并标记无法证明的假设。"
                      />
                      <div className="audit-grid">
                        <section className="check-list">
                          <header><span>VALIDATION CHECKS</span><b>{result.validation.checks.length}</b></header>
                          {result.validation.checks.map((check) => (
                            <article key={check.name}>
                              <Dot status={check.status} />
                              <div><h3>{check.name}</h3><p>{check.detail}</p></div>
                              <StatusBadge status={check.status}>{check.status}</StatusBadge>
                            </article>
                          ))}
                        </section>
                        <section className="revision-list">
                          <header><span>REVISION LOG</span><b>{result.validation.revisions?.length ?? 0}</b></header>
                          {(result.validation.revisions ?? []).map((revision) => (
                            <article key={revision.id}>
                              <code>{revision.id}</code>
                              <div><h3>{revision.action}</h3><p>{revision.detail}</p></div>
                              <span className={`revision-action revision-${revision.action}`}>{revision.artifact}</span>
                            </article>
                          ))}
                          {!(result.validation.revisions?.length) && (
                            <Empty title="该缓存尚无修订日志" detail="重新运行分析后会记录确定性修订动作。" />
                          )}
                        </section>
                      </div>
                    </section>
                  )}
                </div>
              </section>
            </>
          )}
        </section>
      </div>

      {evidence && result && (
        <EvidenceDrawer
          selection={evidence}
          reviews={result.cleanedReviews}
          onClose={() => setEvidence(null)}
        />
      )}
    </main>
  );
}
