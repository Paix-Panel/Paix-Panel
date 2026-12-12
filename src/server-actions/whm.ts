"use server";

import { revalidatePath } from "next/cache";
import { agent } from "@/lib/agent";
import { writeAudit } from "@/lib/audit";
import { isSuperAdmin, requireSession } from "@/lib/auth";
import { hashPassword } from "@/lib/crypto";
import { db } from "@/lib/db";
import { setSetting } from "@/lib/settings";
import { WHM_FEATURE_KEYS, type WhmFeatureMap } from "@/lib/whmCpanelCatalog";

export type ActionResult<T = undefined> =
  | { ok: true; data?: T }
  | { ok: false; error: string };

export async function saveWhmFeatureListAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  if (!isSuperAdmin(s.role)) {
    return { ok: false, error: "Forbidden: Super Admin required for WHM Feature Manager." };
  }

  const listName = String(fd.get("name") ?? "default").trim() || "default";
  const features: WhmFeatureMap = {};
  for (const item of WHM_FEATURE_KEYS) {
    features[item.key] = fd.get(`feat_${item.key}`) === "on";
  }

  db()
    .prepare(
      `INSERT INTO whm_feature_lists (name, features_json, is_default)
       VALUES (?, ?, 1)
       ON CONFLICT(name) DO UPDATE SET features_json = excluded.features_json`,
    )
    .run(listName, JSON.stringify(features));

  writeAudit({
    actorId: s.userId,
    action: "whm.features.save",
    target: listName,
    result: "ok",
  });
  revalidatePath("/whm");
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function saveWhmGlobalDefaultsAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  if (!isSuperAdmin(s.role)) {
    return { ok: false, error: "Forbidden: Super Admin required for WHM Server Config." };
  }

  const defaultPhp = String(fd.get("default_php") ?? "8.3").trim();
  const defaultMem = String(fd.get("default_php_memory") ?? "256M").trim();
  const defaultUpload = String(fd.get("default_php_upload") ?? "64M").trim();
  const nsPair = String(fd.get("ns_pair") ?? "").trim();
  const sslProvider = String(fd.get("ssl_provider") ?? "letsencrypt").trim();
  const suspensionMsg = String(fd.get("suspension_notice") ?? "").trim().slice(0, 600);

  if (!["8.4", "8.3", "8.2", "8.1", "8.0"].includes(defaultPhp)) {
    return { ok: false, error: "Invalid default PHP version." };
  }

  setSetting("whm.default_php_version", defaultPhp);
  setSetting("whm.default_php_memory", defaultMem || "256M");
  setSetting("whm.default_php_upload", defaultUpload || "64M");
  if (nsPair) setSetting("dns.ns_pair", nsPair);
  setSetting("whm.ssl_provider", sslProvider === "zerossl" ? "zerossl" : "letsencrypt");
  setSetting(
    "whm.suspension_notice",
    suspensionMsg || "This account has been suspended. Please contact your hosting provider.",
  );

  writeAudit({
    actorId: s.userId,
    action: "whm.config.save",
    target: "global",
    result: "ok",
    message: `php=${defaultPhp} ssl=${sslProvider}`,
  });
  revalidatePath("/whm");
  revalidatePath("/hosting");
  return { ok: true };
}

export async function resetTenantPasswordAction(
  userId: number,
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  if (!isSuperAdmin(s.role)) {
    return { ok: false, error: "Forbidden: Super Admin required." };
  }
  const password = String(fd.get("password") ?? "");
  if (password.length < 12) {
    return { ok: false, error: "Password must be at least 12 characters." };
  }
  if (/[\r\n:]/.test(password)) {
    return { ok: false, error: "Password must not contain newlines or colons." };
  }

  const user = db()
    .prepare(`SELECT id, email, role FROM users WHERE id = ?`)
    .get(userId) as { id: number; email: string; role: string } | undefined;
  if (!user) return { ok: false, error: "User not found." };

  const hashed = await hashPassword(password);
  db().prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hashed, userId);
  db().prepare(`UPDATE sessions SET revoked = 1 WHERE user_id = ?`).run(userId);

  writeAudit({
    actorId: s.userId,
    action: "whm.account.password_reset",
    target: user.email,
    result: "ok",
  });
  revalidatePath("/whm");
  revalidatePath("/users");
  return { ok: true };
}

export async function whmServiceControlAction(
  unit: string,
  action: "start" | "stop" | "restart" | "reload",
): Promise<ActionResult> {
  const s = await requireSession();
  if (!isSuperAdmin(s.role)) {
    return { ok: false, error: "Forbidden: Super Admin required." };
  }
  try {
    await agent.services.action(unit, action);
    writeAudit({
      actorId: s.userId,
      action: `whm.service.${action}`,
      target: unit,
      result: "ok",
    });
    revalidatePath("/whm");
    revalidatePath("/services");
    return { ok: true };
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function exportHostingBundleAction(
  hostingId: number,
): Promise<ActionResult<{ filename: string; json: string }>> {
  const s = await requireSession();
  if (!isSuperAdmin(s.role)) {
    return { ok: false, error: "Forbidden: Super Admin required." };
  }

  const account = db()
    .prepare(`SELECT * FROM hosting_accounts WHERE id = ?`)
    .get(hostingId) as Record<string, unknown> | undefined;
  if (!account) return { ok: false, error: "Hosting account not found." };

  const domain = String(account.domain);
  const pkg = db()
    .prepare(`SELECT * FROM service_packages WHERE id = ?`)
    .get(account.package_id);
  const phpConfig = db()
    .prepare(`SELECT * FROM php_domain_configs WHERE domain = ?`)
    .get(domain);
  const webRules = db()
    .prepare(`SELECT * FROM domain_web_rules WHERE domain = ?`)
    .get(domain);
  const ftpAccounts = db()
    .prepare(
      `SELECT id, domain, username, home_dir, quota_mb, status, created_at
         FROM ftp_accounts WHERE domain = ?`,
    )
    .all(domain);
  const webApps = db()
    .prepare(`SELECT * FROM installed_web_apps WHERE domain = ?`)
    .all(domain);
  const redirects = db()
    .prepare(`SELECT * FROM redirects WHERE domain = ?`)
    .all(domain);
  const autoresponders = db()
    .prepare(`SELECT * FROM email_autoresponders WHERE domain = ?`)
    .all(domain);
  const spamPolicy = db()
    .prepare(`SELECT * FROM email_spam_policies WHERE domain = ?`)
    .get(domain);

  const bundle = {
    format: "paix-whm-cpmove-v1",
    exported_at: new Date().toISOString(),
    account,
    package: pkg,
    php_config: phpConfig ?? null,
    web_rules: webRules ?? null,
    ftp_accounts: ftpAccounts,
    installed_apps: webApps,
    redirects,
    email_autoresponders: autoresponders,
    spam_policy: spamPolicy ?? null,
  };

  writeAudit({
    actorId: s.userId,
    action: "whm.account.export",
    target: domain,
    result: "ok",
  });

  return {
    ok: true,
    data: {
      filename: `cpmove-${domain.replace(/[^a-z0-9.-]/gi, "_")}.json`,
      json: JSON.stringify(bundle, null, 2),
    },
  };
}
