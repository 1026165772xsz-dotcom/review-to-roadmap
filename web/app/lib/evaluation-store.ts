import { getD1 } from "../../db";
import type { RunResult } from "./pipeline-types";

export const PROMPT_VERSION = "review-planning-v2-relevance";

export type EvaluationSummary = {
  runId: string;
  appName: string;
  storefront: string;
  modelProvider: string;
  modelName: string;
  promptVersion: string;
  rawCount: number;
  cleanedCount: number;
  duplicateCount: number;
  irrelevantCount: number;
  uncertainCount: number;
  findingCount: number;
  requirementCount: number;
  testCount: number;
  evidenceGroundingRate: number;
  requirementTraceRate: number;
  testCoverageRate: number;
  validationPassed: boolean;
  durationMs: number;
  createdAt: number;
};

function percentage(valid: number, total: number) {
  if (total === 0) return 0;
  return Math.round((valid / total) * 100);
}

export function evaluateRun(result: RunResult): EvaluationSummary {
  const findings = result.artifacts?.findings ?? [];
  const requirements = result.artifacts?.requirements ?? [];
  const tests = result.artifacts?.testCases ?? [];
  const groundedFindings = findings.filter(
    (finding) =>
      finding.evidenceReviewIds.length > 0 &&
      finding.supportCount === finding.evidenceReviewIds.length,
  ).length;
  const tracedRequirements = requirements.filter(
    (requirement) =>
      requirement.findingIds.length > 0 && requirement.reviewIds.length > 0,
  ).length;
  const coveredRequirements = requirements.filter((requirement) =>
    tests.some((test) => test.requirementIds.includes(requirement.id)),
  ).length;
  const duration = result.stages.find((stage) => stage.id === "duration")?.detail;
  const durationMs = Number(String(duration ?? "0").match(/\d+/)?.[0] ?? 0);

  return {
    runId: result.runId,
    appName: result.source.appName,
    storefront: result.source.storefront,
    modelProvider: result.model.provider,
    modelName: result.model.model,
    promptVersion: PROMPT_VERSION,
    rawCount: result.rawReviews.length,
    cleanedCount: result.cleanedReviews.length,
    duplicateCount: result.duplicateReviewIds.length,
    irrelevantCount: result.relevanceScreening.excludedCount,
    uncertainCount: result.relevanceScreening.uncertainCount,
    findingCount: findings.length,
    requirementCount: requirements.length,
    testCount: tests.length,
    evidenceGroundingRate: percentage(groundedFindings, findings.length),
    requirementTraceRate: percentage(
      tracedRequirements,
      requirements.length,
    ),
    testCoverageRate: percentage(coveredRequirements, requirements.length),
    validationPassed: result.validation.passed,
    durationMs,
    createdAt: Date.parse(result.source.collectedAt) || Date.now(),
  };
}

export async function ensureEvaluationTables() {
  const db = await getD1();
  await db.batch([
    db
      .prepare(
        `CREATE TABLE IF NOT EXISTS analysis_evaluations (
          run_id TEXT PRIMARY KEY,
          app_name TEXT NOT NULL,
          storefront TEXT NOT NULL,
          model_provider TEXT NOT NULL,
          model_name TEXT NOT NULL,
          prompt_version TEXT NOT NULL,
          raw_count INTEGER NOT NULL,
          cleaned_count INTEGER NOT NULL,
          duplicate_count INTEGER NOT NULL,
          irrelevant_count INTEGER NOT NULL,
          uncertain_count INTEGER NOT NULL,
          finding_count INTEGER NOT NULL,
          requirement_count INTEGER NOT NULL,
          test_count INTEGER NOT NULL,
          evidence_grounding_rate INTEGER NOT NULL,
          requirement_trace_rate INTEGER NOT NULL,
          test_coverage_rate INTEGER NOT NULL,
          validation_passed INTEGER NOT NULL,
          duration_ms INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        )`,
      ),
    db
      .prepare(
        `CREATE TABLE IF NOT EXISTS artifact_feedback (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          artifact_type TEXT NOT NULL,
          artifact_id TEXT NOT NULL,
          decision TEXT NOT NULL,
          reason_code TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
      ),
    db
      .prepare(
        `CREATE TABLE IF NOT EXISTS follow_up_plans (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          requirement_id TEXT NOT NULL,
          issue_label TEXT NOT NULL,
          release_label TEXT NOT NULL,
          baseline_from TEXT NOT NULL,
          baseline_to TEXT NOT NULL,
          followup_from TEXT NOT NULL,
          followup_to TEXT NOT NULL,
          baseline_mentions INTEGER NOT NULL DEFAULT 0,
          baseline_total INTEGER NOT NULL DEFAULT 0,
          followup_mentions INTEGER NOT NULL DEFAULT 0,
          followup_total INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
      ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS artifact_feedback_run_id_idx ON artifact_feedback(run_id)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS follow_up_plans_run_id_idx ON follow_up_plans(run_id)",
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS analysis_evaluations_created_at_idx ON analysis_evaluations(created_at)",
    ),
  ]);
  return db;
}

export async function saveRunEvaluation(result: RunResult) {
  const db = await ensureEvaluationTables();
  const value = evaluateRun(result);
  await db
    .prepare(
      `INSERT INTO analysis_evaluations (
        run_id, app_name, storefront, model_provider, model_name, prompt_version,
        raw_count, cleaned_count, duplicate_count, irrelevant_count, uncertain_count,
        finding_count, requirement_count, test_count, evidence_grounding_rate,
        requirement_trace_rate, test_coverage_rate, validation_passed, duration_ms,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET
        app_name = excluded.app_name,
        model_provider = excluded.model_provider,
        model_name = excluded.model_name,
        prompt_version = excluded.prompt_version,
        raw_count = excluded.raw_count,
        cleaned_count = excluded.cleaned_count,
        duplicate_count = excluded.duplicate_count,
        irrelevant_count = excluded.irrelevant_count,
        uncertain_count = excluded.uncertain_count,
        finding_count = excluded.finding_count,
        requirement_count = excluded.requirement_count,
        test_count = excluded.test_count,
        evidence_grounding_rate = excluded.evidence_grounding_rate,
        requirement_trace_rate = excluded.requirement_trace_rate,
        test_coverage_rate = excluded.test_coverage_rate,
        validation_passed = excluded.validation_passed,
        duration_ms = excluded.duration_ms`,
    )
    .bind(
      value.runId,
      value.appName,
      value.storefront,
      value.modelProvider,
      value.modelName,
      value.promptVersion,
      value.rawCount,
      value.cleanedCount,
      value.duplicateCount,
      value.irrelevantCount,
      value.uncertainCount,
      value.findingCount,
      value.requirementCount,
      value.testCount,
      value.evidenceGroundingRate,
      value.requirementTraceRate,
      value.testCoverageRate,
      value.validationPassed ? 1 : 0,
      value.durationMs,
      value.createdAt,
    )
    .run();
  return value;
}
