import type {
  AnalysisArtifacts,
  Finding,
  Requirement,
  Review,
  ReviewRelevanceDecision,
  TestCase,
  VersionInsight,
} from "./pipeline-types";
import { getPublicGuardConfig } from "./public-guard-config";

const MODEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "themes",
    "findings",
    "requirements",
    "prd",
    "testCases",
    "versionInsights",
  ],
  properties: {
    themes: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "label", "summary", "reviewIds"],
        properties: {
          id: { type: "string" },
          label: { type: "string" },
          summary: { type: "string" },
          reviewIds: { type: "array", items: { type: "string" } },
        },
      },
    },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "title",
          "statement",
          "evidenceReviewIds",
          "contradictoryReviewIds",
          "supportCount",
          "confidence",
          "uncertainty",
        ],
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          statement: { type: "string" },
          evidenceReviewIds: { type: "array", items: { type: "string" } },
          contradictoryReviewIds: { type: "array", items: { type: "string" } },
          supportCount: { type: "integer" },
          confidence: { type: "string", enum: ["low", "medium", "high"] },
          uncertainty: { type: "string" },
        },
      },
    },
    requirements: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "title",
          "description",
          "userProblem",
          "analysis",
          "solution",
          "inScope",
          "outOfScope",
          "priority",
          "release",
          "findingIds",
          "reviewIds",
          "acceptanceCriteria",
        ],
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          description: { type: "string" },
          userProblem: { type: "string" },
          analysis: { type: "string" },
          solution: { type: "string" },
          inScope: { type: "array", items: { type: "string" } },
          outOfScope: { type: "array", items: { type: "string" } },
          priority: { type: "string", enum: ["P0", "P1", "P2"] },
          release: { type: "string" },
          findingIds: { type: "array", items: { type: "string" } },
          reviewIds: { type: "array", items: { type: "string" } },
          acceptanceCriteria: { type: "array", items: { type: "string" } },
        },
      },
    },
    prd: {
      type: "object",
      additionalProperties: false,
      required: ["title", "problem", "goals", "nonGoals", "risks", "openQuestions"],
      properties: {
        title: { type: "string" },
        problem: { type: "string" },
        goals: { type: "array", items: { type: "string" } },
        nonGoals: { type: "array", items: { type: "string" } },
        risks: { type: "array", items: { type: "string" } },
        openQuestions: { type: "array", items: { type: "string" } },
      },
    },
    testCases: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "id",
          "title",
          "type",
          "requirementIds",
          "reviewIds",
          "preconditions",
          "steps",
          "expectedResult",
        ],
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          type: {
            type: "string",
            enum: [
              "positive",
              "negative",
              "boundary",
              "failure",
              "accessibility",
              "analytics",
            ],
          },
          requirementIds: { type: "array", items: { type: "string" } },
          reviewIds: { type: "array", items: { type: "string" } },
          preconditions: { type: "array", items: { type: "string" } },
          steps: { type: "array", items: { type: "string" } },
          expectedResult: { type: "string" },
        },
      },
    },
    versionInsights: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "version",
          "summary",
          "reviewIds",
          "positiveReviewIds",
          "negativeReviewIds",
          "strengths",
          "weaknesses",
          "persistentIssues",
          "uncertainty",
        ],
        properties: {
          version: { type: "string" },
          summary: { type: "string" },
          reviewIds: { type: "array", items: { type: "string" } },
          positiveReviewIds: { type: "array", items: { type: "string" } },
          negativeReviewIds: { type: "array", items: { type: "string" } },
          strengths: { type: "array", items: { type: "string" } },
          weaknesses: { type: "array", items: { type: "string" } },
          persistentIssues: { type: "array", items: { type: "string" } },
          uncertainty: { type: "string" },
        },
      },
    },
  },
} as const;

const RELEVANCE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["decisions"],
  properties: {
    decisions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["reviewId", "status", "reason", "confidence"],
        properties: {
          reviewId: { type: "string" },
          status: {
            type: "string",
            enum: ["relevant", "uncertain", "irrelevant", "spam"],
          },
          reason: { type: "string" },
          confidence: { type: "number", minimum: 0, maximum: 1 },
        },
      },
    },
  },
} as const;

const RELEVANCE_INSTRUCTIONS = `你是应用商店评论数据清洗审核员。根据应用名称、分析目标和整批评论的共同语境，逐条判断评论是否与该应用相关。

分类标准：
- relevant：包含任何与应用功能、内容、价格、订阅、性能、客服、运营、体验或品牌有关的信息；短评、差评、情绪化表达、讽刺、评分与文本矛盾都不能仅因此删除。
- uncertain：上下文不足，无法可靠判断。必须保留给人工复核。
- irrelevant：内容明确谈论其他产品、社会话题或完全无关事项，且没有任何本应用反馈。
- spam：广告引流、联系方式刷屏、机械灌水或协调式推广，且没有可用的本应用反馈。

采用保守策略。只在证据明确时标记 irrelevant 或 spam；混合内容只要含有本应用反馈就标记 relevant。不得根据观点正负、评分高低或语言风格删除评论。reason 使用简体中文且说明判断依据。必须为每个输入 reviewId 返回且只返回一项判断。只返回符合 JSON Schema 的 JSON。`;

const INSTRUCTIONS = `你是一名以用户证据为基础的资深产品分析师。
请根据输入的评论和分析目标动态发现主题，不得使用预设的应用分类法、固定关键词映射或硬编码的问题清单。

输出语言要求：
- 除评论 ID、需求 ID、版本号、模型或产品专有名词，以及被引用的评论原文外，所有面向用户的内容必须使用简体中文。
- 主题名称、发现、矛盾与不确定性说明、PRD、需求分析、方案、范围、验收标准和测试用例必须为中文。

证据要求：
- 区分评论事实、统计结果和模型推断。
- 每项发现必须引用输入中真实存在的评论 ID，列出支持证据；发现相反反馈时列入 contradictoryReviewIds。
- supportCount 必须等于支持评论 ID 的数量。证据不足时降低置信度并明确说明不确定性，不得补造事实。
- 每项需求必须按“用户问题 → 需求分析 → 解决方案”组织，并分别说明范围内、范围外、优先级和版本。
- 每项需求必须关联发现和评论；每个测试用例必须关联需求和来源评论，并验证验收标准。
- 如范围过大，请拆分为多个可交付版本。
- 按评论中真实存在的 version 分组生成 versionInsights。总结各版本收到的正负反馈、做得好的地方、做得不好的地方，以及跨版本持续被诟病的问题；不得把评论推断写成官方更新说明。每条判断必须关联该版本的真实 reviewIds，并说明样本不足或版本缺失造成的不确定性。

ID 使用 THM-、FND-、REQ-、TC- 前缀。只返回符合给定 JSON Schema 的 JSON。`;

type ApiMode = "responses" | "chat_completions";
type StructuredOutput = "json_schema" | "json_object";

export type ModelConfig = {
  provider: string;
  apiKey: string | null;
  model: string;
  baseUrl: string;
  apiMode: ApiMode;
};

export function getModelConfig(): ModelConfig {
  const baseUrl = (
    process.env.AI_BASE_URL || "https://api.openai.com/v1"
  ).replace(/\/+$/, "");
  const parsed = new URL(baseUrl);
  const isLocal =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (
    (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      "AI_BASE_URL 必须是没有账号、查询参数或片段的 HTTPS 地址（本机可使用 HTTP）。",
    );
  }

  const apiMode = (process.env.AI_API_MODE ||
    (baseUrl === "https://api.openai.com/v1"
      ? "responses"
      : "chat_completions")) as ApiMode;
  if (!["responses", "chat_completions"].includes(apiMode)) {
    throw new Error("AI_API_MODE 只支持 responses 或 chat_completions。");
  }

  return {
    provider:
      process.env.AI_PROVIDER ||
      (baseUrl === "https://api.openai.com/v1" ? "openai" : "openai-compatible"),
    apiKey: process.env.AI_API_KEY || process.env.OPENAI_API_KEY || null,
    model: process.env.AI_MODEL || process.env.OPENAI_MODEL || "gpt-5.6-terra",
    baseUrl,
    apiMode,
  };
}

type ResponsesPayload = {
  output_text?: unknown;
  output?: Array<{
    content?: Array<{ type?: unknown; text?: unknown }>;
  }>;
};

type ChatCompletionsPayload = {
  choices?: Array<{
    message?: {
      content?: string | Array<{ text?: unknown }>;
    };
  }>;
};

function responsesText(payload: ResponsesPayload): string {
  if (typeof payload.output_text === "string") return payload.output_text;
  for (const item of payload.output ?? []) {
    for (const content of item.content ?? []) {
      if (content.type === "output_text" && typeof content.text === "string") {
        return content.text;
      }
    }
  }
  throw new Error("模型响应中没有结构化文本。");
}

function chatCompletionText(payload: ChatCompletionsPayload): string {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const text = content
      .map((item) => (typeof item?.text === "string" ? item.text : ""))
      .join("");
    if (text) return text;
  }
  throw new Error("模型响应中没有 Chat Completions 文本。");
}

function parseJsonArtifacts(text: string): AnalysisArtifacts {
  const unfenced = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const firstBrace = unfenced.indexOf("{");
  const lastBrace = unfenced.lastIndexOf("}");
  const candidate =
    firstBrace >= 0 && lastBrace > firstBrace
      ? unfenced.slice(firstBrace, lastBrace + 1)
      : unfenced;
  return JSON.parse(candidate) as AnalysisArtifacts;
}

function normalizeArtifactsShape(input: unknown): {
  artifacts: AnalysisArtifacts;
  repairs: number;
} {
  let repairs = 0;
  const record = (value: unknown): Record<string, unknown> => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    repairs += 1;
    return {};
  };
  const array = (value: unknown): unknown[] => {
    if (Array.isArray(value)) return value;
    repairs += 1;
    return [];
  };
  const string = (value: unknown): string => {
    if (typeof value === "string") return value;
    repairs += 1;
    return "";
  };
  const strings = (value: unknown): string[] =>
    array(value)
      .filter((item) => {
        const valid = typeof item === "string";
        if (!valid) repairs += 1;
        return valid;
      })
      .map((item) => item as string);

  const root = record(input);
  const themes = array(root.themes).flatMap((value) => {
    const item = record(value);
    if (!Object.keys(item).length) return [];
    return [
      {
        id: string(item.id),
        label: string(item.label),
        summary: string(item.summary),
        reviewIds: strings(item.reviewIds),
      },
    ];
  });
  const findings = array(root.findings).flatMap((value) => {
    const item = record(value);
    if (!Object.keys(item).length) return [];
    const confidence = ["low", "medium", "high"].includes(
      String(item.confidence),
    )
      ? (item.confidence as Finding["confidence"])
      : "low";
    if (confidence !== item.confidence) repairs += 1;
    const supportCount = Number(item.supportCount);
    if (!Number.isInteger(supportCount) || supportCount < 0) repairs += 1;
    return [
      {
        id: string(item.id),
        title: string(item.title),
        statement: string(item.statement),
        evidenceReviewIds: strings(item.evidenceReviewIds),
        contradictoryReviewIds: strings(item.contradictoryReviewIds),
        supportCount:
          Number.isInteger(supportCount) && supportCount >= 0
            ? supportCount
            : 0,
        confidence,
        uncertainty:
          typeof item.uncertainty === "string"
            ? item.uncertainty
            : "模型未提供不确定性说明。",
      },
    ];
  });
  const requirements = array(root.requirements).flatMap((value) => {
    const item = record(value);
    if (!Object.keys(item).length) return [];
    const priority = ["P0", "P1", "P2"].includes(String(item.priority))
      ? (item.priority as Requirement["priority"])
      : "P2";
    if (priority !== item.priority) repairs += 1;
    return [
      {
        id: string(item.id),
        title: string(item.title),
        description: string(item.description),
        userProblem: string(item.userProblem),
        analysis: string(item.analysis),
        solution: string(item.solution),
        inScope: strings(item.inScope),
        outOfScope: strings(item.outOfScope),
        priority,
        release: string(item.release),
        findingIds: strings(item.findingIds),
        reviewIds: strings(item.reviewIds),
        acceptanceCriteria: strings(item.acceptanceCriteria),
      },
    ];
  });
  const testTypes: TestCase["type"][] = [
    "positive",
    "negative",
    "boundary",
    "failure",
    "accessibility",
    "analytics",
  ];
  const testCases = array(root.testCases).flatMap((value) => {
    const item = record(value);
    if (!Object.keys(item).length) return [];
    const type = testTypes.includes(item.type as TestCase["type"])
      ? (item.type as TestCase["type"])
      : "failure";
    if (type !== item.type) repairs += 1;
    return [
      {
        id: string(item.id),
        title: string(item.title),
        type,
        requirementIds: strings(item.requirementIds),
        reviewIds: strings(item.reviewIds),
        preconditions: strings(item.preconditions),
        steps: strings(item.steps),
        expectedResult: string(item.expectedResult),
      },
    ];
  });
  const versionInsights = array(root.versionInsights).flatMap((value) => {
    const item = record(value);
    if (!Object.keys(item).length) return [];
    return [
      {
        version: string(item.version),
        summary: string(item.summary),
        reviewIds: strings(item.reviewIds),
        positiveReviewIds: strings(item.positiveReviewIds),
        negativeReviewIds: strings(item.negativeReviewIds),
        strengths: strings(item.strengths),
        weaknesses: strings(item.weaknesses),
        persistentIssues: strings(item.persistentIssues),
        uncertainty: string(item.uncertainty),
      },
    ];
  });
  const prdSource = record(root.prd);

  return {
    artifacts: {
      themes,
      findings,
      requirements,
      prd: {
        title: string(prdSource.title),
        problem: string(prdSource.problem),
        goals: strings(prdSource.goals),
        nonGoals: strings(prdSource.nonGoals),
        risks: strings(prdSource.risks),
        openQuestions: strings(prdSource.openQuestions),
      },
      testCases,
      versionInsights,
    },
    repairs,
  };
}

function safeErrorDetail(detail: string, apiKey: string): string {
  return detail
    .replaceAll(apiKey, "[REDACTED]")
    .replace(/\b(?:sk|key)-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]")
    .slice(0, 500);
}

async function postModel(
  url: string,
  apiKey: string,
  body: unknown,
  requestId: string,
): Promise<Response> {
  const guardConfig = getPublicGuardConfig();
  const serializedBody = JSON.stringify(body);
  let lastFailure: unknown = null;

  for (let attempt = 0; attempt <= guardConfig.modelMaxRetries; attempt += 1) {
    let retryReason = "unknown";
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: serializedBody,
        signal: AbortSignal.timeout(guardConfig.modelTimeoutMs),
      });
      const retryable =
        response.status === 408 ||
        response.status === 429 ||
        response.status >= 500;
      if (!retryable || attempt === guardConfig.modelMaxRetries) {
        return response;
      }
      lastFailure = new Error(`HTTP ${response.status}`);
      retryReason = `HTTP_${response.status}`;
    } catch (error) {
      lastFailure = error;
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      retryReason = timedOut ? "timeout" : "network_error";
      if (attempt === guardConfig.modelMaxRetries) {
        throw new Error(
          timedOut
            ? `模型调用超时（单次上限 ${guardConfig.modelTimeoutMs} ms）。`
            : "模型网络请求失败，请稍后重试。",
        );
      }
    }

    const backoffMs = 600 * 2 ** attempt + Math.floor(Math.random() * 200);
    console.warn(
      JSON.stringify({
        event: "model_retry",
        timestamp: new Date().toISOString(),
        requestId,
        attempt: attempt + 1,
        nextAttempt: attempt + 2,
        maxAttempts: guardConfig.modelMaxRetries + 1,
        reason: retryReason,
        backoffMs,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, backoffMs));
  }

  throw new Error(
    lastFailure instanceof Error
      ? `模型调用失败：${lastFailure.message}`
      : "模型调用失败。",
  );
}

function reviewInput(goal: string, reviews: Review[]) {
  return {
    analysisGoal: goal,
    reviews: reviews.slice(0, 1000).map((review) => ({
      reviewId: review.reviewId,
      rating: review.rating,
      version: review.version,
      date: review.date,
      territory: review.territory,
      title: review.title,
      body: review.body,
    })),
  };
}

function relevanceInput(
  appName: string,
  goal: string,
  reviews: Review[],
) {
  return {
    appName,
    analysisGoal: goal,
    reviews: reviews.slice(0, 1000).map((review) => ({
      reviewId: review.reviewId,
      rating: review.rating,
      version: review.version,
      territory: review.territory,
      title: review.title,
      body: review.body,
    })),
  };
}

function normalizeRelevanceDecisions(
  input: unknown,
  reviews: Review[],
): ReviewRelevanceDecision[] {
  const source =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as { decisions?: unknown }).decisions
      : null;
  const items = Array.isArray(source) ? source : [];
  const validIds = new Set(reviews.map((review) => review.reviewId));
  const allowedStatuses = new Set([
    "relevant",
    "uncertain",
    "irrelevant",
    "spam",
  ]);
  const byId = new Map<string, ReviewRelevanceDecision>();

  for (const value of items) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const item = value as Record<string, unknown>;
    const reviewId = String(item.reviewId ?? "").trim();
    if (!validIds.has(reviewId) || byId.has(reviewId)) continue;
    const status = allowedStatuses.has(String(item.status))
      ? (String(item.status) as ReviewRelevanceDecision["status"])
      : "uncertain";
    const confidenceValue = Number(item.confidence);
    const confidence = Number.isFinite(confidenceValue)
      ? Math.min(Math.max(confidenceValue, 0), 1)
      : 0;
    byId.set(reviewId, {
      reviewId,
      status,
      reason:
        String(item.reason ?? "").trim() ||
        "模型未提供充分判断依据，保留给人工复核。",
      confidence,
      method: "model",
    });
  }

  return reviews.map(
    (review) =>
      byId.get(review.reviewId) ?? {
        reviewId: review.reviewId,
        status: "uncertain",
        reason: "模型未返回该评论的分类，已按保守策略保留。",
        confidence: 0,
        method: "model",
      },
  );
}

async function classifyReviewRelevanceBatch(
  appName: string,
  goal: string,
  reviews: Review[],
  requestId: string,
): Promise<ReviewRelevanceDecision[]> {
  const config = getModelConfig();
  if (!config.apiKey) throw new Error("AI_API_KEY_MISSING");
  const input = relevanceInput(appName, goal, reviews);

  if (config.apiMode === "responses") {
    const response = await postModel(
      `${config.baseUrl}/responses`,
      config.apiKey,
      {
        model: config.model,
        reasoning: { effort: "low" },
        instructions: RELEVANCE_INSTRUCTIONS,
        input: JSON.stringify(input),
        text: {
          format: {
            type: "json_schema",
            name: "review_relevance_screening",
            strict: true,
            schema: RELEVANCE_SCHEMA,
          },
        },
      },
      requestId,
    );
    if (!response.ok) {
      const detail = safeErrorDetail(await response.text(), config.apiKey);
      throw new Error(`评论相关性筛选失败（${response.status}）：${detail}`);
    }
    return normalizeRelevanceDecisions(
      JSON.parse(
        responsesText(await response.json())
          .trim()
          .replace(/^```(?:json)?\s*/i, "")
          .replace(/\s*```$/, ""),
      ),
      reviews,
    );
  }

  const messages = [
    { role: "system", content: RELEVANCE_INSTRUCTIONS },
    {
      role: "user",
      content: `${JSON.stringify(input)}\n\nJSON Schema:\n${JSON.stringify(RELEVANCE_SCHEMA)}`,
    },
  ];
  let response = await postModel(
    `${config.baseUrl}/chat/completions`,
    config.apiKey,
    {
      model: config.model,
      messages,
      temperature: 0,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "review_relevance_screening",
          strict: true,
          schema: RELEVANCE_SCHEMA,
        },
      },
    },
    requestId,
  );
  if (response.status === 400 || response.status === 422) {
    response = await postModel(
      `${config.baseUrl}/chat/completions`,
      config.apiKey,
      {
        model: config.model,
        messages,
        temperature: 0,
        response_format: { type: "json_object" },
      },
      requestId,
    );
  }
  if (!response.ok) {
    const detail = safeErrorDetail(await response.text(), config.apiKey);
    throw new Error(`评论相关性筛选失败（${response.status}）：${detail}`);
  }
  return normalizeRelevanceDecisions(
    JSON.parse(
      chatCompletionText(await response.json())
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, ""),
    ),
    reviews,
  );
}

export async function classifyReviewRelevance(
  appName: string,
  goal: string,
  reviews: Review[],
  requestId: string,
): Promise<ReviewRelevanceDecision[]> {
  const batchSize = 200;
  const decisions: ReviewRelevanceDecision[] = [];
  for (let offset = 0; offset < reviews.length; offset += batchSize) {
    decisions.push(
      ...(await classifyReviewRelevanceBatch(
        appName,
        goal,
        reviews.slice(offset, offset + batchSize),
        `${requestId}:relevance:${Math.floor(offset / batchSize) + 1}`,
      )),
    );
  }
  return decisions;
}

export async function generateArtifacts(
  goal: string,
  reviews: Review[],
  requestId: string,
): Promise<{
  artifacts: AnalysisArtifacts;
  provider: string;
  model: string;
  baseUrl: string;
  apiMode: ApiMode;
  structuredOutput: StructuredOutput;
}> {
  const config = getModelConfig();
  if (!config.apiKey) throw new Error("AI_API_KEY_MISSING");

  if (config.apiMode === "responses") {
    const response = await postModel(
      `${config.baseUrl}/responses`,
      config.apiKey,
      {
        model: config.model,
        reasoning: { effort: "low" },
        instructions: INSTRUCTIONS,
        input: JSON.stringify(reviewInput(goal, reviews)),
        text: {
          format: {
            type: "json_schema",
            name: "review_product_analysis",
            strict: true,
            schema: MODEL_SCHEMA,
          },
        },
      },
      requestId,
    );
    if (!response.ok) {
      const detail = safeErrorDetail(await response.text(), config.apiKey);
      throw new Error(`模型调用失败（${response.status}）：${detail}`);
    }
    return {
      artifacts: parseJsonArtifacts(responsesText(await response.json())),
      provider: config.provider,
      model: config.model,
      baseUrl: config.baseUrl,
      apiMode: config.apiMode,
      structuredOutput: "json_schema",
    };
  }

  const messages = [
    { role: "system", content: INSTRUCTIONS },
    {
      role: "user",
      content: `${JSON.stringify(reviewInput(goal, reviews))}\n\nJSON Schema:\n${JSON.stringify(MODEL_SCHEMA)}`,
    },
  ];
  let structuredOutput: StructuredOutput = "json_schema";
  let response = await postModel(
    `${config.baseUrl}/chat/completions`,
    config.apiKey,
    {
      model: config.model,
      messages,
      temperature: 0.2,
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "review_product_analysis",
          strict: true,
          schema: MODEL_SCHEMA,
        },
      },
      },
    requestId,
  );

  if (response.status === 400 || response.status === 422) {
    structuredOutput = "json_object";
    response = await postModel(
      `${config.baseUrl}/chat/completions`,
      config.apiKey,
      {
        model: config.model,
        messages,
        temperature: 0.2,
        response_format: { type: "json_object" },
      },
      requestId,
    );
  }
  if (!response.ok) {
    const detail = safeErrorDetail(await response.text(), config.apiKey);
    throw new Error(`模型调用失败（${response.status}）：${detail}`);
  }

  return {
    artifacts: parseJsonArtifacts(chatCompletionText(await response.json())),
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
    apiMode: config.apiMode,
    structuredOutput,
  };
}

export function validateAndRepairArtifacts(
  sourceInput: AnalysisArtifacts,
  reviews: Review[],
): {
  artifacts: AnalysisArtifacts;
  checks: Array<{
    name: string;
    status: "passed" | "failed" | "warning";
    detail: string;
  }>;
  revisions: Array<{
    id: string;
    action: "removed" | "corrected" | "retained" | "flagged";
    artifact: "theme" | "finding" | "requirement" | "test" | "run";
    detail: string;
  }>;
} {
  const normalized = normalizeArtifactsShape(sourceInput);
  const source = normalized.artifacts;
  const reviewIds = new Set(reviews.map((review) => review.reviewId));
  let invalidThemeLinks = 0;
  const themes = source.themes.map((theme, index) => ({
    ...theme,
    id: `THM-${String(index + 1).padStart(3, "0")}`,
    reviewIds: [
      ...new Set(
        theme.reviewIds.filter((id) => {
          const valid = reviewIds.has(id);
          if (!valid) invalidThemeLinks += 1;
          return valid;
        }),
      ),
    ],
  }));

  let invalidFindingLinks = 0;
  let correctedSupportCounts = 0;
  const findings: Finding[] = source.findings
    .map((finding, index) => {
      const evidenceReviewIds = [
        ...new Set(
          finding.evidenceReviewIds.filter((id) => {
            const valid = reviewIds.has(id);
            if (!valid) invalidFindingLinks += 1;
            return valid;
          }),
        ),
      ];
      const contradictoryReviewIds = [
        ...new Set(
          finding.contradictoryReviewIds.filter((id) => {
            const valid = reviewIds.has(id) && !evidenceReviewIds.includes(id);
            if (!valid) invalidFindingLinks += 1;
            return valid;
          }),
        ),
      ];
      if (finding.supportCount !== evidenceReviewIds.length) {
        correctedSupportCounts += 1;
      }
      return {
        ...finding,
        id: `FND-${String(index + 1).padStart(3, "0")}`,
        evidenceReviewIds,
        contradictoryReviewIds,
        supportCount: evidenceReviewIds.length,
      };
    })
    .filter((finding) => finding.evidenceReviewIds.length > 0);

  const findingIds = new Set(findings.map((finding) => finding.id));
  let invalidRequirementLinks = 0;
  const requirements: Requirement[] = source.requirements
    .map((requirement, index) => {
      const linkedFindingIds = requirement.findingIds.filter((id) => {
        const valid = findingIds.has(id);
        if (!valid) invalidRequirementLinks += 1;
        return valid;
      });
      const linkedReviews = findings
        .filter((finding) => linkedFindingIds.includes(finding.id))
        .flatMap((finding) => finding.evidenceReviewIds);
      return {
        ...requirement,
        id: `REQ-${String(index + 1).padStart(3, "0")}`,
        findingIds: [...new Set(linkedFindingIds)],
        reviewIds: [...new Set(linkedReviews)],
      };
    })
    .filter((requirement) => requirement.findingIds.length > 0);

  const requirementIds = new Set(requirements.map((requirement) => requirement.id));
  let invalidTestLinks = 0;
  const testCases: TestCase[] = source.testCases
    .map((test, index) => {
      const linkedRequirementIds = test.requirementIds.filter((id) => {
        const valid = requirementIds.has(id);
        if (!valid) invalidTestLinks += 1;
        return valid;
      });
      const linkedReviews = requirements
        .filter((requirement) => linkedRequirementIds.includes(requirement.id))
        .flatMap((requirement) => requirement.reviewIds);
      return {
        ...test,
        id: `TC-${String(index + 1).padStart(3, "0")}`,
        requirementIds: [...new Set(linkedRequirementIds)],
        reviewIds: [...new Set(linkedReviews)],
      };
    })
    .filter((test) => test.requirementIds.length > 0);

  const reviewById = new Map(reviews.map((review) => [review.reviewId, review]));
  const versionInsights: VersionInsight[] = source.versionInsights
    .map((insight) => {
      const idsForVersion = insight.reviewIds.filter((id) => {
        const review = reviewById.get(id);
        return Boolean(review && review.version === insight.version);
      });
      const validReviewIds = [...new Set(idsForVersion)];
      const subset = (ids: string[]) =>
        [...new Set(ids.filter((id) => validReviewIds.includes(id)))];
      return {
        ...insight,
        reviewIds: validReviewIds,
        positiveReviewIds: subset(insight.positiveReviewIds),
        negativeReviewIds: subset(insight.negativeReviewIds),
        uncertainty:
          insight.uncertainty.trim() ||
          "该版本分析仅基于所选时间范围内收集到的评论。",
      };
    })
    .filter((insight) => insight.version && insight.reviewIds.length > 0);

  const uncoveredRequirements = requirements.filter(
    (requirement) =>
      !testCases.some((test) => test.requirementIds.includes(requirement.id)),
  );
  const findingsWithContradictions = findings.filter(
    (finding) => finding.contradictoryReviewIds.length > 0,
  );
  const findingsWithUncertainty = findings.filter(
    (finding) => finding.uncertainty.trim().length > 0,
  );
  const removedFindings = source.findings.length - findings.length;
  const removedRequirements = source.requirements.length - requirements.length;
  const removedTests = source.testCases.length - testCases.length;

  const checks = [
    {
      name: "样本充分性",
      status: reviews.length >= 30 ? ("passed" as const) : ("warning" as const),
      detail:
        reviews.length >= 30
          ? `${reviews.length} 条有效评论满足本次探索性分析的最低样本提示线。`
          : `仅 ${reviews.length} 条有效评论；结论应视为方向性信号，而非稳定总体判断。`,
    },
    {
      name: "发现证据完整性",
      status: findings.length > 0 ? ("passed" as const) : ("failed" as const),
      detail: `${findings.length} 项发现保留了有效评论证据。`,
    },
    {
      name: "需求关联完整性",
      status: requirements.length > 0 ? ("passed" as const) : ("failed" as const),
      detail: `${requirements.length} 项需求已关联到有效发现和评论。`,
    },
    {
      name: "矛盾证据识别",
      status:
        findingsWithContradictions.length > 0
          ? ("passed" as const)
          : ("warning" as const),
      detail:
        findingsWithContradictions.length > 0
          ? `${findingsWithContradictions.length} 项发现记录了相互矛盾的用户反馈。`
          : "未识别到矛盾评论；这不等同于证据中不存在反例。",
    },
    {
      name: "不确定性声明",
      status:
        findingsWithUncertainty.length === findings.length
          ? ("passed" as const)
          : ("failed" as const),
      detail: `${findingsWithUncertainty.length}/${findings.length} 项发现包含不确定性说明。`,
    },
    {
      name: "测试覆盖率",
      status:
        uncoveredRequirements.length === 0
          ? ("passed" as const)
          : ("warning" as const),
      detail:
        uncoveredRequirements.length === 0
          ? "所有需求至少被一个测试用例覆盖。"
          : `${uncoveredRequirements.length} 项需求尚无测试覆盖。`,
    },
  ];

  const revisions = [
    {
      id: "REV-000",
      action:
        normalized.repairs > 0
          ? ("corrected" as const)
          : ("retained" as const),
      artifact: "run" as const,
      detail:
        normalized.repairs > 0
          ? `模型输出包含 ${normalized.repairs} 个空值或类型不符字段；已按严格结构修正，未补造产品结论。`
          : "模型输出字段类型符合运行时结构要求。",
    },
    {
      id: "REV-001",
      action:
        invalidThemeLinks + invalidFindingLinks > 0
          ? ("corrected" as const)
          : ("retained" as const),
      artifact: "finding" as const,
      detail:
        invalidThemeLinks + invalidFindingLinks > 0
          ? `删除 ${invalidThemeLinks + invalidFindingLinks} 个不存在或重复冲突的评论引用。`
          : "所有主题与发现引用的评论 ID 均存在于本次清洗样本。",
    },
    {
      id: "REV-002",
      action:
        correctedSupportCounts > 0
          ? ("corrected" as const)
          : ("retained" as const),
      artifact: "finding" as const,
      detail:
        correctedSupportCounts > 0
          ? `重新计算 ${correctedSupportCounts} 项发现的支持样本数。`
          : "模型声明的支持样本数与确定性复算一致。",
    },
    {
      id: "REV-003",
      action:
        removedFindings + removedRequirements + removedTests > 0
          ? ("removed" as const)
          : ("retained" as const),
      artifact: "run" as const,
      detail:
        removedFindings + removedRequirements + removedTests > 0
          ? `移除 ${removedFindings} 项无证据发现、${removedRequirements} 项无有效发现需求和 ${removedTests} 个无有效需求测试。`
          : "没有发现因证据关联断裂而需要删除的交付物。",
    },
    {
      id: "REV-004",
      action:
        invalidRequirementLinks + invalidTestLinks > 0
          ? ("corrected" as const)
          : ("retained" as const),
      artifact: "test" as const,
      detail:
        invalidRequirementLinks + invalidTestLinks > 0
          ? `修正 ${invalidRequirementLinks} 个需求关联与 ${invalidTestLinks} 个测试关联。`
          : "需求与测试关联有效，评论来源已从验证后的上游证据重新推导。",
    },
  ];

  return {
    artifacts: {
      ...source,
      themes,
      findings,
      requirements,
      testCases,
      versionInsights,
    },
    checks,
    revisions,
  };
}
