import { NextResponse } from "next/server";
import { publicRuntimeConfig } from "../../lib/public-guard-config";

export const runtime = "nodejs";

export function GET() {
  return NextResponse.json(publicRuntimeConfig(), {
    headers: {
      "Cache-Control": "public, max-age=60",
    },
  });
}
