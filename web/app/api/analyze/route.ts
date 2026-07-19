import { NextResponse } from "next/server";
import {
  cleanReviews,
  collectStorefrontReviews,
  describeReviews,
  filterReviewsForScope,
  lookupAppName,
  normalizeImportedReviews,
  parseAppStoreLink,
  searchApps,
} from "../../lib/reviews";
import {
  generateArtifacts,
  getModelConfig,
  validateAndRepairArtifacts,
} from "../../lib/model";
import type { Review, RunResult, Storefront } from "../../lib/pipeline-types";
import {
  type AnalysisGuardContext,
  beginAnalysisGuard,
  enforceInvite,
  finishAnalysisGuard,
  getPublicGuardConfig,
  PublicGuardError,
  recordAnalysisError,
  recordModelFailure,
  reserveModelBudget,
} from "../../lib/public-guards";

export const runtime = "nodejs";

function importedDatasetName(value: unknown): string {
  const candidate = String(value || "")
    .replace(/\.(json|csv)$/i, "")
    .trim();
  return candidate || "导入评论数据集";
}

function dateOnly(date: Date) {
  return date.toISOString().slice(0, 10);
}

function validDate(value: unknown, fallback: string) {
  const candidate = String(value || "");
  return /^\d{4}-\d{2}-\d{2}$/.test(candidate) &&
    !Number.isNaN(Date.parse(`${candidate}T00:00:00.000Z`))
    ? candidate
    : fallback;
}

function inferImportedStorefront(rows: unknown[]): Storefront {
  const territories = rows
    .map((row) =>
      String(
        (row as Record<string, unknown>)?.territory ??
          (row as Record<string, unknown>)?.storefront ??
          "",
      )
        .trim()
        .toLowerCase(),
    )
    .filter(Boolean);
  return territories.some((value) =>
    ["cn", "chn", "china", "中国", "中国区"].includes(value),
  )
    ? "cn"
    : "us";
}

export async function POST(request: Request) {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();
  let guardContext: AnalysisGuardContext | null = null;
  let runOutcome: "completed" | "failed" = "failed";
  let failureStage = "request";
  try {
    const publicConfig = getPublicGuardConfig();
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > publicConfig.maxRequestBytes) {
      return NextResponse.json(
        {
          error: "请求数据过大，请减少导入评论数量后重试。",
          code: "REQUEST_TOO_LARGE",
          requestId,
        },
        { status: 413 },
      );
    }
    await enforceInvite(request);

    const input = (await request.json()) as {
      appUrl?: string;
      goal?: string;
      reviewLimit?: number;
      dateFrom?: string;
      dateTo?: string;
      importedReviews?: unknown[];
      datasetName?: string;
      resolvedAppId?: string;
      browserCollectedReviews?: unknown[];
      browserCollection?: {
        pages?: number;
        partial?: boolean;
        relayUsed?: boolean;
      };
      browserAppName?: string;
      browserCollectionError?: string;
    };
    const fingerprintSource = JSON.stringify(input);
    if (
      new TextEncoder().encode(fingerprintSource).byteLength >
      publicConfig.maxRequestBytes
    ) {
      return NextResponse.json(
        {
          error: "请求数据过大，请减少导入评论数量后重试。",
          code: "REQUEST_TOO_LARGE",
          requestId,
        },
        { status: 413 },
      );
    }
    failureStage = "scope";
    const goal = String(input.goal || "").trim();
    if (goal.length < 8) {
      return NextResponse.json(
        { error: "分析目标至少需要 8 个字符。" },
        { status: 400 },
      );
    }

    const today = new Date();
    const sevenDaysAgo = new Date(today);
    sevenDaysAgo.setUTCDate(today.getUTCDate() - 6);
    const dateTo = validDate(input.dateTo, dateOnly(today));
    const dateFrom = validDate(input.dateFrom, dateOnly(sevenDaysAgo));
    if (Date.parse(dateFrom) > Date.parse(dateTo)) {
      return NextResponse.json(
        { error: "开始日期不能晚于结束日期。" },
        { status: 400 },
      );
    }

    const reviewLimit = Math.min(
      Math.max(Math.floor(Number(input.reviewLimit) || 50), 1),
      publicConfig.maxReviews,
    );
    const pageCap = 10;
    const warnings: string[] = [];
    let appId: string | null = null;
    let appName = "";
    let rawReviews: Review[] = [];
    let completedPages = 0;
    let partial = false;
    let sourceKind: RunResult["source"]["kind"] = "app_store_rss";
    let storefront: Storefront = "us";

    if (Array.isArray(input.importedReviews) && input.importedReviews.length > 0) {
      guardContext = await beginAnalysisGuard(
        request,
        requestId,
        fingerprintSource,
      );
      failureStage = "import";
      sourceKind = "import";
      storefront = inferImportedStorefront(input.importedReviews);
      rawReviews = normalizeImportedReviews(input.importedReviews, storefront);
      appName = importedDatasetName(input.datasetName);
      warnings.push(
        "本次运行分析用户导入的数据，未重新向 App Store 发起采集请求；评论来源和商店区域以导入文件说明为准。",
      );
    } else {
      const reference = parseAppStoreLink(String(input.appUrl || ""));
      storefront = reference.storefront;
      if (reference.kind === "search") {
        const candidates = await searchApps(reference.searchTerm, storefront);
        if (!candidates.length) {
          return NextResponse.json(
            {
              error:
                `${storefront === "us" ? "美国区" : "中国区"}没有找到“${reference.searchTerm}”对应的应用。` +
                "请确认链接区域是否正确，或打开应用详情页后复制包含 /id数字 的链接。",
            },
            { status: 404 },
          );
        }
        const selected = input.resolvedAppId
          ? candidates.find(
              (candidate) => candidate.appId === String(input.resolvedAppId),
            )
          : candidates.length === 1
            ? candidates[0]
            : null;
        if (!selected) {
          return NextResponse.json(
            {
              code: "APP_SELECTION_REQUIRED",
              storefront,
              searchTerm: reference.searchTerm,
              candidates,
            },
            { status: 409 },
          );
        }
        appId = selected.appId;
        appName = selected.appName;
      } else {
        appId = reference.appId;
      }
      if (!appId) {
        throw new Error("未能确定具体应用 ID。");
      }

      guardContext = await beginAnalysisGuard(
        request,
        requestId,
        fingerprintSource,
      );
      failureStage = "collection";
      const browserReviews = Array.isArray(input.browserCollectedReviews)
        ? input.browserCollectedReviews
        : [];
      let resolvedName: string | null = null;
      if (browserReviews.length) {
        sourceKind = "app_store_browser";
        rawReviews = normalizeImportedReviews(browserReviews, storefront).map(
          (review) => ({
            ...review,
            reviewId: review.reviewId.replace(/^import:/, ""),
          }),
        );
        completedPages = Math.min(
          Math.max(Math.floor(Number(input.browserCollection?.pages) || 1), 1),
          pageCap,
        );
        partial = Boolean(input.browserCollection?.partial);
        resolvedName = String(input.browserAppName || "").trim() || null;
        warnings.push(
          "评论由当前浏览器直接从 Apple RSS 收集后提交给分析服务；这是为避免云端网络出口被 Apple 拒绝而启用的真实数据通道。",
        );
        if (input.browserCollection?.relayUsed) {
          warnings.push(
            "本次通过 AllOrigins 转发公开的 Apple RSS 地址；评论内容仍来自 Apple 官方 RSS。第三方转发服务的可用性属于本次数据限制，未向其发送分析目标、模型密钥或其他私密数据。",
          );
        }
      } else {
        try {
          const collected = await collectStorefrontReviews(appId, storefront, {
            reviewLimit,
            dateFrom,
            dateTo,
            maxPages: pageCap,
            appPageUrl:
              reference.kind === "detail"
                ? String(input.appUrl || "")
                : undefined,
          });
          rawReviews = collected.reviews;
          completedPages = collected.completedPages;
          partial = collected.partial;
          if (collected.pageFallbackUsed) {
            sourceKind = "app_store_page";
            appName = appName || collected.fallbackAppName || "";
            warnings.push(
              "Apple RSS 与公开中转在当前云端网络中均不可用，本次改用 Apple 官方 App Store 应用页面内的结构化评论数据。该备用来源可验证为 Apple 官方页面，但只展示有限评论、无法保证完整分页，且不提供评论对应的应用版本；报告已将版本标为 unknown，并按实际取得的数据量分析。",
            );
          }
          if (collected.relayUsed) {
            warnings.push(
              "Apple 拒绝了当前云端出口的 RSS 直连请求，本次通过 AllOrigins 转发公开的 Apple RSS 地址后完成收集；评论内容仍来自 Apple 官方 RSS。第三方转发服务的可用性属于本次数据限制，未向其发送分析目标、模型密钥或其他私密数据。",
            );
          }
        } catch (cause) {
          const serverMessage =
            cause instanceof Error ? cause.message : "云端 Apple 收集失败。";
          const browserMessage = String(input.browserCollectionError || "")
            .replace(/\s+/g, " ")
            .slice(0, 180);
          throw new Error(
            browserMessage
              ? `${serverMessage} 浏览器直连也未成功：${browserMessage}`
              : serverMessage,
          );
        }
        resolvedName = appName ? appName : await lookupAppName(appId, storefront);
      }
      appName = appName || resolvedName || "应用名称未获取";
      if (!resolvedName) {
        warnings.push("未能读取应用名称，报告保留 App ID 作为来源元数据。");
      }
      if (partial) {
        warnings.push("评论仅部分收集成功；结论必须结合该限制解读。");
      }
    }

    const cleaned = cleanReviews(rawReviews);
    const cleanedReviews = filterReviewsForScope(
      cleaned.cleanedReviews,
      dateFrom,
      dateTo,
      reviewLimit,
    );
    const duplicateReviewIds = cleaned.duplicateReviewIds;

    if (cleanedReviews.length < reviewLimit) {
      warnings.push(
        `所选日期范围内仅获得 ${cleanedReviews.length} 条有效评论，少于请求的 ${reviewLimit} 条；系统按实际可用数据分析。`,
      );
    }
    if (
      sourceKind !== "import" &&
      sourceKind !== "app_store_page" &&
      completedPages === pageCap &&
      cleanedReviews.length < reviewLimit
    ) {
      warnings.push(`已达到 ${pageCap} 页采集上限，未继续向 Apple 请求更多页面。`);
    }

    if (cleanedReviews.length < 3) {
      const regionalHint =
        storefront === "cn" && sourceKind !== "import"
          ? "当前网络路径下 Apple 中国区 RSS 可能未返回评论；可稍后重试，或导入来源明确的中国区 JSON/CSV 数据。"
          : "请调整日期范围、更换应用，或导入来源明确的 JSON/CSV 数据。";
      return NextResponse.json(
        {
          error: `日期范围 ${dateFrom} 至 ${dateTo} 内仅有 ${cleanedReviews.length} 条有效评论，少于生成分析所需的 3 条；未生成产品结论。${regionalHint}`,
        },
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
      failureStage = "budget";
      if (configured.apiKey) {
        await reserveModelBudget(guardContext);
      }
      failureStage = "model";
      const generated = await generateArtifacts(goal, cleanedReviews, requestId);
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
      modelMessage = "模型分析已完成，并通过确定性证据与关联校验。";
    } catch (error) {
      const message = error instanceof Error ? error.message : "未知模型错误";
      if (error instanceof PublicGuardError) throw error;
      if (message !== "AI_API_KEY_MISSING") {
        await recordModelFailure(
          guardContext,
          message.includes("超时") ? "MODEL_TIMEOUT" : "MODEL_FAILURE",
        );
      }
      modelStatus = message === "AI_API_KEY_MISSING" ? "unavailable" : "failed";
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
        appName,
        storefront,
        collectedAt: new Date().toISOString(),
        requestedReviewCount: reviewLimit,
        requestedPages: sourceKind === "import" ? 0 : pageCap,
        completedPages,
        partial,
      },
      scope: {
        goal,
        reviewLimit,
        dateRange: { from: dateFrom, to: dateTo },
        warnings,
      },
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
          detail: `${storefront === "us" ? "美国区" : "中国区"}；${dateFrom} 至 ${dateTo}；最多 ${reviewLimit} 条。`,
        },
        {
          id: "collect",
          label: "评论收集",
          status: partial ? "warning" : "completed",
          detail:
            sourceKind === "app_store_browser"
              ? `${rawReviews.length} 条原始评论；浏览器直连 Apple，完成 ${completedPages} 页。`
              : sourceKind === "app_store_page"
                ? `${rawReviews.length} 条原始评论；使用 Apple 官方应用页面备用来源，读取 ${completedPages} 个页面视图。`
              : `${rawReviews.length} 条原始评论；完成 ${completedPages} 页。`,
        },
        {
          id: "clean",
          label: "清洗与范围筛选",
          status: "completed",
          detail: `${cleanedReviews.length} 条进入分析，${duplicateReviewIds.length} 条重复被移除。`,
        },
        {
          id: "model",
          label: "动态语义分析",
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
          label: "关联验证",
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

    runOutcome = modelStatus === "failed" ? "failed" : "completed";
    return NextResponse.json(result, {
      headers: { "X-Request-Id": requestId },
    });
  } catch (error) {
    const status = error instanceof PublicGuardError ? error.status : 500;
    const code =
      error instanceof PublicGuardError
        ? error.code
        : error instanceof Error
          ? error.name || "ANALYSIS_FAILURE"
          : "ANALYSIS_FAILURE";
    await recordAnalysisError(
      guardContext,
      failureStage,
      code,
      status,
      requestId,
    );
    if (!(error instanceof PublicGuardError)) {
      console.error(
        "Analyze pipeline failed",
        error instanceof Error
          ? {
              requestId,
              stage: failureStage,
              name: error.name,
              message: error.message,
              stack: error.stack,
            }
          : { requestId, stage: failureStage, message: "Unknown pipeline error" },
      );
    }
    const headers: Record<string, string> = {
      "X-Request-Id": requestId,
    };
    if (
      error instanceof PublicGuardError &&
      error.retryAfterSeconds !== undefined
    ) {
      headers["Retry-After"] = String(error.retryAfterSeconds);
    }
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "运行失败。",
        code,
        requestId,
      },
      { status, headers },
    );
  } finally {
    await finishAnalysisGuard(guardContext, runOutcome);
  }
}
