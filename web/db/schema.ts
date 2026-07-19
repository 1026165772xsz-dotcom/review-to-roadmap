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
