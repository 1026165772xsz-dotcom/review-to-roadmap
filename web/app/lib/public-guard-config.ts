const DAY_USD_TO_MICROUSD = 1_000_000;

export type PublicGuardConfig = {
  enabled: boolean;
  maxReviews: number;
  requestsPerIpHour: number;
  duplicateLockSeconds: number;
  modelTimeoutMs: number;
  modelMaxRetries: number;
  dailyBudgetMicrousd: number;
  estimatedRunCostMicrousd: number;
  inviteRequired: boolean;
  maxRequestBytes: number;
};

export class PublicGuardError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "PublicGuardError";
  }
}

function integerSetting(
  key: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const parsed = Number(process.env[key]);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.floor(parsed), minimum), maximum);
}

function usdSetting(key: string, fallback: number): number {
  const parsed = Number(process.env[key]);
  const value = Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
  return Math.round(value * DAY_USD_TO_MICROUSD);
}

export function getPublicGuardConfig(): PublicGuardConfig {
  return {
    enabled: process.env.PUBLIC_GUARDS_ENABLED === "true",
    maxReviews: integerSetting("PUBLIC_MAX_REVIEWS", 1000, 3, 1000),
    requestsPerIpHour: integerSetting(
      "PUBLIC_IP_REQUESTS_PER_HOUR",
      3,
      1,
      100,
    ),
    duplicateLockSeconds: integerSetting(
      "PUBLIC_DUPLICATE_LOCK_SECONDS",
      120,
      15,
      600,
    ),
    modelTimeoutMs: integerSetting("AI_TIMEOUT_MS", 45_000, 5_000, 120_000),
    modelMaxRetries: integerSetting("AI_MAX_RETRIES", 1, 0, 2),
    dailyBudgetMicrousd: usdSetting("DAILY_MODEL_BUDGET_USD", 2),
    estimatedRunCostMicrousd: usdSetting(
      "AI_ESTIMATED_COST_PER_RUN_USD",
      0.02,
    ),
    inviteRequired: Boolean(process.env.PUBLIC_INVITE_CODE_SHA256),
    maxRequestBytes: integerSetting(
      "PUBLIC_MAX_REQUEST_BYTES",
      5_000_000,
      100_000,
      10_000_000,
    ),
  };
}

export function publicRuntimeConfig() {
  const config = getPublicGuardConfig();
  return {
    maxReviews: config.maxReviews,
    requestsPerIpHour: config.requestsPerIpHour,
    inviteRequired: config.inviteRequired,
  };
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function enforceInvite(request: Request): Promise<void> {
  const expected = process.env.PUBLIC_INVITE_CODE_SHA256?.trim().toLowerCase();
  if (!expected) return;

  const supplied = request.headers.get("x-invite-code") || "";
  const actual = await sha256Hex(supplied);
  if (
    expected.length !== actual.length ||
    ![...expected].every(
      (character, index) => character.charCodeAt(0) === actual.charCodeAt(index),
    )
  ) {
    throw new PublicGuardError(
      "INVITE_REQUIRED",
      "公开测试当前需要有效邀请码。",
      401,
    );
  }
}
