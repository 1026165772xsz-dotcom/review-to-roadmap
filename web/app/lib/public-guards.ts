import { getD1 } from "../../db";
import {
  enforceInvite,
  getPublicGuardConfig,
  PublicGuardError,
  sha256Hex,
} from "./public-guard-config";

export {
  enforceInvite,
  getPublicGuardConfig,
  PublicGuardError,
  publicRuntimeConfig,
} from "./public-guard-config";

const HOUR_MS = 60 * 60 * 1000;

export type AnalysisGuardContext = {
  enabled: boolean;
  requestId: string;
  ipHash: string;
  fingerprint: string | null;
  day: string;
  startedAt: number;
};

function currentDay(now: number) {
  return new Date(now).toISOString().slice(0, 10);
}

function clientIp(request: Request): string {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

function logGuardEvent(
  event: string,
  detail: Record<string, unknown>,
  level: "info" | "error" = "info",
) {
  const payload = JSON.stringify({
    event,
    timestamp: new Date().toISOString(),
    ...detail,
  });
  if (level === "error") console.error(payload);
  else console.log(payload);
}

let schemaReady = false;

async function ensureGuardSchema() {
  if (schemaReady) return;
  const db = await getD1();
  await db.batch([
    db.prepare(
      `CREATE TABLE IF NOT EXISTS analysis_rate_limits (
        bucket_key TEXT PRIMARY KEY,
        window_start INTEGER NOT NULL,
        request_count INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS analysis_locks (
        fingerprint TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS daily_usage (
        day TEXT PRIMARY KEY,
        request_count INTEGER NOT NULL DEFAULT 0,
        model_calls INTEGER NOT NULL DEFAULT 0,
        model_failures INTEGER NOT NULL DEFAULT 0,
        reserved_cost_microusd INTEGER NOT NULL DEFAULT 0,
        error_count INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`,
    ),
    db.prepare(
      `CREATE TABLE IF NOT EXISTS error_events (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        stage TEXT NOT NULL,
        code TEXT NOT NULL,
        status INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )`,
    ),
    db.prepare(
      "CREATE INDEX IF NOT EXISTS error_events_created_at_idx ON error_events (created_at)",
    ),
  ]);
  schemaReady = true;
}

async function writeErrorEvent(
  requestId: string,
  day: string,
  stage: string,
  code: string,
  status: number,
) {
  const db = await getD1();
  const now = Date.now();
  await db.batch([
    db
      .prepare(
        `INSERT INTO daily_usage (
          day, request_count, model_calls, model_failures,
          reserved_cost_microusd, error_count, updated_at
        ) VALUES (?, 0, 0, 0, 0, 1, ?)
        ON CONFLICT(day) DO UPDATE SET
          error_count = error_count + 1,
          updated_at = excluded.updated_at`,
      )
      .bind(day, now),
    db
      .prepare(
        `INSERT INTO error_events (
          id, request_id, stage, code, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(crypto.randomUUID(), requestId, stage, code, status, now),
  ]);
}

export async function beginAnalysisGuard(
  request: Request,
  requestId: string,
  fingerprintSource: string,
): Promise<AnalysisGuardContext> {
  const config = getPublicGuardConfig();
  const startedAt = Date.now();
  const day = currentDay(startedAt);
  if (!config.enabled) {
    return {
      enabled: false,
      requestId,
      ipHash: "guards-disabled",
      fingerprint: null,
      day,
      startedAt,
    };
  }

  const hashSalt = process.env.RATE_LIMIT_HASH_SALT;
  if (!hashSalt) {
    throw new PublicGuardError(
      "GUARD_CONFIGURATION_ERROR",
      "公开测试保护配置不完整，请联系管理员。",
      503,
    );
  }

  try {
    await ensureGuardSchema();
  } catch {
    throw new PublicGuardError(
      "GUARD_STORAGE_UNAVAILABLE",
      "公开测试保护服务暂时不可用，请稍后再试。",
      503,
    );
  }
  const db = await getD1();
  const ipHash = await sha256Hex(`${hashSalt}:${clientIp(request)}`);
  const windowStart = Math.floor(startedAt / HOUR_MS) * HOUR_MS;
  const rate = await db
    .prepare(
      `INSERT INTO analysis_rate_limits (
        bucket_key, window_start, request_count, updated_at
      ) VALUES (?, ?, 1, ?)
      ON CONFLICT(bucket_key) DO UPDATE SET
        request_count = CASE
          WHEN window_start = excluded.window_start
          THEN request_count + 1 ELSE 1 END,
        window_start = excluded.window_start,
        updated_at = excluded.updated_at
      RETURNING request_count`,
    )
    .bind(`ip:${ipHash}`, windowStart, startedAt)
    .first<{ request_count: number }>();

  await db
    .prepare(
      `INSERT INTO daily_usage (
        day, request_count, model_calls, model_failures,
        reserved_cost_microusd, error_count, updated_at
      ) VALUES (?, 1, 0, 0, 0, 0, ?)
      ON CONFLICT(day) DO UPDATE SET
        request_count = request_count + 1,
        updated_at = excluded.updated_at`,
    )
    .bind(day, startedAt)
    .run();

  if ((rate?.request_count ?? 1) > config.requestsPerIpHour) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((windowStart + HOUR_MS - startedAt) / 1000),
    );
    await writeErrorEvent(requestId, day, "guard", "IP_RATE_LIMIT", 429);
    logGuardEvent("analysis_rejected", {
      requestId,
      code: "IP_RATE_LIMIT",
      retryAfterSeconds,
    });
    throw new PublicGuardError(
      "IP_RATE_LIMIT",
      `每个网络地址每小时最多分析 ${config.requestsPerIpHour} 次，请稍后再试。`,
      429,
      retryAfterSeconds,
    );
  }

  const fingerprint = await sha256Hex(`${ipHash}:${fingerprintSource}`);
  await db.batch([
    db.prepare("DELETE FROM analysis_locks WHERE expires_at <= ?").bind(startedAt),
    db
      .prepare("DELETE FROM analysis_rate_limits WHERE updated_at < ?")
      .bind(startedAt - 30 * 24 * HOUR_MS),
    db
      .prepare("DELETE FROM error_events WHERE created_at < ?")
      .bind(startedAt - 30 * 24 * HOUR_MS),
    db
      .prepare("DELETE FROM daily_usage WHERE updated_at < ?")
      .bind(startedAt - 90 * 24 * HOUR_MS),
  ]);
  const lock = await db
    .prepare(
      `INSERT OR IGNORE INTO analysis_locks (
        fingerprint, request_id, expires_at, created_at
      ) VALUES (?, ?, ?, ?)`,
    )
    .bind(
      fingerprint,
      requestId,
      startedAt + config.duplicateLockSeconds * 1000,
      startedAt,
    )
    .run();

  if ((lock.meta?.changes ?? 0) < 1) {
    await writeErrorEvent(requestId, day, "guard", "DUPLICATE_ANALYSIS", 409);
    logGuardEvent("analysis_rejected", {
      requestId,
      code: "DUPLICATE_ANALYSIS",
    });
    throw new PublicGuardError(
      "DUPLICATE_ANALYSIS",
      "相同分析任务正在运行，请等待当前任务完成。",
      409,
    );
  }

  logGuardEvent("analysis_started", {
    requestId,
    ipBucket: ipHash.slice(0, 12),
  });
  return {
    enabled: true,
    requestId,
    ipHash,
    fingerprint,
    day,
    startedAt,
  };
}

export async function reserveModelBudget(
  context: AnalysisGuardContext,
): Promise<void> {
  if (!context.enabled) return;
  const config = getPublicGuardConfig();
  if (
    config.estimatedRunCostMicrousd <= 0 ||
    config.estimatedRunCostMicrousd > config.dailyBudgetMicrousd
  ) {
    throw new PublicGuardError(
      "DAILY_MODEL_BUDGET",
      "今日公开测试的模型预算已用完，请明天再试。",
      429,
    );
  }
  const now = Date.now();
  const row = await (await getD1())
    .prepare(
      `INSERT INTO daily_usage (
        day, request_count, model_calls, model_failures,
        reserved_cost_microusd, error_count, updated_at
      ) VALUES (?, 0, 1, 0, ?, 0, ?)
      ON CONFLICT(day) DO UPDATE SET
        model_calls = model_calls + 1,
        reserved_cost_microusd =
          reserved_cost_microusd + excluded.reserved_cost_microusd,
        updated_at = excluded.updated_at
      WHERE reserved_cost_microusd + excluded.reserved_cost_microusd <= ?
      RETURNING reserved_cost_microusd`,
    )
    .bind(
      context.day,
      config.estimatedRunCostMicrousd,
      now,
      config.dailyBudgetMicrousd,
    )
    .first<{ reserved_cost_microusd: number }>();

  if (!row) {
    throw new PublicGuardError(
      "DAILY_MODEL_BUDGET",
      "今日公开测试的模型预算已用完，请明天再试。",
      429,
    );
  }
}

export async function recordModelFailure(
  context: AnalysisGuardContext | null,
  code: string,
) {
  if (!context?.enabled) return;
  const now = Date.now();
  await (await getD1())
    .prepare(
      `UPDATE daily_usage SET
        model_failures = model_failures + 1,
        updated_at = ?
      WHERE day = ?`,
    )
    .bind(now, context.day)
    .run();
  await writeErrorEvent(context.requestId, context.day, "model", code, 502);
}

export async function recordAnalysisError(
  context: AnalysisGuardContext | null,
  stage: string,
  code: string,
  status: number,
  fallbackRequestId?: string,
) {
  if (context?.enabled) {
    try {
      await writeErrorEvent(context.requestId, context.day, stage, code, status);
    } catch (loggingError) {
      console.error("Unable to persist public error metric", loggingError);
    }
  }
  logGuardEvent(
    "analysis_failed",
    {
      requestId: context?.requestId ?? fallbackRequestId ?? "unavailable",
      stage,
      code,
      status,
    },
    status >= 500 ? "error" : "info",
  );
}

export async function finishAnalysisGuard(
  context: AnalysisGuardContext | null,
  outcome: "completed" | "failed",
) {
  if (!context) return;
  if (context.enabled && context.fingerprint && outcome === "failed") {
    try {
      await (await getD1())
        .prepare(
          "DELETE FROM analysis_locks WHERE fingerprint = ? AND request_id = ?",
        )
        .bind(context.fingerprint, context.requestId)
        .run();
    } catch (error) {
      console.error("Unable to release failed analysis lock", error);
    }
  }
  logGuardEvent("analysis_finished", {
    requestId: context.requestId,
    outcome,
    durationMs: Date.now() - context.startedAt,
  });
}
