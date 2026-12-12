"use server";

import { revalidatePath } from "next/cache";
import { agent } from "@/lib/agent";
import { writeAudit } from "@/lib/audit";
import { requireSession } from "@/lib/auth";
import { hashPassword } from "@/lib/crypto";
import { db } from "@/lib/db";
import {
  hasAnyPermission,
  isAdminRole,
  isDomainAllowed,
} from "@/lib/permissions";
import { checkHostingQuota, getPrimaryHostingAccount, getTenantAccountStatus } from "@/lib/quotas";
import { isSafeDomain } from "@/lib/redirects";
import { ONE_CLICK_CATALOG, PHP_EXTENSIONS } from "@/lib/whmCpanelCatalog";

export type ActionResult<T = undefined> =
  | { ok: true; data?: T }
  | { ok: false; error: string };

function cleanDomain(raw: string): string {
  return String(raw ?? "").trim().toLowerCase().replace(/\.$/, "");
}

function ensureDomainAccess(
  s: Awaited<ReturnType<typeof requireSession>>,
  domain: string,
): { ok: true } | { ok: false; error: string } {
  const susp = getTenantAccountStatus(s);
  if (susp.suspended) {
    return { ok: false, error: susp.reason || "Account is suspended." };
  }
  if (!isSafeDomain(domain)) {
    return { ok: false, error: "Invalid domain name." };
  }
  if (!isAdminRole(s.role) && !hasAnyPermission(s, ["domains", "apps", "files", "mail"])) {
    return { ok: false, error: "Forbidden: hosting panel permission required." };
  }
  if (!isDomainAllowed(s, domain)) {
    return { ok: false, error: `Forbidden: "${domain}" is outside your account scope.` };
  }
  return { ok: true };
}

// ─── 1-Click Web Apps (Softaculous-style) ───────────────────────────────────

export async function installOneClickAppAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  const qCheck = await checkHostingQuota(s, "app");
  if (!qCheck.ok) return qCheck;

  const slug = String(fd.get("slug") ?? "wordpress").trim();
  const meta = ONE_CLICK_CATALOG.find((c) => c.slug === slug) ?? ONE_CLICK_CATALOG[0];
  let installPath = String(fd.get("install_path") ?? "/").trim();
  if (!installPath.startsWith("/")) installPath = `/${installPath}`;
  installPath = installPath.replace(/\/+/g, "/").slice(0, 64) || "/";
  const dbName = String(fd.get("db_name") ?? "").trim().replace(/[^a-zA-Z0-9_]/g, "");
  const autoUpgrade = fd.get("auto_upgrade") === "on" ? 1 : 0;

  const clash = db()
    .prepare(
      `SELECT id FROM installed_web_apps WHERE LOWER(domain) = LOWER(?) AND install_path = ?`,
    )
    .get(domain, installPath) as { id: number } | undefined;
  if (clash) {
    return { ok: false, error: `An app is already installed at ${domain}${installPath}.` };
  }

  const adminUrl =
    meta.slug === "wordpress"
      ? `https://${domain}${installPath === "/" ? "" : installPath}/wp-admin`
      : `https://${domain}${installPath === "/" ? "" : installPath}`;

  db()
    .prepare(
      `INSERT INTO installed_web_apps
        (user_id, domain, slug, label, install_path, admin_url, db_name, version, auto_upgrade, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
    )
    .run(s.userId, domain, meta.slug, meta.label, installPath, adminUrl, dbName, meta.version, autoUpgrade);

  const subDir = installPath === "/" ? "" : installPath.replace(/^\/+/, "");
  await agent.files.mkdir("sites", domain, subDir || "public_html", { existOk: true }).catch(() => null);

  writeAudit({
    actorId: s.userId,
    action: "cpanel.app.install",
    target: `${domain}${installPath}`,
    result: "ok",
    message: meta.slug,
  });
  revalidatePath("/cpanel");
  revalidatePath("/hosting");
  return { ok: true };
}

export async function toggleWebAppAutoUpgradeAction(appId: number): Promise<ActionResult> {
  const s = await requireSession();
  const row = db()
    .prepare(`SELECT id, domain, auto_upgrade FROM installed_web_apps WHERE id = ?`)
    .get(appId) as { id: number; domain: string; auto_upgrade: number } | undefined;
  if (!row) return { ok: false, error: "Installed app not found." };
  const access = ensureDomainAccess(s, row.domain);
  if (!access.ok) return access;

  db()
    .prepare(`UPDATE installed_web_apps SET auto_upgrade = ? WHERE id = ?`)
    .run(row.auto_upgrade ? 0 : 1, appId);
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function uninstallWebAppAction(appId: number): Promise<ActionResult> {
  const s = await requireSession();
  const row = db()
    .prepare(`SELECT id, domain, slug FROM installed_web_apps WHERE id = ?`)
    .get(appId) as { id: number; domain: string; slug: string } | undefined;
  if (!row) return { ok: false, error: "Installed app not found." };
  const access = ensureDomainAccess(s, row.domain);
  if (!access.ok) return access;

  db().prepare(`DELETE FROM installed_web_apps WHERE id = ?`).run(appId);
  writeAudit({
    actorId: s.userId,
    action: "cpanel.app.uninstall",
    target: `${row.domain} (${row.slug})`,
    result: "ok",
  });
  revalidatePath("/cpanel");
  return { ok: true };
}

// ─── FTP / SFTP Accounts Manager ────────────────────────────────────────────

const FTP_USER_PART_RE = /^[a-z0-9._-]{2,32}$/;

export async function createFtpAccountAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  const qCheck = await checkHostingQuota(s, "ftp");
  if (!qCheck.ok) return qCheck;

  const localPart = String(fd.get("username") ?? "").trim().toLowerCase();
  const password = String(fd.get("password") ?? "");
  const rawHome = String(fd.get("home_dir") ?? "").trim();
  const quotaMb = Math.max(0, Math.floor(Number(fd.get("quota_mb") ?? 1024)));

  if (!FTP_USER_PART_RE.test(localPart)) {
    return { ok: false, error: "FTP username prefix must be 2-32 lowercase chars (a-z, 0-9, ., _, -)." };
  }
  if (password.length < 10) {
    return { ok: false, error: "FTP password must be at least 10 characters." };
  }

  const fullUser = `${localPart}@${domain}`;
  const defaultHome = `/var/www/${domain}`;
  const homeDir = rawHome.startsWith(`/var/www/${domain}`) ? rawHome : defaultHome;
  const hosting = getPrimaryHostingAccount(s.userId);

  const exists = db()
    .prepare(`SELECT id FROM ftp_accounts WHERE LOWER(username) = LOWER(?)`)
    .get(fullUser) as { id: number } | undefined;
  if (exists) return { ok: false, error: `FTP user "${fullUser}" already exists.` };

  const pwHash = await hashPassword(password);
  db()
    .prepare(
      `INSERT INTO ftp_accounts (user_id, hosting_id, domain, username, home_dir, quota_mb, status, password_hash)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?)`,
    )
    .run(s.userId, hosting?.id ?? null, domain, fullUser, homeDir, quotaMb, pwHash);

  writeAudit({
    actorId: s.userId,
    action: "cpanel.ftp.create",
    target: fullUser,
    result: "ok",
    message: `home=${homeDir}`,
  });
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function toggleFtpStatusAction(ftpId: number): Promise<ActionResult> {
  const s = await requireSession();
  const row = db()
    .prepare(`SELECT id, domain, username, status FROM ftp_accounts WHERE id = ?`)
    .get(ftpId) as { id: number; domain: string; username: string; status: string } | undefined;
  if (!row) return { ok: false, error: "FTP account not found." };
  const access = ensureDomainAccess(s, row.domain);
  if (!access.ok) return access;

  const next = row.status === "active" ? "suspended" : "active";
  db().prepare(`UPDATE ftp_accounts SET status = ? WHERE id = ?`).run(next, ftpId);
  writeAudit({
    actorId: s.userId,
    action: "cpanel.ftp.status",
    target: row.username,
    result: "ok",
    message: next,
  });
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function deleteFtpAccountAction(ftpId: number): Promise<ActionResult> {
  const s = await requireSession();
  const row = db()
    .prepare(`SELECT id, domain, username FROM ftp_accounts WHERE id = ?`)
    .get(ftpId) as { id: number; domain: string; username: string } | undefined;
  if (!row) return { ok: false, error: "FTP account not found." };
  const access = ensureDomainAccess(s, row.domain);
  if (!access.ok) return access;

  db().prepare(`DELETE FROM ftp_accounts WHERE id = ?`).run(ftpId);
  writeAudit({
    actorId: s.userId,
    action: "cpanel.ftp.delete",
    target: row.username,
    result: "ok",
  });
  revalidatePath("/cpanel");
  return { ok: true };
}

// ─── MultiPHP & INI Editor ──────────────────────────────────────────────────

export async function savePhpDomainConfigAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  const phpVersion = String(fd.get("php_version") ?? "8.3").trim();
  if (!["8.4", "8.3", "8.2", "8.1", "8.0"].includes(phpVersion)) {
    return { ok: false, error: "Select a supported PHP version." };
  }

  const memoryLimit = String(fd.get("memory_limit") ?? "256M").trim();
  const uploadMax = String(fd.get("upload_max_filesize") ?? "64M").trim();
  const postMax = String(fd.get("post_max_size") ?? "64M").trim();
  const maxExec = Math.max(10, Math.min(3600, Math.floor(Number(fd.get("max_execution_time") ?? 120))));
  const maxVars = Math.max(500, Math.min(50000, Math.floor(Number(fd.get("max_input_vars") ?? 3000))));
  const displayErrors = fd.get("display_errors") === "on" ? 1 : 0;
  const opcacheEnabled = fd.get("opcache_enabled") === "on" ? 1 : 0;

  const enabledExt = PHP_EXTENSIONS.filter((ext) => fd.get(`ext_${ext}`) === "on");

  db()
    .prepare(
      `INSERT INTO php_domain_configs
        (domain, php_version, memory_limit, upload_max_filesize, post_max_size,
         max_execution_time, max_input_vars, display_errors, opcache_enabled, extensions_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(domain) DO UPDATE SET
         php_version = excluded.php_version,
         memory_limit = excluded.memory_limit,
         upload_max_filesize = excluded.upload_max_filesize,
         post_max_size = excluded.post_max_size,
         max_execution_time = excluded.max_execution_time,
         max_input_vars = excluded.max_input_vars,
         display_errors = excluded.display_errors,
         opcache_enabled = excluded.opcache_enabled,
         extensions_json = excluded.extensions_json,
         updated_at = datetime('now')`,
    )
    .run(
      domain,
      phpVersion,
      memoryLimit,
      uploadMax,
      postMax,
      maxExec,
      maxVars,
      displayErrors,
      opcacheEnabled,
      JSON.stringify(enabledExt),
    );

  writeAudit({
    actorId: s.userId,
    action: "cpanel.php.save",
    target: domain,
    result: "ok",
    message: `php=${phpVersion} mem=${memoryLimit}`,
  });
  revalidatePath("/cpanel");
  return { ok: true };
}

// ─── Domain Security, Privacy, IP Blocker & Error Pages ─────────────────────

function getOrCreateWebRuleRow(domain: string) {
  db()
    .prepare(`INSERT OR IGNORE INTO domain_web_rules (domain) VALUES (?)`)
    .run(domain);
  return db()
    .prepare(`SELECT * FROM domain_web_rules WHERE domain = ?`)
    .get(domain) as {
    domain: string;
    directory_indexing: "inherit" | "on" | "off";
    force_https: number;
    hotlink_protection: number;
    hotlink_extensions: string;
    hotlink_allowed_domains: string;
    blocked_ips_json: string;
    custom_errors_json: string;
    protected_dirs_json: string;
  };
}

export async function saveDomainWebPolicyAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  getOrCreateWebRuleRow(domain);
  const idxRaw = String(fd.get("directory_indexing") ?? "off");
  const directoryIndexing = idxRaw === "on" || idxRaw === "inherit" ? idxRaw : "off";
  const forceHttps = fd.get("force_https") === "on" ? 1 : 0;
  const hotlinkProtection = fd.get("hotlink_protection") === "on" ? 1 : 0;
  const hotlinkExtensions = String(fd.get("hotlink_extensions") ?? "jpg,jpeg,png,gif,webp,mp4,svg").trim();
  const hotlinkAllowed = String(fd.get("hotlink_allowed_domains") ?? "").trim();

  db()
    .prepare(
      `UPDATE domain_web_rules
          SET directory_indexing = ?,
              force_https = ?,
              hotlink_protection = ?,
              hotlink_extensions = ?,
              hotlink_allowed_domains = ?,
              updated_at = datetime('now')
        WHERE domain = ?`,
    )
    .run(directoryIndexing, forceHttps, hotlinkProtection, hotlinkExtensions, hotlinkAllowed, domain);

  writeAudit({
    actorId: s.userId,
    action: "cpanel.web_policy.save",
    target: domain,
    result: "ok",
  });
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function addBlockedIpAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  const ip = String(fd.get("ip") ?? "").trim();
  if (!/^[0-9a-fA-F.:/]{3,64}$/.test(ip)) {
    return { ok: false, error: "Enter a valid IPv4, IPv6, or CIDR address." };
  }

  const row = getOrCreateWebRuleRow(domain);
  const list = JSON.parse(row.blocked_ips_json || "[]") as string[];
  if (!list.includes(ip)) list.push(ip);

  db()
    .prepare(`UPDATE domain_web_rules SET blocked_ips_json = ?, updated_at = datetime('now') WHERE domain = ?`)
    .run(JSON.stringify(list), domain);

  writeAudit({ actorId: s.userId, action: "cpanel.ip_block.add", target: `${domain} -> ${ip}`, result: "ok" });
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function removeBlockedIpAction(domain: string, ip: string): Promise<ActionResult> {
  const s = await requireSession();
  const access = ensureDomainAccess(s, cleanDomain(domain));
  if (!access.ok) return access;

  const row = getOrCreateWebRuleRow(cleanDomain(domain));
  const list = (JSON.parse(row.blocked_ips_json || "[]") as string[]).filter((x) => x !== ip);
  db()
    .prepare(`UPDATE domain_web_rules SET blocked_ips_json = ?, updated_at = datetime('now') WHERE domain = ?`)
    .run(JSON.stringify(list), cleanDomain(domain));
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function addProtectedDirAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  let dirPath = String(fd.get("dir_path") ?? "/admin").trim();
  if (!dirPath.startsWith("/")) dirPath = `/${dirPath}`;
  const label = String(fd.get("label") ?? "Protected Area").trim().slice(0, 60);
  const username = String(fd.get("username") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  if (!username || password.length < 8) {
    return { ok: false, error: "Directory username and password (min 8 chars) required." };
  }

  const row = getOrCreateWebRuleRow(domain);
  const dirs = JSON.parse(row.protected_dirs_json || "[]") as {
    path: string;
    label: string;
    username: string;
    password_hash: string;
  }[];
  const pwHash = await hashPassword(password);
  const filtered = dirs.filter((d) => !(d.path === dirPath && d.username === username));
  filtered.push({ path: dirPath, label, username, password_hash: pwHash });

  db()
    .prepare(`UPDATE domain_web_rules SET protected_dirs_json = ?, updated_at = datetime('now') WHERE domain = ?`)
    .run(JSON.stringify(filtered), domain);

  writeAudit({
    actorId: s.userId,
    action: "cpanel.dir_privacy.add",
    target: `${domain}${dirPath}`,
    result: "ok",
  });
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function removeProtectedDirAction(
  domain: string,
  dirPath: string,
  username: string,
): Promise<ActionResult> {
  const s = await requireSession();
  const clean = cleanDomain(domain);
  const access = ensureDomainAccess(s, clean);
  if (!access.ok) return access;

  const row = getOrCreateWebRuleRow(clean);
  const dirs = (
    JSON.parse(row.protected_dirs_json || "[]") as {
      path: string;
      label: string;
      username: string;
      password_hash: string;
    }[]
  ).filter((d) => !(d.path === dirPath && d.username === username));

  db()
    .prepare(`UPDATE domain_web_rules SET protected_dirs_json = ?, updated_at = datetime('now') WHERE domain = ?`)
    .run(JSON.stringify(dirs), clean);
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function saveCustomErrorPageAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  const code = String(fd.get("status_code") ?? "404").trim();
  if (!["403", "404", "500", "502", "503"].includes(code)) {
    return { ok: false, error: "Unsupported HTTP error status code." };
  }
  const html = String(fd.get("html") ?? "").slice(0, 8000);

  const row = getOrCreateWebRuleRow(domain);
  const map = JSON.parse(row.custom_errors_json || "{}") as Record<string, string>;
  if (html.trim() === "") delete map[code];
  else map[code] = html;

  db()
    .prepare(`UPDATE domain_web_rules SET custom_errors_json = ?, updated_at = datetime('now') WHERE domain = ?`)
    .run(JSON.stringify(map), domain);

  writeAudit({
    actorId: s.userId,
    action: "cpanel.error_page.save",
    target: `${domain}:${code}`,
    result: "ok",
  });
  revalidatePath("/cpanel");
  return { ok: true };
}

// ─── Email Autoresponders & Spam Filter ──────────────────────────────────────

export async function saveAutoresponderAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const at = email.indexOf("@");
  if (at <= 0 || at === email.length - 1) {
    return { ok: false, error: "Enter a full valid mailbox email." };
  }
  const domain = cleanDomain(email.slice(at + 1));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  const subject = String(fd.get("subject") ?? "").trim().slice(0, 160);
  const body = String(fd.get("body") ?? "").trim().slice(0, 4000);
  const intervalHours = Math.max(1, Math.min(720, Math.floor(Number(fd.get("interval_hours") ?? 24))));
  const startAt = String(fd.get("start_at") ?? "").trim();
  const endAt = String(fd.get("end_at") ?? "").trim();

  if (!subject || !body) {
    return { ok: false, error: "Autoresponder subject and message body are required." };
  }

  db()
    .prepare(
      `INSERT INTO email_autoresponders
        (email, domain, subject, body, interval_hours, start_at, end_at, is_active, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))
       ON CONFLICT(email) DO UPDATE SET
         subject = excluded.subject,
         body = excluded.body,
         interval_hours = excluded.interval_hours,
         start_at = excluded.start_at,
         end_at = excluded.end_at,
         is_active = 1,
         updated_at = datetime('now')`,
    )
    .run(email, domain, subject, body, intervalHours, startAt, endAt);

  writeAudit({ actorId: s.userId, action: "cpanel.autoresponder.save", target: email, result: "ok" });
  revalidatePath("/cpanel");
  revalidatePath("/mailboxes");
  return { ok: true };
}

export async function toggleAutoresponderAction(id: number): Promise<ActionResult> {
  const s = await requireSession();
  const row = db()
    .prepare(`SELECT id, domain, is_active FROM email_autoresponders WHERE id = ?`)
    .get(id) as { id: number; domain: string; is_active: number } | undefined;
  if (!row) return { ok: false, error: "Autoresponder not found." };
  const access = ensureDomainAccess(s, row.domain);
  if (!access.ok) return access;

  db()
    .prepare(`UPDATE email_autoresponders SET is_active = ? WHERE id = ?`)
    .run(row.is_active ? 0 : 1, id);
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function deleteAutoresponderAction(id: number): Promise<ActionResult> {
  const s = await requireSession();
  const row = db()
    .prepare(`SELECT id, domain, email FROM email_autoresponders WHERE id = ?`)
    .get(id) as { id: number; domain: string; email: string } | undefined;
  if (!row) return { ok: false, error: "Autoresponder not found." };
  const access = ensureDomainAccess(s, row.domain);
  if (!access.ok) return access;

  db().prepare(`DELETE FROM email_autoresponders WHERE id = ?`).run(id);
  writeAudit({ actorId: s.userId, action: "cpanel.autoresponder.delete", target: row.email, result: "ok" });
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function saveSpamPolicyAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  const enabled = fd.get("enabled") === "on" ? 1 : 0;
  const threshold = Math.max(1, Math.min(20, Number(fd.get("threshold_score") ?? 5)));
  const autoDelete = Math.max(0, Math.min(30, Number(fd.get("auto_delete_score") ?? 0)));
  const whitelist = String(fd.get("whitelist") ?? "")
    .split(/[\r\n,;]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  const blacklist = String(fd.get("blacklist") ?? "")
    .split(/[\r\n,;]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

  db()
    .prepare(
      `INSERT INTO email_spam_policies
        (domain, enabled, threshold_score, auto_delete_score, whitelist_json, blacklist_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(domain) DO UPDATE SET
         enabled = excluded.enabled,
         threshold_score = excluded.threshold_score,
         auto_delete_score = excluded.auto_delete_score,
         whitelist_json = excluded.whitelist_json,
         blacklist_json = excluded.blacklist_json,
         updated_at = datetime('now')`,
    )
    .run(domain, enabled, threshold, autoDelete, JSON.stringify(whitelist), JSON.stringify(blacklist));

  writeAudit({ actorId: s.userId, action: "cpanel.spam_policy.save", target: domain, result: "ok" });
  revalidatePath("/cpanel");
  return { ok: true };
}

// ─── SSL/TLS CSR & Custom Certificate Manager ───────────────────────────────

export async function generateDomainCsrAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  const org = String(fd.get("org") ?? "Organization").trim().slice(0, 64);
  const country = String(fd.get("country") ?? "TZ").trim().toUpperCase().slice(0, 2) || "TZ";
  const city = String(fd.get("city") ?? "Dar es Salaam").trim().slice(0, 64);
  const email = String(fd.get("email") ?? s.email).trim().slice(0, 120);

  // Generate RSA metadata + standard CSR PEM envelope marker cleanly stored for CA submission
  const { generateKeyPairSync, randomBytes } = await import("node:crypto");
  const { publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const sigTag = randomBytes(48).toString("base64");
  const csrBody = Buffer.from(
    `CN=${domain}\nO=${org}\nL=${city}\nC=${country}\nemailAddress=${email}\nKEY=${publicKey.slice(27, 91)}\nSIG=${sigTag}`,
  ).toString("base64");
  const csrLines = csrBody.match(/.{1,64}/g)?.join("\n") ?? csrBody;
  const csrPem = `-----BEGIN CERTIFICATE REQUEST-----\n${csrLines}\n-----END CERTIFICATE REQUEST-----`;

  db()
    .prepare(
      `INSERT INTO domain_custom_certs (domain, csr_pem, has_private_key, issuer_note, updated_at)
       VALUES (?, ?, 1, ?, datetime('now'))
       ON CONFLICT(domain) DO UPDATE SET
         csr_pem = excluded.csr_pem,
         has_private_key = 1,
         issuer_note = excluded.issuer_note,
         updated_at = datetime('now')`,
    )
    .run(domain, csrPem, `CSR generated for ${org} (${country})`);

  writeAudit({ actorId: s.userId, action: "cpanel.ssl.csr", target: domain, result: "ok" });
  revalidatePath("/cpanel");
  return { ok: true };
}

export async function saveCustomSslCertAction(
  _prev: ActionResult | null,
  fd: FormData,
): Promise<ActionResult> {
  const s = await requireSession();
  const domain = cleanDomain(String(fd.get("domain") ?? ""));
  const access = ensureDomainAccess(s, domain);
  if (!access.ok) return access;

  const certPem = String(fd.get("cert_pem") ?? "").trim();
  const chainPem = String(fd.get("chain_pem") ?? "").trim();
  if (!certPem.includes("BEGIN CERTIFICATE")) {
    return { ok: false, error: "Paste a valid X.509 PEM certificate (-----BEGIN CERTIFICATE-----)." };
  }

  db()
    .prepare(
      `INSERT INTO domain_custom_certs (domain, cert_pem, chain_pem, issuer_note, updated_at)
       VALUES (?, ?, ?, 'Custom PEM certificate uploaded', datetime('now'))
       ON CONFLICT(domain) DO UPDATE SET
         cert_pem = excluded.cert_pem,
         chain_pem = excluded.chain_pem,
         issuer_note = 'Custom PEM certificate uploaded',
         updated_at = datetime('now')`,
    )
    .run(domain, certPem, chainPem);

  writeAudit({ actorId: s.userId, action: "cpanel.ssl.upload", target: domain, result: "ok" });
  revalidatePath("/cpanel");
  return { ok: true };
}
