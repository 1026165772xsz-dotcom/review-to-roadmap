import { NextResponse } from "next/server";
import {
  cleanReviews,
  collectUsReviews,
  describeReviews,
  extractAppId,
  normalizeImportedReviews,
} from "../../lib/reviews";
import {
  generateArtifacts,
  getModelConfig,
  validateAndRepairArtifacts,
} from "../../lib/model";
import type { Review, RunResult } from "../../lib/pipeline-types";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const startedAt = Date.now();
  try {
    const input = (await request.json()) as {
      appUrl?: string;
      goal?: string;
      maxPages?: number;
      importedReviews?: unknown[];
    };
    const goal = String(input.goal || "").trim();
    if (goal.length < 8) {
      return NextResponse.json(
        { error: "分析目标至少需要 8 个字符。" },
        { status: 400 },
      );
    }

    const requestedPages = Math.min(Math.max(Number(input.maxPages) || 2, 1), 10);
    const warnings: string[] = [];
    let appId: string | null = null;
    let rawReviews: Review[] = [];
    let completedPages = 0;
    let partial = false;
    let sourceKind: "app_store_rss" | "import" = "app_store_rss";

    if (Array.isArray(input.importedReviews) && input.importedReviews.length > 0) {
      sourceKind = "import";
      rawReviews = normalizeImportedReviews(input.importedReviews);
      completedPages = 0;
      warnings.push("本次运行使用导入数据，没有访问 App Store。");
    } else {
      const extracted = extractAppId(String(input.appUrl || ""));
      appId = extracted.appId;
      if (extracted.warning) warnings.push(extracted.warning);
      const collected = await collectUsReviews(appId, requestedPages);
      rawReviews = collected.reviews;
      completedPages = collected.completedPages;
      partial = collected.partial;
      if (partial) warnings.push("评论仅部分收集成功；结论必须结合该限制解读。");
    }

    const { cleanedReviews, duplicateReviewIds } = cleanReviews(rawReviews);
    if (cleanedReviews.length < 3) {
      return NextResponse.json(
        { error: "有效评论少于 3 条，证据不足，未生成产品结论。" },
        { status: 422 },
      );
    }

    let artifacts = null;
    let modelStatus: RunResult["model"]["status"] = "completed";
    let modelMessage = "";
    const configured = getModelConfig();
    let provider = configured.provider;
    let model = configured.model;
    let baseUrl = configured.baseUrl;
    let apiMode = configured.apiMode;
    let structuredOutput: RunResult["model"]["structuredOutput"] = "not_run";
    let checks: RunResult["validation"]["checks"] = [];
    let revisions: RunResult["validation"]["revisions"] = [];

    try {
      const generated = await generateArtifacts(goal, cleanedReviews);
      provider = generated.provider;
      model = generated.model;
      baseUrl = generated.baseUrl;
      apiMode = generated.apiMode;
      structuredOutput = generated.structuredOutput;
      const validated = validateAndRepairArtifacts(
        generated.artifacts,
        cleanedReviews,
      );
      artifacts = validated.artifacts;
      checks = validated.checks;
      revisions = validated.revisions;
      modelMessage = "结构化模型输出已通过确定性证据与链接校验。";
    } catch (error) {
      const message = error instanceof Error ? error.message : "未知模型错误";
      modelStatus =
        message === "AI_API_KEY_MISSING" ? "unavailable" : "failed";
      modelMessage =
        message === "AI_API_KEY_MISSING"
          ? "未配置 AI_API_KEY：已完成收集、清洗和统计，未伪造语义结论。"
          : message;
      checks = [
        {
          name: "模型驱动语义阶段",
          status: "warning",
          detail: modelMessage,
        },
      ];
      revisions = [
        {
          id: "REV-001",
          action: "flagged",
          artifact: "run",
          detail: "模型阶段未完成；语义交付物保持为空，未使用占位内容替代。",
        },
      ];
    }

    const result: RunResult = {
      runId: `RUN-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`,
      source: {
        kind: sourceKind,
        appId,
        storefront: "us",
        collectedAt: new Date().toISOString(),
        requestedPages,
        completedPages,
        partial,
      },
      scope: { goal, warnings },
      rawReviews,
      cleanedReviews,
      duplicateReviewIds,
      stats: describeReviews(cleanedReviews),
      artifacts,
      model: {
        provider,
        model,
        apiMode,
        baseUrl,
        structuredOutput,
        status: modelStatus,
        message: modelMessage,
      },
      validation: {
        passed:
          artifacts !== null &&
          checks.every((check) => check.status !== "failed"),
        checks,
        revisions,
      },
      stages: [
        {
          id: "scope",
          label: "范围确定",
          status: "completed",
          detail: `目标已记录；美国区；最多 ${requestedPages} 页。`,
        },
        {
          id: "collect",
          label: "评论收集",
          status: partial ? "warning" : "completed",
          detail: `${rawReviews.length} 条原始评论。`,
        },
        {
          id: "clean",
          label: "清洗去重",
          status: "completed",
          detail: `${cleanedReviews.length} 条保留，${duplicateReviewIds.length} 条重复。`,
        },
        {
          id: "model",
          label: "语义分析",
          status:
            modelStatus === "completed"
              ? "completed"
              : modelStatus === "failed"
                ? "failed"
                : "warning",
          detail: modelMessage,
        },
        {
          id: "validate",
          label: "可追溯验证",
          status: artifacts ? "completed" : "warning",
          detail: artifacts
            ? `${checks.length} 项校验完成。`
            : "等待可用模型后生成并验证交付物。",
        },
        {
          id: "duration",
          label: "运行完成",
          status: modelStatus === "failed" ? "warning" : "completed",
          detail: `${Date.now() - startedAt} ms`,
        },
      ],
    };

    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "运行失败。" },
      { status: 500 },
    );
  }
}
