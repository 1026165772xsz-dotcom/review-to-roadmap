import type {
  AnalysisArtifacts,
  Finding,
  Requirement,
  Review,
  TestCase,
} from "./pipeline-types";

const MODEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["themes", "findings", "requirements", "prd", "testCases"],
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
            enum: ["positive", "negative", "boundary", "failure", "accessibility", "analytics"],
          },
          requirementIds: { type: "array", items: { type: "string" } },
          reviewIds: { type: "array", items: { type: "string" } },
          preconditions: { type: "array", items: { type: "string" } },
          steps: { type: "array", items: { type: "string" } },
          expectedResult: { type: "string" },
        },
      },
    },
  },
} as const;

const INSTRUCTIONS = `You are an evidence-first product analyst.
Discover themes dynamically from the supplied reviews and analysis goal. Do not use a
predefined app taxonomy. Separate observations from interpretation. Every finding must
cite supplied review IDs, include contradictory reviews when present, and state
uncertainty. Do not infer product behavior that reviews do not support. Build a staged
release plan, a concise PRD, and test cases that verify the linked requirements. Keep
IDs stable and use THM-, FND-, REQ-, and TC- prefixes. Return only the requested schema.`;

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
    process.env.AI_BASE_URL ||
    "https://api.openai.com/v1"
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
    throw new Error("AI_BASE_URL 必须是无账号、查询参数或片段的 HTTPS 地址（本机可用 HTTP）。");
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
    model:
      process.env.AI_MODEL ||
      process.env.OPENAI_MODEL ||
      "gpt-5.6-terra",
    baseUrl,
    apiMode,
  };
}

function responsesText(payload: any): string {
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

function chatCompletionText(payload: any): string {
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
): Promise<Response> {
  let response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  if (response.status === 429 || response.status >= 500) {
    await new Promise((resolve) => setTimeout(resolve, 800));
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
  }
  return response;
}

function reviewInput(goal: string, reviews: Review[]) {
  return {
    analysisGoal: goal,
    reviews: reviews.slice(0, 120).map((review) => ({
      reviewId: review.reviewId,
      rating: review.rating,
      version: review.version,
      date: review.date,
      title: review.title,
      body: review.body,
    })),
  };
}

export async function generateArtifacts(
  goal: string,
  reviews: Review[],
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
    });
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
  source: AnalysisArtifacts,
  reviews: Review[],
): {
  artifacts: AnalysisArtifacts;
  checks: Array<{
    name: string;
    status: "passed" | "failed" | "warning";
    detail: string;
  }>;
} {
  const reviewIds = new Set(reviews.map((review) => review.reviewId));
  const themes = source.themes.map((theme, index) => ({
    ...theme,
    id: `THM-${String(index + 1).padStart(3, "0")}`,
    reviewIds: [...new Set(theme.reviewIds.filter((id) => reviewIds.has(id)))],
  }));

  const findings: Finding[] = source.findings
    .map((finding, index) => {
      const evidenceReviewIds = [
        ...new Set(finding.evidenceReviewIds.filter((id) => reviewIds.has(id))),
      ];
      return {
        ...finding,
        id: `FND-${String(index + 1).padStart(3, "0")}`,
        evidenceReviewIds,
        contradictoryReviewIds: [
          ...new Set(
            finding.contradictoryReviewIds.filter(
              (id) => reviewIds.has(id) && !evidenceReviewIds.includes(id),
            ),
          ),
        ],
        supportCount: evidenceReviewIds.length,
      };
    })
    .filter((finding) => finding.evidenceReviewIds.length > 0);

  const findingIds = new Set(findings.map((finding) => finding.id));
  const requirements: Requirement[] = source.requirements
    .map((requirement, index) => {
      const linkedFindingIds = requirement.findingIds.filter((id) => findingIds.has(id));
      const linkedReviews = findings
        .filter((finding) => linkedFindingIds.includes(finding.id))
        .flatMap((finding) => finding.evidenceReviewIds);
      return {
        ...requirement,
        id: `REQ-${String(index + 1).padStart(3, "0")}`,
        findingIds: linkedFindingIds,
        reviewIds: [...new Set(linkedReviews)],
      };
    })
    .filter((requirement) => requirement.findingIds.length > 0);

  const requirementIds = new Set(requirements.map((requirement) => requirement.id));
  const testCases: TestCase[] = source.testCases
    .map((test, index) => {
      const linkedRequirementIds = test.requirementIds.filter((id) =>
        requirementIds.has(id),
      );
      const linkedReviews = requirements
        .filter((requirement) => linkedRequirementIds.includes(requirement.id))
        .flatMap((requirement) => requirement.reviewIds);
      return {
        ...test,
        id: `TC-${String(index + 1).padStart(3, "0")}`,
        requirementIds: linkedRequirementIds,
        reviewIds: [...new Set(linkedReviews)],
      };
    })
    .filter((test) => test.requirementIds.length > 0);

  const uncoveredRequirements = requirements.filter(
    (requirement) =>
      !testCases.some((test) => test.requirementIds.includes(requirement.id)),
  );
  const checks = [
    {
      name: "发现证据完整性",
      status: findings.length > 0 ? ("passed" as const) : ("failed" as const),
      detail: `${findings.length} 项发现保留了有效评论证据。`,
    },
    {
      name: "需求可追溯性",
      status:
        requirements.length > 0 ? ("passed" as const) : ("failed" as const),
      detail: `${requirements.length} 项需求链接到有效发现。`,
    },
    {
      name: "测试覆盖率",
      status:
        uncoveredRequirements.length === 0 ? ("passed" as const) : ("warning" as const),
      detail:
        uncoveredRequirements.length === 0
          ? "所有需求至少被一个测试用例覆盖。"
          : `${uncoveredRequirements.length} 项需求尚无测试覆盖。`,
    },
  ];

  return {
    artifacts: { ...source, themes, findings, requirements, testCases },
    checks,
  };
}
