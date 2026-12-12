"use server";

import { revalidatePath } from "next/cache";
import { agent } from "@/lib/agent";
import { requirePermission } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { setSetting } from "@/lib/settings";
import { isValidDomainHostname, writeIpPanelLockState } from "@/lib/ipPanelLock";
import {
  EFFECTIVE_HOST_KEY,
  IP_LOCK_SETTING_KEY,
  getEffectivePanelHost,
  getIpPanelAccessBlocked,
} from "@/lib/panelHostState";

export type StartResult =
  | { ok: true; taskId: string }
  | { ok: false; error: string };

export type CompleteResult = { ok: true } | { ok: false; error: string };
export type ToggleIpLockResult =
  | { ok: true; blocked: boolean }
  | { ok: false; error: string };

function validateHost(raw: string): string | null {
  if (raw === "") return null;
  if (/\s/.test(raw)) return "hostname must not contain whitespace";
  if (raw.length > 253) return "hostname too long";
  if (!raw.includes(".")) {
    return "hostname must contain a dot (e.g. panel.example.com)";
  }
  if (/^[0-9.]+$/.test(raw)) {
    return "hostname must not be an IP literal — Postfix needs a real name";
  }
  if (!/^[a-zA-Z0-9.-]+$/.test(raw)) {
    return "hostname contains invalid characters";
  }
  return null;
}

export type SetPanelHostOptions = {
  createParentZone?: boolean;
  issueSsl?: boolean;
};

/**
 * Start the panel-host setup task on the agent and return its task id. The
 * caller (PanelHostForm) streams progress via `/api/tasks/:id/stream` and
 * calls `completePanelHostSetupAction` after the task succeeds.
 */
export async function setPanelHostAction(
  value: string,
  opts: SetPanelHostOptions = {},
): Promise<StartResult> {
  const s = await requirePermission("settings");
  const trimmed = value.trim().toLowerCase();
  const err = validateHost(trimmed);
  if (err) {
    writeAudit({
      actorId: s.userId,
      action: "panel-host.set",
      target: trimmed || "(empty)",
      result: "error",
      message: err,
    });
    return { ok: false, error: err };
  }
  try {
    const r = await agent.system.setPanelHost(trimmed, opts);
    if (trimmed === "") {
      // Never leave Direct IP Lock active if reverting to IP-only mode.
      setSetting(EFFECTIVE_HOST_KEY, "");
      setSetting(IP_LOCK_SETTING_KEY, "false");
      writeIpPanelLockState({ blockDirectIp: false, panelHost: "" });
    } else {
      setSetting(EFFECTIVE_HOST_KEY, trimmed);
      const currentlyBlocked = getIpPanelAccessBlocked();
      writeIpPanelLockState({ blockDirectIp: currentlyBlocked, panelHost: trimmed });
    }
    writeAudit({
      actorId: s.userId,
      action: "panel-host.set",
      target: trimmed || "(empty)",
      result: "ok",
      message: `task ${r.task_id}`,
    });
    revalidatePath("/settings");
    revalidatePath("/setup");
    return { ok: true, taskId: r.task_id };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    writeAudit({
      actorId: s.userId,
      action: "panel-host.set",
      target: trimmed || "(empty)",
      result: "error",
      message: msg,
    });
    return { ok: false, error: msg };
  }
}

/**
 * Called by `PanelHostForm` once the agent task fires `Done(succeeded)`.
 * Backfills the panel SQLite `domains` table and syncs `panel.effective_host`.
 */
export async function completePanelHostSetupAction(
  host: string,
): Promise<CompleteResult> {
  const s = await requirePermission("settings");
  const trimmed = host.trim().toLowerCase();
  if (trimmed === "") {
    setSetting(EFFECTIVE_HOST_KEY, "");
    setSetting(IP_LOCK_SETTING_KEY, "false");
    writeIpPanelLockState({ blockDirectIp: false, panelHost: "" });
    revalidatePath("/settings");
    revalidatePath("/setup");
    return { ok: true };
  }
  try {
    setSetting(EFFECTIVE_HOST_KEY, trimmed);
    writeIpPanelLockState({
      blockDirectIp: getIpPanelAccessBlocked(),
      panelHost: trimmed,
    });

    const zones = await agent.dns.listZones().catch(() => []);
    const zoneSet = new Set(zones.map((z) => z.name));
    const labels = trimmed.split(".");
    let inserted = 0;
    const stmt = db().prepare(
      `INSERT OR IGNORE INTO domains (name) VALUES (?)`,
    );

    let parentZone: string | null = null;
    for (let i = 1; i < labels.length; i++) {
      const candidate = labels.slice(i).join(".");
      if (zoneSet.has(candidate)) {
        parentZone = candidate;
        break;
      }
    }
    if (parentZone) {
      const info = stmt.run(parentZone);
      if (info.changes > 0) inserted += 1;
    }

    if (!parentZone && zoneSet.has(trimmed)) {
      const info = stmt.run(trimmed);
      if (info.changes > 0) inserted += 1;
    }

    writeAudit({
      actorId: s.userId,
      action: "panel-host.complete",
      target: trimmed,
      result: "ok",
      message: `inserted ${inserted} domains row(s)`,
    });
    revalidatePath("/domains");
    revalidatePath("/settings");
    revalidatePath("/setup");
    return { ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    writeAudit({
      actorId: s.userId,
      action: "panel-host.complete",
      target: trimmed,
      result: "error",
      message: msg,
    });
    return { ok: false, error: msg };
  }
}

/**
 * Optional switch to close/block direct IP and IP:Port access to the panel
 * once a Host Panel Domain (e.g. `panel.domain.com`) has been set, or leave
 * it open if the operator prefers dual access.
 */
export async function toggleIpPanelAccessAction(
  block: boolean,
): Promise<ToggleIpLockResult> {
  const s = await requirePermission("settings");
  const effectiveHost = getEffectivePanelHost();

  if (block && !isValidDomainHostname(effectiveHost)) {
    return {
      ok: false,
      error:
        "Save a valid Host Panel Domain (e.g. panel.yourdomain.com) first before locking IP / IP:Port access.",
    };
  }

  const nextBlocked = Boolean(block);
  setSetting(IP_LOCK_SETTING_KEY, nextBlocked ? "true" : "false");
  writeIpPanelLockState({
    blockDirectIp: nextBlocked,
    panelHost: isValidDomainHostname(effectiveHost) ? effectiveHost : "",
  });

  writeAudit({
    actorId: s.userId,
    action: "panel.ip_lock.toggle",
    target: effectiveHost || "ip-only",
    result: "ok",
    message: nextBlocked
      ? "direct IP and IP:Port access locked (domain-only)"
      : "direct IP and IP:Port access kept open",
  });

  revalidatePath("/settings");
  revalidatePath("/setup");
  return { ok: true, blocked: nextBlocked };
}
