import { agent } from "@/lib/agent";
import { requireSession } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  hasAnyPermission,
  isAdminRole,
  isDatabaseAllowed,
  isDomainAllowed,
} from "@/lib/permissions";
import { getHostingUsageCounts, getPrimaryHostingAccount } from "@/lib/quotas";
import { getServerAddress } from "@/lib/serverAddress";
import { WHM_FEATURE_KEYS } from "@/lib/whmCpanelCatalog";
import AccessRestricted from "@/components/AccessRestricted/AccessRestricted";
import pageStyles from "@/components/page.module.css";
import CpanelClient, { type CpanelData, type CpanelTab } from "./CpanelClient";

export const dynamic = "force-dynamic";

const VALID_TABS = new Set<CpanelTab>(["apps", "ftp", "php", "security", "mail", "ssl", "metrics"]);

export default async function CpanelPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const session = await requireSession();
  const isAdmin = isAdminRole(session.role);
  if (!isAdmin && !hasAnyPermission(session, ["domains", "apps", "files", "mail"])) {
    return (
      <AccessRestricted
        title="cPanel Web Toolkit Restricted"
        message="You do not have Hosting or Domain permissions to access cPanel tools."
      />
    );
  }

  const sp = await searchParams;
  const initialTab: CpanelTab = VALID_TABS.has(sp.tab as CpanelTab)
    ? (sp.tab as CpanelTab)
    : "apps";

  const hostingAccount = getPrimaryHostingAccount(session.userId);
  const siteRows = (
    db()
      .prepare(
        `SELECT domain FROM sites UNION SELECT name AS domain FROM domains ORDER BY domain ASC`,
      )
      .all() as { domain: string }[]
  ).map((r) => r.domain);

  const allowedDomains = Array.from(
    new Set([
      ...(hostingAccount ? [hostingAccount.domain] : []),
      ...siteRows.filter((d) => isDomainAllowed(session, d)),
    ]),
  );

  const featRow = db()
    .prepare(`SELECT features_json FROM whm_feature_lists WHERE name = 'default' LIMIT 1`)
    .get() as { features_json: string } | undefined;
  const features: Record<string, boolean> = {};
  for (const item of WHM_FEATURE_KEYS) features[item.key] = true;
  if (featRow?.features_json) {
    try {
      const parsed = JSON.parse(featRow.features_json) as Record<string, boolean>;
      for (const item of WHM_FEATURE_KEYS) {
        if (typeof parsed[item.key] === "boolean") features[item.key] = parsed[item.key];
      }
    } catch {
      // ignore
    }
  }

  const [addr, certs, sysInfo, dbList, mbResp] = await Promise.all([
    getServerAddress().catch(() => ({ domain: null, ip: null })),
    agent.ssl.list().catch(() => []),
    agent.sysinfo().catch(() => null),
    agent.databases.listDatabases().catch(() => []),
    agent.mail.listMailboxes().catch(() => ({ mailboxes: [] })),
  ]);

  const installedApps = (
    db().prepare(`SELECT * FROM installed_web_apps ORDER BY id DESC`).all() as CpanelData["installedApps"]
  ).filter((r) => isDomainAllowed(session, r.domain));

  const ftpAccounts = (
    db()
      .prepare(
        `SELECT id, domain, username, home_dir, quota_mb, status, created_at
           FROM ftp_accounts ORDER BY id DESC`,
      )
      .all() as CpanelData["ftpAccounts"]
  ).filter((r) => isDomainAllowed(session, r.domain));

  const phpConfigs = (
    db().prepare(`SELECT * FROM php_domain_configs`).all() as CpanelData["phpConfigs"]
  ).filter((r) => isDomainAllowed(session, r.domain));

  const webRules = (
    db().prepare(`SELECT * FROM domain_web_rules`).all() as CpanelData["webRules"]
  ).filter((r) => isDomainAllowed(session, r.domain));

  const customCerts = (
    db().prepare(`SELECT * FROM domain_custom_certs`).all() as CpanelData["customCerts"]
  ).filter((r) => isDomainAllowed(session, r.domain));

  const autoresponders = (
    db().prepare(`SELECT * FROM email_autoresponders ORDER BY id DESC`).all() as CpanelData["autoresponders"]
  ).filter((r) => isDomainAllowed(session, r.domain));

  const spamPolicies = (
    db().prepare(`SELECT * FROM email_spam_policies`).all() as CpanelData["spamPolicies"]
  ).filter((r) => isDomainAllowed(session, r.domain));

  let packageSummary: CpanelData["packageSummary"] = null;
  if (hostingAccount) {
    const counts = getHostingUsageCounts(
      session.userId,
      session.permissions?.scopes?.domains ?? [hostingAccount.domain],
    );
    const usedDatabases = dbList.filter((d) => isDatabaseAllowed(session, d.name)).length;
    const usedMailboxes = (mbResp.mailboxes ?? []).filter((m) =>
      isDomainAllowed(session, m.email.split("@")[1] ?? ""),
    ).length;
    packageSummary = {
      name: hostingAccount.package_name,
      storageGb: hostingAccount.storage_gb,
      bandwidthGb: hostingAccount.bandwidth_gb,
      maxDomains: hostingAccount.max_domains,
      maxDatabases: hostingAccount.max_databases,
      maxMailboxes: hostingAccount.max_mailboxes,
      maxApps: hostingAccount.max_apps,
      maxFtp: hostingAccount.max_ftp_accounts,
      usedApps: counts.installedApps,
      usedFtp: counts.ftpAccounts,
      usedDatabases,
      usedMailboxes,
    };
  }

  return (
    <div>
      <div className={pageStyles.head}>
        <div>
          <h1 className={pageStyles.title}>cPanel Web &amp; Domain Toolkit</h1>
          <div className={pageStyles.subtitle}>
            1-Click App Installer (WordPress/Laravel/PHP), FTP/SFTP, MultiPHP &amp; php.ini,
            Directory Privacy, IP Blocker, Custom Error Pages, Autoresponders, Spam Filter &amp;
            SSL/TLS.
          </div>
        </div>
      </div>

      <CpanelClient
        initialTab={initialTab}
        data={{
          domains: allowedDomains,
          serverIp: addr.ip || "203.0.113.42",
          features,
          installedApps,
          ftpAccounts,
          phpConfigs,
          webRules,
          customCerts,
          autoresponders,
          spamPolicies,
          certs: certs.filter((c) => isDomainAllowed(session, c.domain)),
          sysInfo,
          packageSummary,
        }}
      />
    </div>
  );
}
