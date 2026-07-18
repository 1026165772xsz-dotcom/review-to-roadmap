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

function responseText(payload: any): string {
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

export async function generateArtifacts(
  goal: string,
  reviews: Review[],
): Promise<{ artifacts: AnalysisArtifacts; model: string }> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY_MISSING");

  const model = process.env.OPENAI_MODEL || "gpt-5.6-terra";
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      reasoning: { effort: "low" },
      instructions: INSTRUCTIONS,
      input: JSON.stringify({
        analysisGoal: goal,
        reviews: reviews.slice(0, 120).map((review) => ({
          reviewId: review.reviewId,
          rating: review.rating,
          version: review.version,
          date: review.date,
          title: review.title,
          body: review.body,
        })),
      }),
      text: {
        format: {
          type: "json_schema",
          name: "review_product_analysis",
          strict: true,
          schema: MODEL_SCHEMA,
        },
      },
    }),
    signal: AbortSignal.timeout(120_000),
  });

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`模型调用失败（${response.status}）：${detail.slice(0, 300)}`);
  }

  return {
    artifacts: JSON.parse(responseText(await response.json())) as AnalysisArtifacts,
    model,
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

