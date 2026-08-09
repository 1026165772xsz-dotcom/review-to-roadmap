import { NextResponse } from "next/server";
import { ensureEvaluationTables } from "../../lib/evaluation-store";

export const runtime = "nodejs";

function text(value: unknown, maxLength = 500) {
  return String(value ?? "").trim().slice(0, maxLength);
}

function integer(value: unknown) {
  const parsed = Math.floor(Number(value) || 0);
  return Math.max(parsed, 0);
}

export async function GET(request: Request) {
  try {
    const db = await ensureEvaluationTables();
    const url = new URL(request.url);
    const kind = url.searchParams.get("kind") || "summary";
    const runId = text(url.searchParams.get("runId"), 80);

    if (kind === "feedback") {
      const result = await db
        .prepare(
          `SELECT id, run_id AS runId, artifact_type AS artifactType,
            artifact_id AS artifactId, decision, reason_code AS reasonCode,
            note, created_at AS createdAt, updated_at AS updatedAt
          FROM artifact_feedback
          WHERE run_id = ?
          ORDER BY updated_at DESC`,
        )
        .bind(runId)
        .all();
      return NextResponse.json({ items: result.results ?? [] });
    }

    if (kind === "followups") {
      const query = runId
        ? db
            .prepare(
              `SELECT id, run_id AS runId, requirement_id AS requirementId,
                issue_label AS issueLabel, release_label AS releaseLabel,
                baseline_from AS baselineFrom, baseline_to AS baselineTo,
                followup_from AS followupFrom, followup_to AS followupTo,
                baseline_mentions AS baselineMentions, baseline_total AS baselineTotal,
                followup_mentions AS followupMentions, followup_total AS followupTotal,
                status, notes, created_at AS createdAt, updated_at AS updatedAt
              FROM follow_up_plans WHERE run_id = ? ORDER BY updated_at DESC`,
            )
            .bind(runId)
        : db.prepare(
            `SELECT id, run_id AS runId, requirement_id AS requirementId,
              issue_label AS issueLabel, release_label AS releaseLabel,
              baseline_from AS baselineFrom, baseline_to AS baselineTo,
              followup_from AS followupFrom, followup_to AS followupTo,
              baseline_mentions AS baselineMentions, baseline_total AS baselineTotal,
              followup_mentions AS followupMentions, followup_total AS followupTotal,
              status, notes, created_at AS createdAt, updated_at AS updatedAt
            FROM follow_up_plans ORDER BY updated_at DESC LIMIT 100`,
          );
      const result = await query.all();
      return NextResponse.json({ items: result.results ?? [] });
    }

    const result = await db
      .prepare(
        `SELECT run_id AS runId, app_name AS appName, storefront,
          model_provider AS modelProvider, model_name AS modelName,
          prompt_version AS promptVersion, raw_count AS rawCount,
          cleaned_count AS cleanedCount, duplicate_count AS duplicateCount,
          irrelevant_count AS irrelevantCount, uncertain_count AS uncertainCount,
          finding_count AS findingCount, requirement_count AS requirementCount,
          test_count AS testCount, evidence_grounding_rate AS evidenceGroundingRate,
          requirement_trace_rate AS requirementTraceRate,
          test_coverage_rate AS testCoverageRate,
          validation_passed AS validationPassed, duration_ms AS durationMs,
          created_at AS createdAt
        FROM analysis_evaluations ORDER BY created_at DESC LIMIT 100`,
      )
      .all();
    return NextResponse.json({ items: result.results ?? [] });
  } catch (cause) {
    return NextResponse.json(
      {
        error:
          cause instanceof Error
            ? cause.message
            : "无法读取本地评估数据。",
      },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const db = await ensureEvaluationTables();
    const input = (await request.json()) as Record<string, unknown>;
    const kind = text(input.kind, 30);
    const now = Date.now();

    if (kind === "feedback") {
      const runId = text(input.runId, 80);
      const artifactType = text(input.artifactType, 30);
      const artifactId = text(input.artifactId, 80);
      const decision = text(input.decision, 20);
      const reasonCode = text(input.reasonCode, 50);
      const note = text(input.note, 1000);
      if (
        !runId ||
        !artifactId ||
        !["finding", "requirement", "test"].includes(artifactType) ||
        !["accepted", "rejected", "edited"].includes(decision)
      ) {
        return NextResponse.json(
          { error: "人工审核字段不完整或取值无效。" },
          { status: 400 },
        );
      }
      const id = `${runId}:${artifactType}:${artifactId}`;
      await db
        .prepare(
          `INSERT INTO artifact_feedback (
            id, run_id, artifact_type, artifact_id, decision, reason_code,
            note, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            decision = excluded.decision,
            reason_code = excluded.reason_code,
            note = excluded.note,
            updated_at = excluded.updated_at`,
        )
        .bind(
          id,
          runId,
          artifactType,
          artifactId,
          decision,
          reasonCode || "none",
          note,
          now,
          now,
        )
        .run();
      return NextResponse.json({ ok: true, id });
    }

    if (kind === "followup") {
      const id = text(input.id, 100) || crypto.randomUUID();
      const runId = text(input.runId, 80);
      const requirementId = text(input.requirementId, 80);
      const issueLabel = text(input.issueLabel, 200);
      const releaseLabel = text(input.releaseLabel, 100);
      const baselineFrom = text(input.baselineFrom, 10);
      const baselineTo = text(input.baselineTo, 10);
      const followupFrom = text(input.followupFrom, 10);
      const followupTo = text(input.followupTo, 10);
      const status = text(input.status, 20) || "planned";
      if (
        !runId ||
        !requirementId ||
        !issueLabel ||
        !baselineFrom ||
        !baselineTo ||
        !followupFrom ||
        !followupTo ||
        !["planned", "collecting", "completed"].includes(status)
      ) {
        return NextResponse.json(
          { error: "回访计划缺少需求、问题口径或日期范围。" },
          { status: 400 },
        );
      }
      await db
        .prepare(
          `INSERT INTO follow_up_plans (
            id, run_id, requirement_id, issue_label, release_label,
            baseline_from, baseline_to, followup_from, followup_to,
            baseline_mentions, baseline_total, followup_mentions, followup_total,
            status, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            issue_label = excluded.issue_label,
            release_label = excluded.release_label,
            baseline_from = excluded.baseline_from,
            baseline_to = excluded.baseline_to,
            followup_from = excluded.followup_from,
            followup_to = excluded.followup_to,
            baseline_mentions = excluded.baseline_mentions,
            baseline_total = excluded.baseline_total,
            followup_mentions = excluded.followup_mentions,
            followup_total = excluded.followup_total,
            status = excluded.status,
            notes = excluded.notes,
            updated_at = excluded.updated_at`,
        )
        .bind(
          id,
          runId,
          requirementId,
          issueLabel,
          releaseLabel,
          baselineFrom,
          baselineTo,
          followupFrom,
          followupTo,
          integer(input.baselineMentions),
          integer(input.baselineTotal),
          integer(input.followupMentions),
          integer(input.followupTotal),
          status,
          text(input.notes, 1200),
          now,
          now,
        )
        .run();
      return NextResponse.json({ ok: true, id });
    }

    return NextResponse.json(
      { error: "不支持的评估记录类型。" },
      { status: 400 },
    );
  } catch (cause) {
    return NextResponse.json(
      {
        error:
          cause instanceof Error
            ? cause.message
            : "无法保存本地评估数据。",
      },
      { status: 500 },
    );
  }
}
