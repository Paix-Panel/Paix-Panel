import { agent } from "@/lib/agent";
import { requireSession } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  exportBindZoneFile,
  getOrInitEdgeDomainSettings,
  renderNginxEdgeConfig,
  type EdgeDomainSettings,
  type EdgeOriginCert,
  type EdgePageRule,
  type EdgeSecurityEvent,
  type EdgeTunnel,
  type EdgeWafRule,
} from "@/lib/edgeEngine";
import { nsPairFields } from "@/lib/nsPair";
import { hasPermission, isAdminRole, isDomainAllowed } from "@/lib/permissions";
import { getPrimaryHostingAccount } from "@/lib/quotas";
import { getServerAddress } from "@/lib/serverAddress";
import { getSetting } from "@/lib/settings";
import AccessRestricted from "@/components/AccessRestricted/AccessRestricted";
import pageStyles from "@/components/page.module.css";
import EdgeClient, { type EdgeData, type EdgeTab } from "./EdgeClient";

export const dynamic = "force-dynamic";

const VALID_TABS = new Set<EdgeTab>(["overview", "waf", "cache", "rules", "ssl", "tunnels"]);

export default async function EdgePage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; domain?: string }>;
}) {
  const session = await requireSession();
  const isAdmin = isAdminRole(session.role);
  if (!isAdmin && !hasPermission(session, "domains")) {
    return (
      <AccessRestricted
        title="Edge CDN & WAF Restricted"
        message="You do not have domain permissions to manage Edge DNS, WAF, Caching, or SSL."
      />
    );
  }

  const sp = await searchParams;
  const initialTab: EdgeTab = VALID_TABS.has(sp.tab as EdgeTab) ? (sp.tab as EdgeTab) : "overview";

  const hostingAccount = getPrimaryHostingAccount(session.userId);
  const siteRows = (
    db()
      .prepare(`SELECT domain FROM sites UNION SELECT name AS domain FROM domains ORDER BY domain ASC`)
      .all() as { domain: string }[]
  ).map((r) => r.domain);

  const domains = Array.from(
    new Set([
      ...(hostingAccount ? [hostingAccount.domain] : []),
      ...siteRows.filter((d) => isDomainAllowed(session, d)),
    ]),
  );

  const settingsByDomain: Record<string, EdgeDomainSettings> = {};
  for (const d of domains) {
    settingsByDomain[d] = getOrInitEdgeDomainSettings(d);
  }

  const wafRules = (
    db().prepare(`SELECT * FROM edge_waf_rules ORDER BY priority ASC, id DESC`).all() as EdgeWafRule[]
  ).filter((r) => isDomainAllowed(session, r.domain));

  const pageRules = (
    db().prepare(`SELECT * FROM edge_page_rules ORDER BY priority ASC, id DESC`).all() as EdgePageRule[]
  ).filter((r) => isDomainAllowed(session, r.domain));

  const originCerts = (
    db().prepare(`SELECT * FROM edge_origin_certs ORDER BY id DESC`).all() as EdgeOriginCert[]
  ).filter((c) => isDomainAllowed(session, c.domain));

  const tunnels = (
    db().prepare(`SELECT * FROM edge_tunnels ORDER BY id DESC`).all() as EdgeTunnel[]
  ).filter((t) => isDomainAllowed(session, t.hostname));

  const events = (
    db().prepare(`SELECT * FROM edge_security_events ORDER BY id DESC LIMIT 80`).all() as EdgeSecurityEvent[]
  ).filter((e) => isDomainAllowed(session, e.domain));

  const [addr, ...zoneRecords] = await Promise.all([
    getServerAddress().catch(() => ({ domain: null, ip: null })),
    ...domains.map((d) =>
      agent.dns
        .listRecords(d)
        .then((recs) => ({ domain: d, recs }))
        .catch(() => ({ domain: d, recs: [] })),
    ),
  ]);

  const nginxConfigsByDomain: Record<string, string> = {};
  const bindExportsByDomain: Record<string, string> = {};
  for (const zr of zoneRecords) {
    const d = zr.domain;
    const s = settingsByDomain[d];
    const dwaf = wafRules.filter((r) => r.domain.toLowerCase() === d.toLowerCase());
    const dpage = pageRules.filter((r) => r.domain.toLowerCase() === d.toLowerCase());
    if (s) {
      nginxConfigsByDomain[d] = renderNginxEdgeConfig(d, s, dwaf, dpage);
    }
    bindExportsByDomain[d] = exportBindZoneFile(d, zr.recs);
  }

  const [ns1, ns2] = nsPairFields(getSetting("dns.ns_pair", ""));
  const data: EdgeData = {
    domains,
    settingsByDomain,
    wafRules,
    pageRules,
    originCerts,
    tunnels,
    events,
    nginxConfigsByDomain,
    bindExportsByDomain,
    serverIp: addr.ip ?? "203.0.113.42",
    nameservers: ns1 && ns2 ? `${ns1}, ${ns2}` : "ns1.<domain>, ns2.<domain>",
  };

  return (
    <div>
      <div className={pageStyles.head}>
        <div>
          <h1 className={pageStyles.title}>Built-in Edge CDN, WAF &amp; DNS</h1>
          <div className={pageStyles.subtitle}>
            Full Cloudflare-grade protection built directly into Paix Panel — WAF, DDoS rate limiting, Bot Fight, Under Attack Mode, HTTP/3 Edge Cache, 15-Year Origin CA, BIND DNS &amp; Self-Hosted Tunnels with zero external dependency.
          </div>
        </div>
      </div>

      <EdgeClient data={data} initialTab={initialTab} initialDomain={sp.domain} />
    </div>
  );
}
