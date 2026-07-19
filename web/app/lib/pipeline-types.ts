export type Review = {
  reviewId: string;
  author: string;
  rating: number;
  version: string;
  title: string;
  body: string;
  date: string;
  territory: string;
  sourceUrl: string;
};

export type Storefront = "us" | "cn";

export type AppSearchCandidate = {
  appId: string;
  appName: string;
  appUrl: string;
  sellerName: string;
  bundleId: string;
  primaryGenreName: string;
};

export type Theme = {
  id: string;
  label: string;
  summary: string;
  reviewIds: string[];
};

export type Finding = {
  id: string;
  title: string;
  statement: string;
  evidenceReviewIds: string[];
  contradictoryReviewIds: string[];
  supportCount: number;
  confidence: "low" | "medium" | "high";
  uncertainty: string;
};

export type Requirement = {
  id: string;
  title: string;
  description: string;
  userProblem: string;
  analysis: string;
  solution: string;
  inScope: string[];
  outOfScope: string[];
  priority: "P0" | "P1" | "P2";
  release: string;
  findingIds: string[];
  reviewIds: string[];
  acceptanceCriteria: string[];
};

export type TestCase = {
  id: string;
  title: string;
  type: "positive" | "negative" | "boundary" | "failure" | "accessibility" | "analytics";
  requirementIds: string[];
  reviewIds: string[];
  preconditions: string[];
  steps: string[];
  expectedResult: string;
};

export type AnalysisArtifacts = {
  themes: Theme[];
  findings: Finding[];
  requirements: Requirement[];
  prd: {
    title: string;
    problem: string;
    goals: string[];
    nonGoals: string[];
    risks: string[];
    openQuestions: string[];
  };
  testCases: TestCase[];
};

export type RunResult = {
  runId: string;
  source: {
    kind:
      | "app_store_rss"
      | "app_store_browser"
      | "app_store_page"
      | "import";
    appId: string | null;
    appName: string;
    storefront: Storefront;
    collectedAt: string;
    requestedReviewCount: number;
    requestedPages: number;
    completedPages: number;
    partial: boolean;
  };
  scope: {
    goal: string;
    reviewLimit: number;
    dateRange: {
      from: string;
      to: string;
    };
    warnings: string[];
  };
  rawReviews: Review[];
  cleanedReviews: Review[];
  duplicateReviewIds: string[];
  stats: {
    total: number;
    averageRating: number;
    ratingDistribution: Record<string, number>;
    versions: Array<{ version: string; count: number }>;
    dateRange: { from: string | null; to: string | null };
  };
  artifacts: AnalysisArtifacts | null;
  model: {
    provider: string;
    model: string;
    apiMode: "responses" | "chat_completions";
    baseUrl: string;
    structuredOutput: "json_schema" | "json_object" | "not_run";
    status: "completed" | "unavailable" | "failed";
    message: string;
  };
  validation: {
    passed: boolean;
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
  };
  stages: Array<{
    id: string;
    label: string;
    status: "completed" | "warning" | "failed";
    detail: string;
  }>;
};
