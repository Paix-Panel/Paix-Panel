"use server";

import crypto from "node:crypto";
import { revalidatePath } from "next/cache";
import { agent } from "@/lib/agent";
import { writeAudit } from "@/lib/audit";
import { requireSession } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  evaluateEdgeRequest,
  exportBindZoneFile,
  generateOriginCertificatePem,
  getOrInitEdgeDomainSettings,
  parseBindZoneRecords,
  type EdgePageRule,
  type EdgeWafRule,
  type WafProbeDecision,
} from "@/lib/edgeEngine";
import { hasPermission, isAdminRole, isDomainAllowed } from "@/lib/permissions";
import { getTenantAccountStatus } from "@/lib/quotas";
import { isSafeDomain } from "@/lib/redirects";

export type EdgeActionResult<T = undefined> =
  | { ok: true; data?: T; message?: string }
  | { ok: false; error: string };

function cleanDomain(raw: string): string {
  return String(raw ?? "").trim().toLowerCase().replace(/\.$/, "");
}

function checkEdgeDomainAccess(
  s: Awaited<ReturnType<typeof requireSession>>,
  domain: string,
): { ok: true } | { ok: false; error: string } {
  const susp = getTenantAccountStatus(s);
  if (susp.suspended) {
    return { ok: false, error: susp.reason || "Account is suspended." };
  }
  if (!hasPermission(s, "domains") && !isAdminRole(s.role)) {
    return { ok: false, error: "Forbidden: domains permission required." };
  }
  if (!isSafeDomain(domain)) {
    return { ok: false, error: "Invalid domain name." };
  }
  if (!isDomainAllowed(s, domain)) {
    return { ok: false, error: `Forbidden: "${domain}" is outside your account scope.` };
  }
  return { ok: true };
}

export async function toggleEdgeProxyAction(
  domainRaw: string,
  enable: boolean,
): Promise<EdgeActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(domainRaw);
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  getOrInitEdgeDomainSettings(domain);
  db()
    .prepare(
      `UPDATE edge_domain_settings SET proxy_enabled = ?, updated_at = datetime('now') WHERE LOWER(domain) = LOWER(?)`,
    )
    .run(enable ? 1 : 0, domain);

  writeAudit({
    actorId: s.userId,
    action: "edge.proxy.toggle",
    target: domain,
    result: "ok",
    message: enable ? "proxied" : "dns_only",
  });
  revalidatePath("/edge");
  return {
    ok: true,
    message: enable
      ? `Paix Edge Proxy enabled for ${domain} (WAF, DDoS Shield & Cache active).`
      : `Switched ${domain} to DNS-Only pass-through.`,
  };
}

export async function toggleUnderAttackAction(
  domainRaw: string,
  enable: boolean,
): Promise<EdgeActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(domainRaw);
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  getOrInitEdgeDomainSettings(domain);
  db()
    .prepare(
      `UPDATE edge_domain_settings
          SET under_attack_mode = ?,
              security_level = CASE WHEN ? = 1 THEN 'under_attack' ELSE 'medium' END,
              updated_at = datetime('now')
        WHERE LOWER(domain) = LOWER(?)`,
    )
    .run(enable ? 1 : 0, enable ? 1 : 0, domain);

  writeAudit({
    actorId: s.userId,
    action: "edge.under_attack.toggle",
    target: domain,
    result: "ok",
    message: enable ? "enabled" : "disabled",
  });
  revalidatePath("/edge");
  return {
    ok: true,
    message: enable
      ? `I'm Under Attack Mode activated on ${domain} (JS Challenge enforced).`
      : `I'm Under Attack Mode turned off on ${domain}.`,
  };
}

export async function purgeEdgeCacheAction(
  domainRaw: string,
  targetUrl?: string,
): Promise<EdgeActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(domainRaw);
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  getOrInitEdgeDomainSettings(domain);
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  db()
    .prepare(`UPDATE edge_domain_settings SET last_purged_at = ?, updated_at = datetime('now') WHERE LOWER(domain) = LOWER(?)`)
    .run(now, domain);

  await agent.services.action("nginx.service", "reload").catch(() => null);

  writeAudit({
    actorId: s.userId,
    action: "edge.cache.purge",
    target: targetUrl ? `${domain}:${targetUrl}` : `${domain}:all`,
    result: "ok",
  });
  revalidatePath("/edge");
  return {
    ok: true,
    message: targetUrl
      ? `Purged edge cache for ${targetUrl} on ${domain}.`
      : `Purged all cached edge assets for ${domain}.`,
  };
}

export async function toggleDevModeAction(
  domainRaw: string,
  enable: boolean,
): Promise<EdgeActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(domainRaw);
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  getOrInitEdgeDomainSettings(domain);
  const until = enable ? new Date(Date.now() + 3 * 3600_000).toISOString() : null;
  db()
    .prepare(`UPDATE edge_domain_settings SET dev_mode_until = ?, updated_at = datetime('now') WHERE LOWER(domain) = LOWER(?)`)
    .run(until, domain);

  writeAudit({
    actorId: s.userId,
    action: "edge.dev_mode",
    target: domain,
    result: "ok",
    message: enable ? "3h" : "off",
  });
  revalidatePath("/edge");
  return {
    ok: true,
    message: enable
      ? `Development Mode enabled for 3 hours on ${domain} (edge cache bypassed).`
      : `Development Mode ended on ${domain}.`,
  };
}

export async function saveEdgeWafSettingsAction(
  _prev: EdgeActionResult | null,
  fd: FormData,
): Promise<EdgeActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  getOrInitEdgeDomainSettings(domain);
  const levelRaw = String(fd.get("security_level") ?? "medium").trim();
  const securityLevel = ["off", "low", "medium", "high", "under_attack"].includes(levelRaw)
    ? levelRaw
    : "medium";
  const underAttack = securityLevel === "under_attack" ? 1 : 0;
  const owasp = fd.get("waf_owasp_enabled") === "on" ? 1 : 0;
  const botFight = fd.get("bot_fight_enabled") === "on" ? 1 : 0;
  const rpmRaw = Number(fd.get("ddos_rate_limit_rpm") ?? 120);
  const burstRaw = Number(fd.get("ddos_burst") ?? 30);
  const rpm = Number.isFinite(rpmRaw) ? Math.min(100_000, Math.max(10, Math.round(rpmRaw))) : 120;
  const burst = Number.isFinite(burstRaw) ? Math.min(5000, Math.max(5, Math.round(burstRaw))) : 30;

  db()
    .prepare(
      `UPDATE edge_domain_settings
          SET security_level = ?,
              under_attack_mode = ?,
              waf_owasp_enabled = ?,
              bot_fight_enabled = ?,
              ddos_rate_limit_rpm = ?,
              ddos_burst = ?,
              updated_at = datetime('now')
        WHERE LOWER(domain) = LOWER(?)`,
    )
    .run(securityLevel, underAttack, owasp, botFight, rpm, burst, domain);

  writeAudit({
    actorId: s.userId,
    action: "edge.waf.config",
    target: domain,
    result: "ok",
    message: `level=${securityLevel} rpm=${rpm}`,
  });
  revalidatePath("/edge");
  return { ok: true, message: `WAF & DDoS policy updated for ${domain}.` };
}

export async function createEdgeWafRuleAction(
  _prev: EdgeActionResult | null,
  fd: FormData,
): Promise<EdgeActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  const name = String(fd.get("name") ?? "").trim().slice(0, 120);
  const field = String(fd.get("field") ?? "uri_path").trim();
  const operator = String(fd.get("operator") ?? "contains").trim();
  const value = String(fd.get("value") ?? "").trim().slice(0, 300);
  const action = String(fd.get("action") ?? "block").trim();
  const priorityRaw = Number(fd.get("priority") ?? 50);
  const priority = Number.isFinite(priorityRaw) ? Math.max(1, Math.min(9999, Math.round(priorityRaw))) : 50;

  if (!name || !value) {
    return { ok: false, error: "Rule name and match value are required." };
  }
  if (!["country", "ip", "uri_path", "user_agent", "method"].includes(field)) {
    return { ok: false, error: "Invalid match field." };
  }
  if (!["equals", "not_equals", "contains", "starts_with", "in_list"].includes(operator)) {
    return { ok: false, error: "Invalid match operator." };
  }
  if (!["block", "js_challenge", "rate_limit", "allow", "log"].includes(action)) {
    return { ok: false, error: "Invalid rule action." };
  }

  db()
    .prepare(
      `INSERT INTO edge_waf_rules (domain, name, field, operator, value, action, priority, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    )
    .run(domain, name, field, operator, value, action, priority);

  writeAudit({
    actorId: s.userId,
    action: "edge.waf.rule.create",
    target: `${domain}:${name}`,
    result: "ok",
  });
  revalidatePath("/edge");
  return { ok: true, message: `Custom WAF rule "${name}" created.` };
}

export async function toggleEdgeWafRuleAction(id: number, enable: boolean): Promise<EdgeActionResult> {
  const s = await requireSession();
  const row = db().prepare(`SELECT domain, name FROM edge_waf_rules WHERE id = ?`).get(id) as
    | { domain: string; name: string }
    | undefined;
  if (!row) return { ok: false, error: "WAF rule not found." };
  const access = checkEdgeDomainAccess(s, row.domain);
  if (!access.ok) return access;

  db().prepare(`UPDATE edge_waf_rules SET enabled = ? WHERE id = ?`).run(enable ? 1 : 0, id);
  revalidatePath("/edge");
  return { ok: true };
}

export async function deleteEdgeWafRuleAction(id: number): Promise<EdgeActionResult> {
  const s = await requireSession();
  const row = db().prepare(`SELECT domain, name FROM edge_waf_rules WHERE id = ?`).get(id) as
    | { domain: string; name: string }
    | undefined;
  if (!row) return { ok: false, error: "WAF rule not found." };
  const access = checkEdgeDomainAccess(s, row.domain);
  if (!access.ok) return access;

  db().prepare(`DELETE FROM edge_waf_rules WHERE id = ?`).run(id);
  writeAudit({
    actorId: s.userId,
    action: "edge.waf.rule.delete",
    target: `${row.domain}:${row.name}`,
    result: "ok",
  });
  revalidatePath("/edge");
  return { ok: true };
}

export async function saveEdgeCacheSpeedAction(
  _prev: EdgeActionResult | null,
  fd: FormData,
): Promise<EdgeActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  getOrInitEdgeDomainSettings(domain);
  const rawLevel = String(fd.get("cache_level") ?? "standard").trim();
  const cacheLevel = ["bypass", "standard", "aggressive", "cache_everything"].includes(rawLevel)
    ? rawLevel
    : "standard";
  const edgeTtl = Math.max(0, Math.min(31_536_000, Number(fd.get("edge_cache_ttl_sec") ?? 14400) || 14400));
  const browserTtl = Math.max(0, Math.min(31_536_000, Number(fd.get("browser_cache_ttl_sec") ?? 14400) || 14400));

  db()
    .prepare(
      `UPDATE edge_domain_settings
          SET cache_level = ?,
              edge_cache_ttl_sec = ?,
              browser_cache_ttl_sec = ?,
              brotli_enabled = ?,
              gzip_enabled = ?,
              minify_html = ?,
              minify_css = ?,
              minify_js = ?,
              http3_quic = ?,
              early_hints = ?,
              always_online = ?,
              updated_at = datetime('now')
        WHERE LOWER(domain) = LOWER(?)`,
    )
    .run(
      cacheLevel,
      edgeTtl,
      browserTtl,
      fd.get("brotli_enabled") === "on" ? 1 : 0,
      fd.get("gzip_enabled") === "on" ? 1 : 0,
      fd.get("minify_html") === "on" ? 1 : 0,
      fd.get("minify_css") === "on" ? 1 : 0,
      fd.get("minify_js") === "on" ? 1 : 0,
      fd.get("http3_quic") === "on" ? 1 : 0,
      fd.get("early_hints") === "on" ? 1 : 0,
      fd.get("always_online") === "on" ? 1 : 0,
      domain,
    );

  writeAudit({
    actorId: s.userId,
    action: "edge.cache.config",
    target: domain,
    result: "ok",
    message: `level=${cacheLevel}`,
  });
  revalidatePath("/edge");
  return { ok: true, message: `CDN Cache & Speed optimization saved for ${domain}.` };
}

export async function createEdgePageRuleAction(
  _prev: EdgeActionResult | null,
  fd: FormData,
): Promise<EdgeActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  const urlPattern = String(fd.get("url_pattern") ?? "").trim().slice(0, 240);
  const ruleType = String(fd.get("rule_type") ?? "cache").trim();
  const targetValue = String(fd.get("target_value") ?? "").trim().slice(0, 320);
  const priority = Math.max(1, Math.min(999, Number(fd.get("priority") ?? 1) || 1));

  if (!urlPattern) return { ok: false, error: "URL match pattern is required." };
  if (!["cache", "forward_301", "forward_302", "security_header", "cors", "maintenance"].includes(ruleType)) {
    return { ok: false, error: "Invalid page rule type." };
  }

  db()
    .prepare(
      `INSERT INTO edge_page_rules (domain, url_pattern, rule_type, target_value, priority, enabled)
       VALUES (?, ?, ?, ?, ?, 1)`,
    )
    .run(domain, urlPattern, ruleType, targetValue, priority);

  writeAudit({
    actorId: s.userId,
    action: "edge.page_rule.create",
    target: `${domain}:${urlPattern}`,
    result: "ok",
  });
  revalidatePath("/edge");
  return { ok: true, message: `Page rule created for ${urlPattern}.` };
}

export async function toggleEdgePageRuleAction(id: number, enable: boolean): Promise<EdgeActionResult> {
  const s = await requireSession();
  const row = db().prepare(`SELECT domain FROM edge_page_rules WHERE id = ?`).get(id) as
    | { domain: string }
    | undefined;
  if (!row) return { ok: false, error: "Page rule not found." };
  const access = checkEdgeDomainAccess(s, row.domain);
  if (!access.ok) return access;

  db().prepare(`UPDATE edge_page_rules SET enabled = ? WHERE id = ?`).run(enable ? 1 : 0, id);
  revalidatePath("/edge");
  return { ok: true };
}

export async function deleteEdgePageRuleAction(id: number): Promise<EdgeActionResult> {
  const s = await requireSession();
  const row = db().prepare(`SELECT domain, url_pattern FROM edge_page_rules WHERE id = ?`).get(id) as
    | { domain: string; url_pattern: string }
    | undefined;
  if (!row) return { ok: false, error: "Page rule not found." };
  const access = checkEdgeDomainAccess(s, row.domain);
  if (!access.ok) return access;

  db().prepare(`DELETE FROM edge_page_rules WHERE id = ?`).run(id);
  writeAudit({
    actorId: s.userId,
    action: "edge.page_rule.delete",
    target: `${row.domain}:${row.url_pattern}`,
    result: "ok",
  });
  revalidatePath("/edge");
  return { ok: true };
}

export async function saveEdgeSslSettingsAction(
  _prev: EdgeActionResult | null,
  fd: FormData,
): Promise<EdgeActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  getOrInitEdgeDomainSettings(domain);
  const rawMode = String(fd.get("ssl_mode") ?? "full_strict").trim();
  const sslMode = ["off", "flexible", "full", "full_strict"].includes(rawMode)
    ? rawMode
    : "full_strict";
  const minTls = String(fd.get("min_tls_version") ?? "TLSv1.2") === "TLSv1.3" ? "TLSv1.3" : "TLSv1.2";

  db()
    .prepare(
      `UPDATE edge_domain_settings
          SET ssl_mode = ?,
              always_use_https = ?,
              hsts_enabled = ?,
              min_tls_version = ?,
              updated_at = datetime('now')
        WHERE LOWER(domain) = LOWER(?)`,
    )
    .run(
      sslMode,
      fd.get("always_use_https") === "on" ? 1 : 0,
      fd.get("hsts_enabled") === "on" ? 1 : 0,
      minTls,
      domain,
    );

  writeAudit({
    actorId: s.userId,
    action: "edge.ssl.config",
    target: domain,
    result: "ok",
    message: `mode=${sslMode} tls=${minTls}`,
  });
  revalidatePath("/edge");
  return { ok: true, message: `Edge SSL/TLS settings saved for ${domain}.` };
}

export async function issueOriginCertAction(
  _prev: EdgeActionResult<{ certPem: string; privateKeyPem: string; fingerprint: string }> | null,
  fd: FormData,
): Promise<EdgeActionResult<{ certPem: string; privateKeyPem: string; fingerprint: string }>> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  const hostnamesRaw = String(fd.get("hostnames") ?? `${domain}, *.${domain}`).trim();
  const hostnames = hostnamesRaw
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  if (hostnames.length === 0) hostnames.push(domain, `*.${domain}`);
  const yearsRaw = Number(fd.get("validity_years") ?? 15);
  const validityYears = [5, 10, 15].includes(yearsRaw) ? yearsRaw : 15;

  const generated = generateOriginCertificatePem(domain, hostnames, validityYears);
  db()
    .prepare(
      `INSERT INTO edge_origin_certs (domain, hostnames, validity_years, fingerprint, cert_pem, expires_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(domain, hostnames.join(", "), validityYears, generated.fingerprint, generated.certPem, generated.expiresAt);

  writeAudit({
    actorId: s.userId,
    action: "edge.origin_ca.issue",
    target: domain,
    result: "ok",
    message: `${validityYears}y fp=${generated.fingerprint}`,
  });
  revalidatePath("/edge");
  return {
    ok: true,
    data: {
      certPem: generated.certPem,
      privateKeyPem: generated.privateKeyPem,
      fingerprint: generated.fingerprint,
    },
    message: `Issued ${validityYears}-year Paix Origin CA certificate for ${domain}.`,
  };
}

export async function deleteOriginCertAction(id: number): Promise<EdgeActionResult> {
  const s = await requireSession();
  const row = db().prepare(`SELECT domain FROM edge_origin_certs WHERE id = ?`).get(id) as
    | { domain: string }
    | undefined;
  if (!row) return { ok: false, error: "Origin certificate not found." };
  const access = checkEdgeDomainAccess(s, row.domain);
  if (!access.ok) return access;

  db().prepare(`DELETE FROM edge_origin_certs WHERE id = ?`).run(id);
  revalidatePath("/edge");
  return { ok: true };
}

export async function createEdgeTunnelAction(
  _prev: EdgeActionResult<{ token: string }> | null,
  fd: FormData,
): Promise<EdgeActionResult<{ token: string }>> {
  const s = await requireSession();
  const susp = getTenantAccountStatus(s);
  if (susp.suspended) return { ok: false, error: susp.reason || "Account suspended." };
  if (!hasPermission(s, "domains") && !isAdminRole(s.role)) {
    return { ok: false, error: "Forbidden." };
  }

  const name = String(fd.get("name") ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 64);
  const hostname = cleanDomain(String(fd.get("hostname") ?? ""));
  const localTarget = String(fd.get("local_target") ?? "http://127.0.0.1:80").trim().slice(0, 120);
  const transportRaw = String(fd.get("transport") ?? "wireguard_mesh").trim();
  const transport = ["wireguard_mesh", "ssh_reverse", "quic_relay"].includes(transportRaw)
    ? transportRaw
    : "wireguard_mesh";

  if (!name) return { ok: false, error: "Tunnel name is required." };
  if (!isSafeDomain(hostname) || !isDomainAllowed(s, hostname)) {
    return { ok: false, error: "Valid managed hostname is required." };
  }

  const token = `paix_tun_${crypto.randomBytes(12).toString("hex")}`;
  db()
    .prepare(
      `INSERT INTO edge_tunnels (name, hostname, local_target, transport, tunnel_token, status)
       VALUES (?, ?, ?, ?, ?, 'active')`,
    )
    .run(name, hostname, localTarget, transport, token);

  writeAudit({
    actorId: s.userId,
    action: "edge.tunnel.create",
    target: `${name}:${hostname}`,
    result: "ok",
    message: transport,
  });
  revalidatePath("/edge");
  return {
    ok: true,
    data: { token },
    message: `Self-hosted Paix Edge Tunnel "${name}" created (Zero Cloudflare required).`,
  };
}

export async function toggleEdgeTunnelAction(id: number, active: boolean): Promise<EdgeActionResult> {
  const s = await requireSession();
  const row = db().prepare(`SELECT hostname FROM edge_tunnels WHERE id = ?`).get(id) as
    | { hostname: string }
    | undefined;
  if (!row) return { ok: false, error: "Tunnel not found." };
  const access = checkEdgeDomainAccess(s, row.hostname);
  if (!access.ok) return access;

  db()
    .prepare(
      `UPDATE edge_tunnels SET status = ?, last_heartbeat_at = datetime('now') WHERE id = ?`,
    )
    .run(active ? "active" : "paused", id);
  revalidatePath("/edge");
  return { ok: true };
}

export async function deleteEdgeTunnelAction(id: number): Promise<EdgeActionResult> {
  const s = await requireSession();
  const row = db().prepare(`SELECT name, hostname FROM edge_tunnels WHERE id = ?`).get(id) as
    | { name: string; hostname: string }
    | undefined;
  if (!row) return { ok: false, error: "Tunnel not found." };
  const access = checkEdgeDomainAccess(s, row.hostname);
  if (!access.ok) return access;

  db().prepare(`DELETE FROM edge_tunnels WHERE id = ?`).run(id);
  writeAudit({
    actorId: s.userId,
    action: "edge.tunnel.delete",
    target: row.name,
    result: "ok",
  });
  revalidatePath("/edge");
  return { ok: true };
}

export async function exportBindZoneAction(
  domainRaw: string,
): Promise<EdgeActionResult<{ bindText: string }>> {
  const s = await requireSession();
  const domain = cleanDomain(domainRaw);
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  const records = await agent.dns.listRecords(domain).catch(() => []);
  const bindText = exportBindZoneFile(domain, records);
  return { ok: true, data: { bindText } };
}

export async function importBindZoneAction(
  _prev: EdgeActionResult<{ imported: number }> | null,
  fd: FormData,
): Promise<EdgeActionResult<{ imported: number }>> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  const bindText = String(fd.get("bind_text") ?? "").trim();
  if (!bindText) return { ok: false, error: "Paste BIND zone records exported from Cloudflare or your registrar." };

  const zones = await agent.dns.listZones().catch(() => []);
  if (!zones.some((z) => z.name === domain)) {
    await agent.dns.createZone(domain).catch(() => null);
    db().prepare(`INSERT OR IGNORE INTO domains (name) VALUES (?)`).run(domain);
  }

  const parsed = parseBindZoneRecords(domain, bindText);
  if (parsed.length === 0) {
    return { ok: false, error: "No valid A/AAAA/CNAME/MX/TXT/NS/SRV/CAA records found in BIND input." };
  }

  let imported = 0;
  for (const r of parsed.slice(0, 100)) {
    const res = await agent.dns
      .createRecord(domain, {
        name: r.name,
        type: r.type,
        content: r.content,
        ttl: r.ttl,
        prio: r.prio,
      })
      .catch(() => null);
    if (res) imported++;
  }

  writeAudit({
    actorId: s.userId,
    action: "edge.dns.import_bind",
    target: domain,
    result: "ok",
    message: `imported=${imported}`,
  });
  revalidatePath("/edge");
  revalidatePath(`/domains/${domain}`);
  return {
    ok: true,
    data: { imported },
    message: `Imported ${imported} DNS record(s) directly into Paix PowerDNS for ${domain}.`,
  };
}

export async function simulateEdgeRequestAction(
  _prev: EdgeActionResult<WafProbeDecision> | null,
  fd: FormData,
): Promise<EdgeActionResult<WafProbeDecision>> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = checkEdgeDomainAccess(s, domain);
  if (!access.ok) return access;

  const settings = getOrInitEdgeDomainSettings(domain);
  const wafRules = db()
    .prepare(`SELECT * FROM edge_waf_rules WHERE LOWER(domain) = LOWER(?) ORDER BY priority ASC`)
    .all(domain) as EdgeWafRule[];
  const pageRules = db()
    .prepare(`SELECT * FROM edge_page_rules WHERE LOWER(domain) = LOWER(?) ORDER BY priority ASC`)
    .all(domain) as EdgePageRule[];

  const ip = String(fd.get("ip") ?? "41.59.22.10").trim();
  const country = String(fd.get("country") ?? "TZ").trim().toUpperCase().slice(0, 2);
  const path = String(fd.get("path") ?? "/").trim() || "/";
  const userAgent = String(fd.get("user_agent") ?? "Mozilla/5.0").trim();
  const method = String(fd.get("method") ?? "GET").trim().toUpperCase();

  const decision = evaluateEdgeRequest(domain, settings, wafRules, pageRules, {
    ip,
    country,
    path,
    userAgent,
    method,
  });

  const actionTag =
    decision.decision === "BLOCK_403"
      ? "blocked"
      : decision.decision === "JS_CHALLENGE"
        ? "challenged"
        : decision.decision === "RATE_LIMIT_429"
          ? "rate_limited"
          : decision.decision === "CACHE_HIT"
            ? "cached"
            : null;

  if (actionTag) {
    db()
      .prepare(
        `INSERT INTO edge_security_events (domain, client_ip, country, action, rule_name, path)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(domain, ip, country, actionTag, decision.ruleName, path);

    const matchedRule = wafRules.find((r) => r.name === decision.ruleName);
    if (matchedRule) {
      db().prepare(`UPDATE edge_waf_rules SET hits = hits + 1 WHERE id = ?`).run(matchedRule.id);
    }
  }

  revalidatePath("/edge");
  return { ok: true, data: decision };
}
