import { connection } from "next/server";

/**
 * Liveness check for uptime monitoring (docs/DEPLOYMENT_GUIDE.md). It answers as long as
 * the application process can serve a request: no database call, no secrets, no session.
 */
export async function GET(): Promise<Response> {
  // Without this the handler would be prerendered at build time and a dead server could
  // still appear alive behind a cache. `connection()` makes every request reach the process.
  await connection();
  return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
}
