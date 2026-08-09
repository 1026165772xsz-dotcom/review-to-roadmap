import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const analysisRateLimits = sqliteTable("analysis_rate_limits", {
  bucketKey: text("bucket_key").primaryKey(),
  windowStart: integer("window_start").notNull(),
  requestCount: integer("request_count").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

export const analysisLocks = sqliteTable("analysis_locks", {
  fingerprint: text("fingerprint").primaryKey(),
  requestId: text("request_id").notNull(),
  expiresAt: integer("expires_at").notNull(),
  createdAt: integer("created_at").notNull(),
});

export const dailyUsage = sqliteTable("daily_usage", {
  day: text("day").primaryKey(),
  requestCount: integer("request_count").notNull().default(0),
  modelCalls: integer("model_calls").notNull().default(0),
  modelFailures: integer("model_failures").notNull().default(0),
  reservedCostMicrousd: integer("reserved_cost_microusd").notNull().default(0),
  errorCount: integer("error_count").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

export const errorEvents = sqliteTable(
  "error_events",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id").notNull(),
    stage: text("stage").notNull(),
    code: text("code").notNull(),
    status: integer("status").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("error_events_created_at_idx").on(table.createdAt)],
);

export const analysisEvaluations = sqliteTable(
  "analysis_evaluations",
  {
    runId: text("run_id").primaryKey(),
    appName: text("app_name").notNull(),
    storefront: text("storefront").notNull(),
    modelProvider: text("model_provider").notNull(),
    modelName: text("model_name").notNull(),
    promptVersion: text("prompt_version").notNull(),
    rawCount: integer("raw_count").notNull(),
    cleanedCount: integer("cleaned_count").notNull(),
    duplicateCount: integer("duplicate_count").notNull(),
    irrelevantCount: integer("irrelevant_count").notNull(),
    uncertainCount: integer("uncertain_count").notNull(),
    findingCount: integer("finding_count").notNull(),
    requirementCount: integer("requirement_count").notNull(),
    testCount: integer("test_count").notNull(),
    evidenceGroundingRate: integer("evidence_grounding_rate").notNull(),
    requirementTraceRate: integer("requirement_trace_rate").notNull(),
    testCoverageRate: integer("test_coverage_rate").notNull(),
    validationPassed: integer("validation_passed", { mode: "boolean" }).notNull(),
    durationMs: integer("duration_ms").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [index("analysis_evaluations_created_at_idx").on(table.createdAt)],
);

export const artifactFeedback = sqliteTable(
  "artifact_feedback",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    artifactType: text("artifact_type").notNull(),
    artifactId: text("artifact_id").notNull(),
    decision: text("decision").notNull(),
    reasonCode: text("reason_code").notNull(),
    note: text("note").notNull().default(""),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("artifact_feedback_run_id_idx").on(table.runId),
    index("artifact_feedback_updated_at_idx").on(table.updatedAt),
  ],
);

export const followUpPlans = sqliteTable(
  "follow_up_plans",
  {
    id: text("id").primaryKey(),
    runId: text("run_id").notNull(),
    requirementId: text("requirement_id").notNull(),
    issueLabel: text("issue_label").notNull(),
    releaseLabel: text("release_label").notNull(),
    baselineFrom: text("baseline_from").notNull(),
    baselineTo: text("baseline_to").notNull(),
    followupFrom: text("followup_from").notNull(),
    followupTo: text("followup_to").notNull(),
    baselineMentions: integer("baseline_mentions").notNull().default(0),
    baselineTotal: integer("baseline_total").notNull().default(0),
    followupMentions: integer("followup_mentions").notNull().default(0),
    followupTotal: integer("followup_total").notNull().default(0),
    status: text("status").notNull(),
    notes: text("notes").notNull().default(""),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    index("follow_up_plans_run_id_idx").on(table.runId),
    index("follow_up_plans_updated_at_idx").on(table.updatedAt),
  ],
);
