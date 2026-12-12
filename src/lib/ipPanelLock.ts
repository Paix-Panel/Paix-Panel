import fs from "node:fs";
import path from "node:path";
import { isIP } from "node:net";

/**
 * Lightweight, edge/proxy-safe persistence for the Direct IP & IP:Port Lock
 * toggle (`panel.block_direct_ip_access`).
 *
 * Stored as a tiny JSON file alongside `panel.db` so `src/proxy.ts` can read
 * it synchronously on every incoming request without loading `better-sqlite3`
 * into the middleware bundle, while SQLite `settings` remains the authoritative
 * UI/audit source of truth.
 */
export type IpPanelLockState = {
  blockDirectIp: boolean;
  panelHost: string;
};

function resolveLockFilePath(): string {
  const dbPath =
    process.env.PANEL_DB_PATH ||
    (process.env.PREVIEW_MOCK_AGENT === "1" ||
    process.env.ALLOW_PREVIEW_IFRAME === "1" ||
    Boolean(process.env.APP_URL)
      ? "./.data/panel.db"
      : "/var/lib/vps-panel/panel.db");
  return path.join(path.dirname(dbPath), "ip-lock.json");
}

export function isValidDomainHostname(host: string): boolean {
  const trimmed = host.trim().toLowerCase();
  if (!trimmed || trimmed.length > 253) return false;
  if (isIP(trimmed) !== 0) return false;
  if (!trimmed.includes(".")) return false;
  return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(
    trimmed,
  );
}

/**
 * Extracts the bare host/IP from an HTTP `Host` header (handling optional
 * `:port` and bracketed IPv6 like `[2001:db8::1]:10000`).
 */
export function extractHostWithoutPort(rawHost: string | null): string {
  if (!rawHost) return "";
  const first = rawHost.split(",")[0]?.trim().toLowerCase() ?? "";
  if (!first) return "";
  if (first.startsWith("[")) {
    const endBracket = first.indexOf("]");
    if (endBracket > 0) {
      return first.slice(1, endBracket);
    }
  }
  const colonIdx = first.lastIndexOf(":");
  if (colonIdx > -1 && !first.slice(0, colonIdx).includes(":")) {
    return first.slice(0, colonIdx);
  }
  return first;
}

export function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

export function readIpPanelLockState(): IpPanelLockState {
  const envHost = (process.env.PANEL_HOST ?? "").trim().toLowerCase();
  try {
    const file = resolveLockFilePath();
    if (!fs.existsSync(file)) {
      return { blockDirectIp: false, panelHost: envHost };
    }
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw) as Partial<IpPanelLockState>;
    const fileHost =
      typeof parsed.panelHost === "string" ? parsed.panelHost.trim().toLowerCase() : "";
    const panelHost = isValidDomainHostname(fileHost) ? fileHost : envHost;
    return {
      blockDirectIp: Boolean(parsed.blockDirectIp) && isValidDomainHostname(panelHost),
      panelHost,
    };
  } catch {
    return { blockDirectIp: false, panelHost: envHost };
  }
}

export function writeIpPanelLockState(state: IpPanelLockState): void {
  const file = resolveLockFilePath();
  const normalizedHost = state.panelHost.trim().toLowerCase();
  const payload: IpPanelLockState = {
    blockDirectIp: Boolean(state.blockDirectIp) && isValidDomainHostname(normalizedHost),
    panelHost: normalizedHost,
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(payload), { encoding: "utf8", mode: 0o640 });
  } catch {
    // Best-effort sync; SQLite still records the preference.
  }
}
