import "server-only";
import { headers } from "next/headers";
import { isIP } from "node:net";

function cleanIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return isIP(trimmed) !== 0 ? trimmed : null;
}

export async function getClientIp(): Promise<string> {
  const h = await headers();
  const realIp = cleanIp(h.get("x-real-ip"));
  if (realIp) return realIp;
  const xff = h.get("x-forwarded-for");
  if (xff) {
    for (const part of xff.split(",")) {
      const candidate = cleanIp(part);
      if (candidate) return candidate;
    }
  }
  return "0.0.0.0";
}
