import "server-only";
import { db } from "./db";
import { isAdminRole, isHostingAdmin, isVpsAdmin } from "./permissions";
import type { Session } from "./auth";
import type { HostingAccountView } from "./provisioning";

export type QuotaKind =
  | "domain"
  | "subdomain"
  | "database"
  | "mailbox"
  | "app"
  | "ftp";

function isSubdomainName(domain: string): boolean {
  const clean = domain.trim().toLowerCase().replace(/\.$/, "");
  const parts = clean.split(".").filter(Boolean);
  return parts.length >= 3 && !clean.endsWith(".co.tz") && !clean.endsWith(".co.uk")
    ? true
    : parts.length >= 4;
}

export function getPrimaryHostingAccount(userId: number): HostingAccountView | null {
  const row = db()
    .prepare(
      `SELECT h.*,
              u.email AS owner_email,
              u.display_name AS owner_name,
              p.name AS package_name,
              p.price_label AS package_price,
              p.mailbox_quota_mb AS mailbox_quota_mb
         FROM hosting_accounts h
         JOIN users u ON u.id = h.user_id
         JOIN service_packages p ON p.id = h.package_id
        WHERE h.user_id = ?
        ORDER BY CASE h.status WHEN 'active' THEN 0 WHEN 'suspended' THEN 1 ELSE 2 END, h.id ASC
        LIMIT 1`,
    )
    .get(userId) as HostingAccountView | undefined;
  return row ?? null;
}

export function getTenantAccountStatus(session: Session): {
  suspended: boolean;
  reason?: string;
} {
  if (isAdminRole(session.role)) return { suspended: false };
  if (isHostingAdmin(session.role)) {
    const acc = getPrimaryHostingAccount(session.userId);
    if (acc && acc.status !== "active") {
      return {
        suspended: true,
        reason: `Your hosting account (${acc.domain}) is currently ${acc.status}. Contact the administrator.`,
      };
    }
  }
  if (isVpsAdmin(session.role)) {
    const vps = db()
      .prepare(`SELECT name, status FROM vps_instances WHERE user_id = ? ORDER BY id ASC LIMIT 1`)
      .get(session.userId) as { name: string; status: string } | undefined;
    if (vps && vps.status !== "active") {
      return {
        suspended: true,
        reason: `Your VPS (${vps.name}) is currently ${vps.status}. Contact the administrator.`,
      };
    }
  }
  return { suspended: false };
}

export function getHostingUsageCounts(userId: number, scopedDomains: string[]) {
  const lowerDomains = scopedDomains.map((d) => d.toLowerCase());
  const allSites = db()
    .prepare(`SELECT domain FROM sites`)
    .all() as { domain: string }[];
  const ownedSites =
    lowerDomains.length > 0
      ? allSites.filter((s) =>
          lowerDomains.some((d) => s.domain === d || s.domain.endsWith(`.${d}`)),
        )
      : allSites;

  const apexCount = ownedSites.filter((s) => !isSubdomainName(s.domain)).length;
  const subCount = ownedSites.filter((s) => isSubdomainName(s.domain)).length;

  const ftpCount = (
    db()
      .prepare(`SELECT COUNT(*) AS c FROM ftp_accounts WHERE user_id = ?`)
      .get(userId) as { c: number }
  ).c;

  const webAppCount = (
    db()
      .prepare(`SELECT COUNT(*) AS c FROM installed_web_apps WHERE user_id = ?`)
      .get(userId) as { c: number }
  ).c;

  const panelAppsCount = (
    db().prepare(`SELECT COUNT(*) AS c FROM apps`).get() as { c: number }
  ).c;

  return {
    domains: apexCount,
    subdomains: subCount,
    ftpAccounts: ftpCount,
    installedApps: webAppCount + (lowerDomains.length === 0 ? panelAppsCount : 0),
  };
}

/**
 * Checks whether a Hosting Admin's package permits creating another item of `kind`.
 * Super Admin / Admin bypass limits. Suspended accounts are blocked immediately.
 */
export async function checkHostingQuota(
  session: Session,
  kind: QuotaKind,
  opts?: { currentCount?: number; targetDomain?: string },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const susp = getTenantAccountStatus(session);
  if (susp.suspended) {
    return { ok: false, error: susp.reason || "Account is suspended." };
  }
  if (isAdminRole(session.role) || !isHostingAdmin(session.role)) {
    return { ok: true };
  }

  const acc = getPrimaryHostingAccount(session.userId);
  if (!acc) return { ok: true };

  const scopedDomains = session.permissions?.scopes?.domains ?? [acc.domain];
  const counts = getHostingUsageCounts(session.userId, scopedDomains);

  if (kind === "domain") {
    if (acc.max_domains > 0 && counts.domains >= acc.max_domains) {
      return {
        ok: false,
        error: `Package domain limit reached (${counts.domains}/${acc.max_domains}). Upgrade your hosting package to add more domains.`,
      };
    }
  } else if (kind === "subdomain") {
    if (acc.max_subdomains > 0 && counts.subdomains >= acc.max_subdomains) {
      return {
        ok: false,
        error: `Package subdomain limit reached (${counts.subdomains}/${acc.max_subdomains}). Upgrade your hosting package.`,
      };
    }
  } else if (kind === "ftp") {
    if (acc.max_ftp_accounts > 0 && counts.ftpAccounts >= acc.max_ftp_accounts) {
      return {
        ok: false,
        error: `Package FTP/SFTP limit reached (${counts.ftpAccounts}/${acc.max_ftp_accounts}).`,
      };
    }
  } else if (kind === "app") {
    if (acc.max_apps > 0 && counts.installedApps >= acc.max_apps) {
      return {
        ok: false,
        error: `Package web apps limit reached (${counts.installedApps}/${acc.max_apps}).`,
      };
    }
  } else if (kind === "database") {
    const used = opts?.currentCount ?? 0;
    if (acc.max_databases > 0 && used >= acc.max_databases) {
      return {
        ok: false,
        error: `Package database limit reached (${used}/${acc.max_databases}).`,
      };
    }
  } else if (kind === "mailbox") {
    const used = opts?.currentCount ?? 0;
    if (acc.max_mailboxes > 0 && used >= acc.max_mailboxes) {
      return {
        ok: false,
        error: `Package mailbox limit reached (${used}/${acc.max_mailboxes}).`,
      };
    }
  }

  return { ok: true };
}
