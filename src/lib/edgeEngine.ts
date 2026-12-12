import "server-only";
import crypto from "node:crypto";
import type { RecordRow } from "./agent";
import { db } from "./db";

export type EdgeSecurityLevel = "off" | "low" | "medium" | "high" | "under_attack";
export type EdgeCacheLevel = "bypass" | "standard" | "aggressive" | "cache_everything";
export type EdgeSslMode = "off" | "flexible" | "full" | "full_strict";

export type EdgeDomainSettings = {
  domain: string;
  proxy_enabled: number;
  under_attack_mode: number;
  security_level: EdgeSecurityLevel;
  waf_owasp_enabled: number;
  bot_fight_enabled: number;
  ddos_rate_limit_rpm: number;
  ddos_burst: number;
  cache_level: EdgeCacheLevel;
  edge_cache_ttl_sec: number;
  browser_cache_ttl_sec: number;
  dev_mode_until: string | null;
  brotli_enabled: number;
  gzip_enabled: number;
  minify_html: number;
  minify_css: number;
  minify_js: number;
  http3_quic: number;
  early_hints: number;
  ssl_mode: EdgeSslMode;
  always_use_https: number;
  hsts_enabled: number;
  hsts_max_age: number;
  min_tls_version: string;
  always_online: number;
  last_purged_at: string | null;
  updated_at: string;
};

export type EdgeWafRule = {
  id: number;
  domain: string;
  name: string;
  field: string;
  operator: string;
  value: string;
  action: string;
  priority: number;
  enabled: number;
  hits: number;
  created_at: string;
};

export type EdgePageRule = {
  id: number;
  domain: string;
  url_pattern: string;
  rule_type: string;
  target_value: string;
  priority: number;
  enabled: number;
  created_at: string;
};

export type EdgeOriginCert = {
  id: number;
  domain: string;
  hostnames: string;
  validity_years: number;
  fingerprint: string;
  cert_pem: string;
  expires_at: string;
  created_at: string;
};

export type EdgeTunnel = {
  id: number;
  name: string;
  hostname: string;
  local_target: string;
  transport: string;
  tunnel_token: string;
  status: string;
  last_heartbeat_at: string;
  created_at: string;
};

export type EdgeSecurityEvent = {
  id: number;
  domain: string;
  client_ip: string;
  country: string;
  action: string;
  rule_name: string;
  path: string;
  ts: string;
};

export function getOrInitEdgeDomainSettings(domain: string): EdgeDomainSettings {
  const existing = db()
    .prepare(`SELECT * FROM edge_domain_settings WHERE LOWER(domain) = LOWER(?)`)
    .get(domain) as EdgeDomainSettings | undefined;
  if (existing) return existing;

  db()
    .prepare(`INSERT OR IGNORE INTO edge_domain_settings (domain) VALUES (?)`)
    .run(domain.toLowerCase());
  return db()
    .prepare(`SELECT * FROM edge_domain_settings WHERE LOWER(domain) = LOWER(?)`)
    .get(domain) as EdgeDomainSettings;
}

export type WafProbeInput = {
  ip: string;
  country: string;
  path: string;
  userAgent: string;
  method: string;
};

export type WafProbeDecision = {
  decision: "ALLOW" | "CACHE_HIT" | "JS_CHALLENGE" | "BLOCK_403" | "RATE_LIMIT_429" | "REDIRECT_301" | "REDIRECT_302";
  ruleName: string;
  details: string;
};

const OWASP_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "OWASP SQL Injection", regex: /(\bunion\b.*\bselect\b|'\s*or\s*'1'='1|--\s*$|;\s*drop\s+table)/i },
  { label: "OWASP Cross-Site Scripting (XSS)", regex: /(<script\b|javascript:|onerror\s*=|onload\s*=)/i },
  { label: "OWASP Path Traversal / LFI", regex: /(\.\.\/|\.\.\\|\/etc\/passwd|\/proc\/self|wp-config\.php|\.env$)/i },
];

const BAD_BOT_PATTERN = /(sqlmap|nikto|masscan|acunetix|zgrab|wpscan|dirbuster|nmap|nessus|python-requests\/0)/i;

function matchPattern(pattern: string, hostAndPath: string): boolean {
  const clean = pattern.trim().replace(/^https?:\/\//i, "");
  if (!clean) return false;
  const escaped = clean
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(hostAndPath);
}

function matchWafCondition(rule: EdgeWafRule, input: WafProbeInput): boolean {
  const actual =
    rule.field === "country"
      ? input.country
      : rule.field === "ip"
        ? input.ip
        : rule.field === "uri_path"
          ? input.path
          : rule.field === "user_agent"
            ? input.userAgent
            : rule.field === "method"
              ? input.method
              : "";

  const a = actual.toLowerCase();
  const candidates = rule.value
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

  if (candidates.length === 0) return false;

  switch (rule.operator) {
    case "equals":
      return candidates.some((v) => a === v);
    case "not_equals":
      return candidates.every((v) => a !== v);
    case "starts_with":
      return candidates.some((v) => a.startsWith(v));
    case "in_list":
      return candidates.includes(a);
    case "contains":
    default:
      return candidates.some((v) => a.includes(v));
  }
}

export function evaluateEdgeRequest(
  domain: string,
  settings: EdgeDomainSettings,
  wafRules: EdgeWafRule[],
  pageRules: EdgePageRule[],
  input: WafProbeInput,
): WafProbeDecision {
  if (!settings.proxy_enabled) {
    return {
      decision: "ALLOW",
      ruleName: "DNS-Only Mode",
      details: "Paix Edge Proxy is disabled for this zone; traffic routes directly to origin.",
    };
  }

  const hostAndPath = `${domain}${input.path.startsWith("/") ? input.path : `/${input.path}`}`;

  for (const pr of pageRules) {
    if (!pr.enabled) continue;
    if (matchPattern(pr.url_pattern, hostAndPath)) {
      if (pr.rule_type === "forward_301") {
        return {
          decision: "REDIRECT_301",
          ruleName: `Page Rule #${pr.id} (301 Redirect)`,
          details: `Redirects to ${pr.target_value || "/"}`,
        };
      }
      if (pr.rule_type === "forward_302") {
        return {
          decision: "REDIRECT_302",
          ruleName: `Page Rule #${pr.id} (302 Redirect)`,
          details: `Temporarily redirects to ${pr.target_value || "/"}`,
        };
      }
      if (pr.rule_type === "maintenance") {
        return {
          decision: "BLOCK_403",
          ruleName: `Page Rule #${pr.id} (Maintenance Page)`,
          details: pr.target_value || "Site undergoing scheduled maintenance.",
        };
      }
    }
  }

  for (const rule of wafRules) {
    if (!rule.enabled) continue;
    if (matchWafCondition(rule, input)) {
      if (rule.action === "allow") {
        return {
          decision: "ALLOW",
          ruleName: rule.name,
          details: "Explicitly allowed by custom WAF rule.",
        };
      }
      if (rule.action === "js_challenge") {
        return {
          decision: "JS_CHALLENGE",
          ruleName: rule.name,
          details: `Matched ${rule.field} ${rule.operator} "${rule.value}".`,
        };
      }
      if (rule.action === "rate_limit") {
        return {
          decision: "RATE_LIMIT_429",
          ruleName: rule.name,
          details: `Matched rate-limit rule (${settings.ddos_rate_limit_rpm} req/min).`,
        };
      }
      if (rule.action === "block") {
        return {
          decision: "BLOCK_403",
          ruleName: rule.name,
          details: `Blocked by custom WAF rule (${rule.field} ${rule.operator} "${rule.value}").`,
        };
      }
    }
  }

  if (settings.waf_owasp_enabled) {
    const inspectTarget = `${input.path} ${input.userAgent}`;
    for (const sig of OWASP_PATTERNS) {
      if (sig.regex.test(inspectTarget)) {
        return {
          decision: "BLOCK_403",
          ruleName: sig.label,
          details: `Blocked malicious request signature on ${input.path}.`,
        };
      }
    }
  }

  if (settings.bot_fight_enabled && BAD_BOT_PATTERN.test(input.userAgent)) {
    return {
      decision: "BLOCK_403",
      ruleName: "Bot Fight Mode",
      details: `Blocked automated scanner User-Agent "${input.userAgent}".`,
    };
  }

  if (settings.under_attack_mode || settings.security_level === "under_attack") {
    return {
      decision: "JS_CHALLENGE",
      ruleName: "I'm Under Attack Mode",
      details: "Browser integrity & cookie challenge issued before forwarding to origin.",
    };
  }

  const devActive =
    settings.dev_mode_until !== null && Date.parse(settings.dev_mode_until) > Date.now();

  if (!devActive && settings.cache_level !== "bypass") {
    const staticAsset = /\.(css|js|png|jpg|jpeg|webp|svg|woff2?|ico)$/i.test(input.path);
    if (staticAsset || settings.cache_level === "cache_everything") {
      return {
        decision: "CACHE_HIT",
        ruleName: `Edge Cache (${settings.cache_level})`,
        details: `Served directly from Nginx micro-cache (TTL ${settings.edge_cache_ttl_sec}s, Brotli=${settings.brotli_enabled ? "on" : "off"}).`,
      };
    }
  }

  return {
    decision: "ALLOW",
    ruleName: "Origin Pass-Through",
    details: devActive
      ? "Development Mode active — cache bypassed cleanly to origin."
      : "Request passed all WAF & Bot checks and reached origin.",
  };
}

export function renderNginxEdgeConfig(
  domain: string,
  settings: EdgeDomainSettings,
  wafRules: EdgeWafRule[],
  pageRules: EdgePageRule[],
): string {
  const safeZone = domain.replace(/[^a-z0-9]/gi, "_");
  const rpm = Math.max(10, settings.ddos_rate_limit_rpm);
  const burst = Math.max(5, settings.ddos_burst);
  const devActive =
    settings.dev_mode_until !== null && Date.parse(settings.dev_mode_until) > Date.now();

  const lines: string[] = [
    `# Paix Edge Drop-In Config for ${domain} (Zero-Cloudflare Built-in CDN/WAF)`,
    `# Place under /etc/nginx/conf.d/edge-${domain}.conf`,
    `limit_req_zone $binary_remote_addr zone=edge_${safeZone}:10m rate=${rpm}r/m;`,
    ``,
    `server {`,
    `    server_name ${domain} www.${domain};`,
    settings.http3_quic
      ? `    listen 443 quic reuseport;\n    listen 443 ssl http2;\n    add_header Alt-Svc 'h3=":443"; ma=86400' always;`
      : `    listen 443 ssl http2;`,
    `    ssl_protocols ${settings.min_tls_version === "TLSv1.3" ? "TLSv1.3" : "TLSv1.2 TLSv1.3"};`,
  ];

  if (settings.always_use_https) {
    lines.push(`    # Always Use HTTPS`);
    lines.push(`    if ($scheme = http) { return 301 https://$host$request_uri; }`);
  }
  if (settings.hsts_enabled) {
    lines.push(
      `    add_header Strict-Transport-Security "max-age=${settings.hsts_max_age}; includeSubDomains" always;`,
    );
  }
  if (settings.gzip_enabled) {
    lines.push(`    gzip on;`);
    lines.push(`    gzip_types text/plain text/css application/json application/javascript text/xml application/xml;`);
  }
  if (settings.brotli_enabled) {
    lines.push(`    # Brotli edge compression (ngx_brotli)`);
    lines.push(`    brotli on;`);
    lines.push(`    brotli_comp_level 6;`);
  }
  if (settings.early_hints) {
    lines.push(`    early_hints on;`);
  }

  lines.push(``);
  lines.push(`    # DDoS & Rate Limit Shield`);
  lines.push(`    limit_req zone=edge_${safeZone} burst=${burst} nodelay;`);
  lines.push(`    limit_req_status 429;`);

  if (settings.waf_owasp_enabled) {
    lines.push(``);
    lines.push(`    # OWASP Core WAF Shields (SQLi / LFI / Traversal)`);
    lines.push(`    if ($query_string ~* "(union.*select|drop\\s+table|<script|\\.{2}/)") { return 403; }`);
    lines.push(`    location ~* (\\.env|wp-config\\.php|\\.git) { deny all; return 403; }`);
  }

  if (settings.bot_fight_enabled) {
    lines.push(`    if ($http_user_agent ~* "(sqlmap|nikto|masscan|acunetix|zgrab|wpscan)") { return 403; }`);
  }

  for (const r of wafRules.filter((x) => x.enabled)) {
    const valRegex = r.value
      .split(",")
      .map((s) => s.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .filter(Boolean)
      .join("|");
    if (!valRegex) continue;
    const statusCode = r.action === "rate_limit" ? 429 : r.action === "js_challenge" ? 503 : 403;
    if (r.field === "ip") {
      lines.push(`    # WAF: ${r.name}`);
      for (const ipItem of r.value.split(",").map((s) => s.trim()).filter(Boolean)) {
        lines.push(r.action === "allow" ? `    allow ${ipItem};` : `    deny ${ipItem};`);
      }
    } else if (r.field === "user_agent") {
      lines.push(`    # WAF: ${r.name}`);
      lines.push(`    if ($http_user_agent ~* "(${valRegex})") { return ${statusCode}; }`);
    } else if (r.field === "uri_path") {
      lines.push(`    # WAF: ${r.name}`);
      lines.push(`    location ~* "^(${valRegex})" { return ${statusCode}; }`);
    }
  }

  for (const pr of pageRules.filter((x) => x.enabled)) {
    const pathPart = pr.url_pattern.replace(/^[^/]+/, "") || "/";
    if (pr.rule_type === "forward_301" || pr.rule_type === "forward_302") {
      const code = pr.rule_type === "forward_301" ? 301 : 302;
      lines.push(`    location ~* "^${pathPart.replace(/\*/g, ".*")}$" { return ${code} ${pr.target_value}; }`);
    } else if (pr.rule_type === "security_header" && pr.target_value.includes(":")) {
      const [hKey, ...rest] = pr.target_value.split(":");
      lines.push(`    add_header ${hKey.trim()} "${rest.join(":").trim()}" always;`);
    }
  }

  lines.push(``);
  lines.push(`    location / {`);
  if (!devActive && settings.cache_level !== "bypass" && settings.proxy_enabled) {
    lines.push(`        proxy_cache paix_cache;`);
    lines.push(`        proxy_cache_valid 200 301 302 ${settings.edge_cache_ttl_sec}s;`);
    if (settings.always_online) {
      lines.push(`        proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;`);
    }
    lines.push(`        add_header X-Paix-Cache $upstream_cache_status always;`);
  } else {
    lines.push(`        # Edge cache bypassed (${devActive ? "Development Mode active" : settings.cache_level})`);
    lines.push(`        add_header X-Paix-Cache "BYPASS" always;`);
  }
  lines.push(`        add_header X-Paix-Edge "${settings.proxy_enabled ? "PROXIED" : "DNS-ONLY"}" always;`);
  lines.push(`        proxy_pass http://127.0.0.1:8080;`);
  lines.push(`        proxy_set_header Host $host;`);
  lines.push(`        proxy_set_header X-Real-IP $remote_addr;`);
  lines.push(`        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`);
  lines.push(`        proxy_set_header X-Forwarded-Proto $scheme;`);
  lines.push(`    }`);
  lines.push(`}`);
  return lines.join("\n");
}

export function exportBindZoneFile(zone: string, records: RecordRow[]): string {
  const cleanZone = zone.replace(/\.$/, "");
  const header = [
    `; BIND Zone Export for ${cleanZone} — Generated by Paix Panel Edge DNS`,
    `$ORIGIN ${cleanZone}.`,
    `$TTL 300`,
    `@ IN SOA ns1.${cleanZone}. hostmaster.${cleanZone}. (${Math.floor(Date.now() / 1000)} 7200 1800 1209600 300)`,
    ``,
  ];
  const lines = records.map((r) => {
    const fqdn = r.name.endsWith(".") ? r.name : `${r.name}.`;
    const prio = r.type === "MX" || r.type === "SRV" ? `${r.prio ?? 10} ` : "";
    const content =
      r.type === "TXT" && !r.content.startsWith('"')
        ? `"${r.content.replace(/"/g, '\\"')}"`
        : r.content;
    return `${fqdn}\t${r.ttl}\tIN\t${r.type}\t${prio}${content}`;
  });
  return [...header, ...lines].join("\n");
}

export type ParsedBindRecord = {
  name: string;
  type: string;
  content: string;
  ttl: number;
  prio: number;
};

export function parseBindZoneRecords(zone: string, rawText: string): ParsedBindRecord[] {
  const cleanZone = zone.toLowerCase().replace(/\.$/, "");
  const allowedTypes = new Set(["A", "AAAA", "CNAME", "MX", "TXT", "NS", "SRV", "CAA"]);
  const out: ParsedBindRecord[] = [];
  let defaultTtl = 300;

  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.replace(/;.*$/, "").trim();
    if (!line) continue;
    if (line.toUpperCase().startsWith("$TTL")) {
      const m = line.match(/\$TTL\s+(\d+)/i);
      if (m) defaultTtl = Math.max(60, Number(m[1]));
      continue;
    }
    if (line.startsWith("$ORIGIN")) continue;

    const tokens = line.match(/(?:[^\s"]+|"[^"]*")+/g);
    if (!tokens || tokens.length < 4) continue;

    let idx = 0;
    const rawName = tokens[idx++]!;
    let ttl = defaultTtl;
    if (/^\d+$/.test(tokens[idx] ?? "")) {
      ttl = Number(tokens[idx++]!);
    }
    if ((tokens[idx] ?? "").toUpperCase() === "IN") {
      idx++;
    }
    if (/^\d+$/.test(tokens[idx] ?? "")) {
      ttl = Number(tokens[idx++]!);
    }
    const type = (tokens[idx++] ?? "").toUpperCase();
    if (!allowedTypes.has(type) || idx >= tokens.length) continue;

    let prio = 0;
    if (type === "MX" || type === "SRV") {
      if (/^\d+$/.test(tokens[idx] ?? "")) {
        prio = Number(tokens[idx++]!);
      }
    }
    const content = tokens
      .slice(idx)
      .join(" ")
      .replace(/^"|"$/g, "")
      .trim();
    if (!content) continue;

    let fqdn = rawName.replace(/\.$/, "");
    if (fqdn === "@") fqdn = cleanZone;
    else if (!fqdn.endsWith(cleanZone) && !fqdn.includes(".")) fqdn = `${fqdn}.${cleanZone}`;

    out.push({ name: fqdn, type, content, ttl, prio });
  }
  return out;
}

// ─── Self-Contained X.509 Origin CA Certificate Builder ─────────────────────

function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSeq(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInt(buf: Buffer): Buffer {
  let b = buf;
  while (b.length > 1 && b[0] === 0 && (b[1]! & 0x80) === 0) {
    b = b.subarray(1);
  }
  if (b[0]! & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return derTag(0x02, b);
}

function derBitString(buf: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0]), buf]));
}

function derOid(oidNums: number[]): Buffer {
  const bytes: number[] = [oidNums[0]! * 40 + oidNums[1]!];
  for (let i = 2; i < oidNums.length; i++) {
    let v = oidNums[i]!;
    const enc: number[] = [v & 0x7f];
    while (v >= 0x80) {
      v >>= 7;
      enc.unshift((v & 0x7f) | 0x80);
    }
    bytes.push(...enc);
  }
  return derTag(0x06, Buffer.from(bytes));
}

function derUtcTime(date: Date): Buffer {
  const yy = String(date.getUTCFullYear() % 100).padStart(2, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, "ascii"));
}

function derGenTime(date: Date): Buffer {
  const yyyy = String(date.getUTCFullYear()).padStart(4, "0");
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mi = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return derTag(0x18, Buffer.from(`${yyyy}${mm}${dd}${hh}${mi}${ss}Z`, "ascii"));
}

function derTime(date: Date): Buffer {
  return date.getUTCFullYear() >= 2050 ? derGenTime(date) : derUtcTime(date);
}

export function generateOriginCertificatePem(
  domain: string,
  hostnamesList: string[],
  validityYears: number,
): { certPem: string; privateKeyPem: string; fingerprint: string; expiresAt: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  const now = new Date();
  const expires = new Date(now);
  expires.setUTCFullYear(expires.getUTCFullYear() + validityYears);

  const sha256RsaOid = derSeq(derOid([1, 2, 840, 113549, 1, 1, 11]), derTag(0x05, Buffer.alloc(0)));
  const serial = derInt(crypto.randomBytes(12));
  const version = derTag(0xa0, derInt(Buffer.from([2])));

  const cnAttr = (val: string) =>
    derSet(derSeq(derOid([2, 5, 4, 3]), derTag(0x0c, Buffer.from(val, "utf8"))));
  const orgAttr = (val: string) =>
    derSet(derSeq(derOid([2, 5, 4, 10]), derTag(0x0c, Buffer.from(val, "utf8"))));

  const issuer = derSeq(orgAttr("Paix Edge Origin CA"), cnAttr("Paix Edge Origin Root"));
  const subject = derSeq(orgAttr("Paix Panel Hosted Origin"), cnAttr(domain));
  const validity = derSeq(derTime(now), derTime(expires));

  const sanNames = hostnamesList.map((h) => derTag(0x82, Buffer.from(h.trim(), "ascii")));
  const sanExt = derSeq(derOid([2, 5, 29, 17]), derTag(0x04, derSeq(...sanNames)));
  const extensions = derTag(0xa3, derSeq(sanExt));

  const tbs = derSeq(version, serial, sha256RsaOid, issuer, validity, subject, publicKey as Buffer, extensions);
  const signer = crypto.createSign("SHA256");
  signer.update(tbs);
  const signature = signer.sign(privateKey);

  const certDer = derSeq(tbs, sha256RsaOid, derBitString(signature));
  const b64 = certDer.toString("base64").match(/.{1,64}/g)?.join("\n") ?? "";
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;

  const fp = crypto
    .createHash("sha256")
    .update(certDer)
    .digest("hex")
    .toUpperCase()
    .match(/.{2}/g)!
    .slice(0, 16)
    .join(":");

  return {
    certPem,
    privateKeyPem: String(privateKey),
    fingerprint: fp,
    expiresAt: expires.toISOString().slice(0, 19).replace("T", " "),
  };
}
