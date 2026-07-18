"use client";

import { useMemo, useState } from "react";
import type { Review, RunResult } from "../lib/pipeline-types";

const EXAMPLE_URL =
  "https://apps.apple.com/us/app/workout-for-women-home-gym/id839285684";
const EXAMPLE_GOAL =
  "重点分析低评分评价中的订阅转化、付费墙透明度和锻炼可用性；关注最近版本，并明确冲突证据与数据限制。";

type Tab = "overview" | "raw" | "themes" | "findings" | "prd" | "tests" | "trace";
const tabs: Array<[Tab, string]> = [
  ["overview", "概览"],
  ["raw", "评论数据"],
  ["themes", "动态分类"],
  ["findings", "发现"],
  ["prd", "版本与 PRD"],
  ["tests", "测试用例"],
  ["trace", "可追溯验证"],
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
    Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])),
  );
}

function Dot({ status }: { status: string }) {
  return <i className={`dot dot-${status}`} aria-hidden="true" />;
}

function Empty({ title }: { title: string }) {
  return (
    <div className="empty">
      <span>◇</span>
      <h3>{title}</h3>
      <p>模型阶段尚未产出该内容。配置环境变量后重新运行；系统不会用占位结论冒充分析结果。</p>
    </div>
  );
}

function ReviewTable({ reviews }: { reviews: Review[] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>评论 ID</th><th>评分</th><th>版本</th><th>日期</th><th>原文</th></tr></thead>
        <tbody>
          {reviews.map((review) => (
            <tr key={review.reviewId}>
              <td className="mono">{review.reviewId.replace(/^\w+:/, "")}</td>
              <td><b className={`rating r${review.rating}`}>{review.rating}.0</b></td>
              <td className="mono">{review.version}</td>
              <td>{review.date.slice(0, 10)}</td>
              <td><strong>{review.title || "（无标题）"}</strong><p>{review.body}</p></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Workbench() {
  const [appUrl, setAppUrl] = useState(EXAMPLE_URL);
  const [goal, setGoal] = useState(EXAMPLE_GOAL);
  const [pages, setPages] = useState(2);
  const [imported, setImported] = useState<unknown[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<RunResult | null>(null);
  const [active, setActive] = useState<Tab>("overview");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");

  const lowShare = useMemo(() => {
    if (!result?.stats.total) return 0;
    const low = (result.stats.ratingDistribution["1"] ?? 0) +
      (result.stats.ratingDistribution["2"] ?? 0);
    return Math.round((low / result.stats.total) * 100);
  }, [result]);

  async function loadFile(file?: File) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = file.name.toLowerCase().endsWith(".json") ? JSON.parse(text) : parseCsv(text);
      const rows = Array.isArray(parsed) ? parsed : parsed.reviews;
      if (!Array.isArray(rows) || !rows.length) throw new Error("文件中没有评论数组。");
      setImported(rows);
      setFileName(`${file.name} · ${rows.length} 行`);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法解析文件。");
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
        body: JSON.stringify({ appUrl, goal, maxPages: pages, importedReviews: imported }),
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
    const href = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `${result.runId}.json`;
    anchor.click();
    URL.revokeObjectURL(href);
  }

  return (
    <main>
      <header className="topbar">
        <div className="brand"><b>R↗</b><span><strong>Review → Roadmap</strong><small>Evidence workbench</small></span></div>
        <div className="topmeta"><span><i /> 本地运行</span><code>US STOREFRONT</code></div>
      </header>

      <section className="hero">
        <div><p className="eyebrow">APP STORE INTELLIGENCE / 01</p><h1>从用户原话，到<br /><em>可验证的产品决策。</em></h1></div>
        <p>收集、清洗、动态主题发现、证据审计、版本规划、PRD 与测试设计。每个结论都能回到具体评论。</p>
      </section>

      <section className="workspace">
        <aside className="controls">
          <div className="section-title"><b>01</b><span><h2>定义分析任务</h2><p>链接或导入数据，二选一</p></span></div>
          <label><span>美国 App Store 链接</span><input type="url" value={appUrl} onChange={(e) => setAppUrl(e.target.value)} disabled={Boolean(imported)} /></label>
          <div className="or"><span>或</span></div>
          <label className="file">
            <input type="file" accept=".json,.csv" onChange={(e) => loadFile(e.target.files?.[0])} />
            <b>⇧</b><strong>{fileName || "导入 JSON / CSV 评论"}</strong><small>支持未见过的数据集；逐行验证</small>
          </label>
          {imported && <button className="link-button" onClick={() => { setImported(null); setFileName(""); }}>移除导入，改用链接</button>}
          <label><span>分析目标与限制</span><textarea rows={5} value={goal} onChange={(e) => setGoal(e.target.value)} /></label>
          <label><span>收集页数 <b>{pages}</b></span><input type="range" min="1" max="10" value={pages} onChange={(e) => setPages(Number(e.target.value))} disabled={Boolean(imported)} /><small>每页约 50 条；限制请求频率与模型成本</small></label>
          <button className="run" onClick={run} disabled={running}><span>{running ? "正在执行…" : "开始分析"}</span><b>{running ? "···" : "↗"}</b></button>
          <p className="privacy">API 密钥只从服务器环境读取，不会进入浏览器或仓库。</p>
        </aside>

        <section className="results">
          <div className="results-title"><span><p className="eyebrow">LIVE PIPELINE / 02</p><h2>执行与证据工作区</h2></span>{result && <button onClick={download}>导出 JSON ↓</button>}</div>
          {running && <div className="running"><div /><h3>正在执行真实数据管线</h3><p>范围 → 收集 → 清洗 → 模型分析 → 规划 → 验证</p></div>}
          {error && <div className="error" role="alert"><strong>运行停止</strong><p>{error}</p><small>系统不会把部分数据伪装成完整结果。</small></div>}
          {!running && !result && !error && <div className="welcome"><div><span>评论</span><span>发现</span><span>需求</span><span>测试</span></div><h3>等待一次可复现的分析运行</h3><p>左侧已填入示例链接和目标。点击“开始分析”即可验证真实美国区评论。</p></div>}

          {result && <>
            <div className="runstrip">
              <span><small>RUN</small><b className="mono">{result.runId}</b></span>
              <span><small>数据源</small><b>{result.source.kind === "import" ? "导入文件" : "Apple RSS · US"}</b></span>
              <span><small>模型</small><b>{result.model.provider} · {result.model.model}</b></span>
              <span><small>状态</small><b className={`model-${result.model.status}`}>{result.model.status === "completed" ? "已验证" : "受限"}</b></span>
            </div>
            <div className="stages">
              {result.stages.map((stage, index) => <article key={stage.id}><span>{String(index + 1).padStart(2, "0")}</span><Dot status={stage.status} /><div><b>{stage.label}</b><p>{stage.detail}</p></div></article>)}
            </div>
            <nav>{tabs.map(([id, name]) => <button key={id} className={active === id ? "active" : ""} onClick={() => setActive(id)}>{name}</button>)}</nav>

            <div className="artifact">
              {active === "overview" && <div className="overview">
                <article className="metric dark"><span>清洗后评论</span><b>{result.stats.total}</b><small>去除 {result.duplicateReviewIds.length} 条重复</small></article>
                <article className="metric"><span>平均评分</span><b>{result.stats.averageRating.toFixed(2)}</b><small>确定性统计</small></article>
                <article className="metric"><span>1–2 星占比</span><b>{lowShare}%</b><small>当前分析样本</small></article>
                <article className="metric coral"><span>追溯校验</span><b>{result.validation.passed ? "PASS" : "WAIT"}</b><small>{result.validation.checks.length} 项检查</small></article>
                <article className="wide"><header><span><p className="eyebrow">RATING DISTRIBUTION</p><h3>评分结构</h3></span><small>确定性</small></header>
                  {[5,4,3,2,1].map((rating) => { const count = result.stats.ratingDistribution[String(rating)] || 0; return <div className="bar" key={rating}><span>{rating}★</span><i><b style={{ width: `${result.stats.total ? count / result.stats.total * 100 : 0}%` }} /></i><strong>{count}</strong></div>; })}
                </article>
                <article className="wide"><header><span><p className="eyebrow">LIMITATIONS</p><h3>证据边界</h3></span></header><ul><li>公开 RSS 最多约 10 页最近评论。</li><li>用户陈述不等同于已复现的产品事实。</li>{result.scope.warnings.map((warning) => <li key={warning}>{warning}</li>)}<li>{result.model.message}</li></ul></article>
              </div>}
              {active === "raw" && <><div className="data-note"><b>原始 {result.rawReviews.length}</b><span>→</span><b>清洗后 {result.cleanedReviews.length}</b><span>→</span><b>重复 {result.duplicateReviewIds.length}</b></div><ReviewTable reviews={result.cleanedReviews} /></>}
              {active === "themes" && (result.artifacts ? <div className="cards">{result.artifacts.themes.map((theme) => <article key={theme.id}><code>{theme.id}</code><h3>{theme.label}</h3><p>{theme.summary}</p><small>{theme.reviewIds.length} 条关联评论</small></article>)}</div> : <Empty title="动态主题等待模型运行" />)}
              {active === "findings" && (result.artifacts ? <div className="findings">{result.artifacts.findings.map((finding) => <article key={finding.id}><header><code>{finding.id}</code><span className={`conf ${finding.confidence}`}>{finding.confidence} confidence</span></header><h3>{finding.title}</h3><p>{finding.statement}</p><div><b>{finding.supportCount} 条支持</b><span>{finding.contradictoryReviewIds.length} 条矛盾</span></div><small>不确定性：{finding.uncertainty}</small><code>{finding.evidenceReviewIds.slice(0, 4).join(" · ")}</code></article>)}</div> : <Empty title="发现等待模型运行" />)}
              {active === "prd" && (result.artifacts ? <div className="prd"><article><p className="eyebrow">PRODUCT REQUIREMENTS DOCUMENT</p><h2>{result.artifacts.prd.title}</h2><p>{result.artifacts.prd.problem}</p><h3>目标</h3><ul>{result.artifacts.prd.goals.map((x) => <li key={x}>{x}</li>)}</ul><h3>非目标</h3><ul>{result.artifacts.prd.nonGoals.map((x) => <li key={x}>{x}</li>)}</ul></article><div>{result.artifacts.requirements.map((req) => <article key={req.id}><header><code>{req.id}</code><b>{req.priority}</b><span>{req.release}</span></header><h3>{req.title}</h3><p>{req.description}</p><ul>{req.acceptanceCriteria.map((x) => <li key={x}>{x}</li>)}</ul><small>来源：{req.reviewIds.slice(0, 4).join(" · ")}</small></article>)}</div></div> : <Empty title="版本规划与 PRD 等待模型运行" />)}
              {active === "tests" && (result.artifacts ? <div className="table-wrap"><table><thead><tr><th>ID / 类型</th><th>测试目标</th><th>步骤</th><th>预期结果</th><th>追溯</th></tr></thead><tbody>{result.artifacts.testCases.map((test) => <tr key={test.id}><td><code>{test.id}</code><br />{test.type}</td><td><strong>{test.title}</strong></td><td><ol>{test.steps.map((x) => <li key={x}>{x}</li>)}</ol></td><td>{test.expectedResult}</td><td className="mono">{test.requirementIds.join(", ")}<br />{test.reviewIds.slice(0, 2).join(", ")}</td></tr>)}</tbody></table></div> : <Empty title="测试用例等待模型运行" />)}
              {active === "trace" && <div className="trace">{result.validation.checks.map((check) => <article key={check.name}><Dot status={check.status} /><span><h3>{check.name}</h3><p>{check.detail}</p></span></article>)}{result.artifacts ? <div><span>{result.cleanedReviews.length}<small>REVIEWS</small></span><b>→</b><span>{result.artifacts.findings.length}<small>FINDINGS</small></span><b>→</b><span>{result.artifacts.requirements.length}<small>REQUIREMENTS</small></span><b>→</b><span>{result.artifacts.testCases.length}<small>TESTS</small></span></div> : <Empty title="完整追溯链尚未形成" />}</div>}
            </div>
          </>}
        </section>
      </section>

      <footer><b>Review → Roadmap</b><p>规则处理负责事实；语言模型负责语义；验证器负责不让二者混在一起。</p><code>LOCAL-FIRST / EVIDENCE-FIRST</code></footer>
    </main>
  );
}
