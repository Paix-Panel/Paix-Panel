import "server-only";
import Database from "better-sqlite3";
import { config } from "./config";
import path from "node:path";
import fs from "node:fs";

let _db: Database.Database | null = null;

export function db(): Database.Database {
  if (_db) return _db;
  const dbPath = config.panelDbPath;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const handle = new Database(dbPath);
  handle.pragma("journal_mode = WAL");
  handle.pragma("foreign_keys = ON");
  handle.pragma("busy_timeout = 5000");
  applyMigrations(handle);
  _db = handle;
  return handle;
}

function applyMigrations(handle: Database.Database) {
  handle.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      email           TEXT NOT NULL UNIQUE,
      password_hash   TEXT NOT NULL,
      totp_secret     TEXT,
      totp_enabled    INTEGER NOT NULL DEFAULT 0,
      role            TEXT NOT NULL DEFAULT 'admin',
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      jti          TEXT PRIMARY KEY,
      user_id      INTEGER NOT NULL,
      expires_at   TEXT NOT NULL,
      revoked      INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS login_attempts (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      ip        TEXT NOT NULL,
      email     TEXT,
      ts        TEXT NOT NULL DEFAULT (datetime('now')),
      success   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts (ip, ts);
    CREATE INDEX IF NOT EXISTS idx_login_attempts_email ON login_attempts (email, ts);

    CREATE TABLE IF NOT EXISTS tasks (
      id           TEXT PRIMARY KEY,
      kind         TEXT NOT NULL,
      status       TEXT NOT NULL,
      started_at   TEXT NOT NULL,
      finished_at  TEXT,
      log_blob     TEXT NOT NULL DEFAULT ''
    );
    -- /tasks: the days that have tasks and one day's tasks (lib/tasksDb.ts),
    -- and the agent's newest-200 list, without reading every build log.
    CREATE INDEX IF NOT EXISTS idx_tasks_started_at ON tasks (started_at);

    -- Per-folder command history for /terminal. The UNIQUE index is the whole
    -- design: recording a command is an upsert that bumps last_used_at, so a
    -- repeated command reorders to the top instead of appearing twice.
    -- Scoped by actor_id as well as path — this is "my recent commands here",
    -- not a shared log (audit_log is the shared log).
    CREATE TABLE IF NOT EXISTS terminal_history (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id      INTEGER NOT NULL,
      path          TEXT NOT NULL,
      command       TEXT NOT NULL,
      uses          INTEGER NOT NULL DEFAULT 1,
      last_used_at  TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_terminal_history_unique
      ON terminal_history (actor_id, path, command);
    CREATE INDEX IF NOT EXISTS idx_terminal_history_recent
      ON terminal_history (actor_id, path, last_used_at DESC);

    CREATE TABLE IF NOT EXISTS audit_log (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      ts            TEXT NOT NULL DEFAULT (datetime('now')),
      actor_id      INTEGER,
      action        TEXT NOT NULL,
      target        TEXT,
      request_hash  TEXT,
      result        TEXT NOT NULL,
      message       TEXT
    );
    -- /audit: the days that have entries and one day's entries (lib/audit.ts).
    CREATE INDEX IF NOT EXISTS idx_audit_log_ts ON audit_log (ts);

    CREATE TABLE IF NOT EXISTS apps (
      name          TEXT PRIMARY KEY,
      source_dir    TEXT NOT NULL,
      port          INTEGER NOT NULL,
      subdomain     TEXT NOT NULL,
      runtime       TEXT NOT NULL DEFAULT 'node',
      entrypoint    TEXT NOT NULL DEFAULT 'npm start',
      ssl_enabled   INTEGER NOT NULL DEFAULT 0,
      repo_url      TEXT,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS domains (
      name        TEXT PRIMARY KEY,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      dnssec      INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS backup_jobs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      schedule      TEXT NOT NULL,
      includes      TEXT NOT NULL,
      last_run_at   TEXT,
      last_status   TEXT
    );

    -- Database-only auto backup schedules & stored SQL archive history.
    CREATE TABLE IF NOT EXISTS db_backup_schedules (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name              TEXT NOT NULL,
      engine            TEXT NOT NULL DEFAULT 'all' CHECK(engine IN ('all', 'mariadb', 'postgres', 'panel')),
      databases_json    TEXT NOT NULL DEFAULT '[]',
      interval_minutes  INTEGER NOT NULL DEFAULT 1440,
      retention_count   INTEGER NOT NULL DEFAULT 7,
      enabled           INTEGER NOT NULL DEFAULT 1,
      last_run_at       TEXT,
      next_run_at       TEXT NOT NULL,
      last_status       TEXT,
      last_message      TEXT,
      created_at        TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_db_backup_schedules_due
      ON db_backup_schedules (enabled, next_run_at);
    CREATE INDEX IF NOT EXISTS idx_db_backup_schedules_user
      ON db_backup_schedules (user_id);

    CREATE TABLE IF NOT EXISTS db_backup_archives (
      id              TEXT PRIMARY KEY,
      schedule_id     INTEGER REFERENCES db_backup_schedules(id) ON DELETE SET NULL,
      user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      trigger_type    TEXT NOT NULL DEFAULT 'auto' CHECK(trigger_type IN ('auto', 'manual')),
      engine          TEXT NOT NULL CHECK(engine IN ('mariadb', 'postgres', 'panel')),
      databases_json  TEXT NOT NULL DEFAULT '[]',
      file_name       TEXT NOT NULL,
      storage_mode    TEXT NOT NULL DEFAULT 'local' CHECK(storage_mode IN ('local', 'drive')),
      storage_path    TEXT NOT NULL,
      size_bytes      INTEGER NOT NULL DEFAULT 0,
      status          TEXT NOT NULL DEFAULT 'ok' CHECK(status IN ('ok', 'error')),
      summary         TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_db_backup_archives_user_created
      ON db_backup_archives (user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_db_backup_archives_schedule_created
      ON db_backup_archives (schedule_id, engine, created_at DESC);

    CREATE TABLE IF NOT EXISTS notifications (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      channel   TEXT NOT NULL,
      target    TEXT NOT NULL,
      events    TEXT NOT NULL,
      secret    TEXT
    );

    CREATE TABLE IF NOT EXISTS settings (
      key      TEXT PRIMARY KEY,
      value    TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sites (
      domain               TEXT PRIMARY KEY,
      mode                 TEXT NOT NULL DEFAULT 'port' CHECK(mode IN ('port','folder')),
      upstream_port        INTEGER,
      folder_path          TEXT,
      force_www_redirect   INTEGER NOT NULL DEFAULT 0,
      ssl_requested        INTEGER NOT NULL DEFAULT 1,
      ssl_issued_at        TEXT,
      last_ssl_error       TEXT,
      created_at           TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Operator-defined folders for visually organising apps on /apps.
    -- Purely cosmetic — does not affect how apps run or where their code
    -- lives. Apps reference a folder via apps.folder_id (nullable);
    -- deleting a folder sets the referencing apps back to NULL (ungrouped).
    CREATE TABLE IF NOT EXISTS app_folders (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT NOT NULL,
      sort_order    INTEGER NOT NULL DEFAULT 0,
      collapsed     INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- A free-text note per app, the Comment column on /apps. Keyed by name
    -- rather than an apps column so external apps (no apps row) can have
    -- one too; deleteAppAction removes it with the app.
    CREATE TABLE IF NOT EXISTS app_comments (
      name          TEXT PRIMARY KEY,
      comment       TEXT NOT NULL,
      updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 301 / 302 redirect rules, one row per (domain, source path, match mode).
    -- Source of truth for /redirects; the agent only renders the per-domain
    -- nginx include from the rows the panel sends it (lib/redirects.ts).
    CREATE TABLE IF NOT EXISTS redirects (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      domain        TEXT NOT NULL,
      source_path   TEXT NOT NULL,
      target_url    TEXT NOT NULL,
      code          INTEGER NOT NULL DEFAULT 301 CHECK(code IN (301, 302)),
      match_mode    TEXT NOT NULL DEFAULT 'exact' CHECK(match_mode IN ('exact', 'prefix')),
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_redirects_unique
      ON redirects (domain, source_path, match_mode);

    -- My Networks (lib/networks): servers that ping each other every 10 s.
    -- The owner signs the member list (roster_json + roster_sig); every
    -- member keeps the latest signed copy and hands it on to members that
    -- are behind. network_members holds that list plus this server's view
    -- of each member. Times in the member and invite tables are ms since
    -- the epoch.
    CREATE TABLE IF NOT EXISTS networks (
      id              TEXT PRIMARY KEY,
      name            TEXT NOT NULL,
      owner_key       TEXT NOT NULL,
      roster_version  INTEGER NOT NULL DEFAULT 0,
      roster_json     TEXT NOT NULL DEFAULT '',
      roster_sig      TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS network_members (
      network_id      TEXT NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
      public_key      TEXT NOT NULL,
      name            TEXT NOT NULL,
      url             TEXT NOT NULL,
      joined_at       INTEGER NOT NULL,
      -- The name it reports in its pings (it may be renamed after joining).
      live_name       TEXT,
      -- Its last ping that reached this server / this server's last ping
      -- that it answered.
      last_in_at      INTEGER,
      last_out_ok_at  INTEGER,
      last_rtt_ms     INTEGER,
      out_error       TEXT,
      stats_json      TEXT,
      -- When the offline alert went out; NULL while it is up.
      alerted_at      INTEGER,
      PRIMARY KEY (network_id, public_key)
    );
    -- Networks this server owned and deleted: the final member list
    -- (dissolved, signed by this server like every other one), for a member
    -- that was offline at the time and asks later. dissolved_at is ms since
    -- the epoch; rows are dropped after 90 days.
    CREATE TABLE IF NOT EXISTS networks_dissolved (
      id              TEXT PRIMARY KEY,
      roster_json     TEXT NOT NULL,
      roster_sig      TEXT NOT NULL,
      dissolved_at    INTEGER NOT NULL
    );
    -- One-time join codes. Only a hash of the secret is kept.
    CREATE TABLE IF NOT EXISTS network_invites (
      id              TEXT PRIMARY KEY,
      network_id      TEXT NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
      secret_hash     TEXT NOT NULL,
      expires_at      INTEGER NOT NULL,
      used_at         INTEGER,
      used_by         TEXT,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Super-Admin-authored packages for VPS and Web Hosting provisioning.
    CREATE TABLE IF NOT EXISTS service_packages (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      name              TEXT NOT NULL UNIQUE,
      slug              TEXT NOT NULL UNIQUE,
      kind              TEXT NOT NULL CHECK(kind IN ('vps', 'hosting')),
      description       TEXT NOT NULL DEFAULT '',
      cpu_cores         REAL NOT NULL DEFAULT 1,
      ram_mb            INTEGER NOT NULL DEFAULT 1024,
      storage_gb        INTEGER NOT NULL DEFAULT 20,
      swap_mb           INTEGER NOT NULL DEFAULT 512,
      bandwidth_gb      INTEGER NOT NULL DEFAULT 1000,
      port_speed_mbps   INTEGER NOT NULL DEFAULT 1000,
      max_domains       INTEGER NOT NULL DEFAULT 5,
      max_subdomains    INTEGER NOT NULL DEFAULT 20,
      max_apps          INTEGER NOT NULL DEFAULT 5,
      max_databases     INTEGER NOT NULL DEFAULT 5,
      max_mailboxes     INTEGER NOT NULL DEFAULT 10,
      mailbox_quota_mb  INTEGER NOT NULL DEFAULT 1024,
      max_ftp_accounts  INTEGER NOT NULL DEFAULT 5,
      backup_slots      INTEGER NOT NULL DEFAULT 3,
      ssh_access        INTEGER NOT NULL DEFAULT 1,
      ssl_included      INTEGER NOT NULL DEFAULT 1,
      dedicated_ip      INTEGER NOT NULL DEFAULT 0,
      price_label       TEXT NOT NULL DEFAULT 'Free / Custom',
      billing_cycle     TEXT NOT NULL DEFAULT 'monthly',
      is_active         INTEGER NOT NULL DEFAULT 1,
      created_at        TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Provisioned VPS tenants owned by a vps_admin user. Active & suspended
    -- rows deduct their allocated cpu_cores, ram_mb, storage_gb, bandwidth_gb
    -- from the host capacity pool.
    CREATE TABLE IF NOT EXISTS vps_instances (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      name                 TEXT NOT NULL UNIQUE,
      user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      package_id           INTEGER NOT NULL REFERENCES service_packages(id),
      status               TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended', 'terminated')),
      ssh_ip               TEXT NOT NULL DEFAULT '',
      ssh_port             INTEGER NOT NULL DEFAULT 22,
      ssh_user             TEXT NOT NULL DEFAULT 'root',
      linux_user           TEXT NOT NULL DEFAULT '',
      os_template          TEXT NOT NULL DEFAULT 'Ubuntu 24.04 LTS',
      panel_choice         TEXT NOT NULL DEFAULT 'paix',
      custom_panel_name    TEXT NOT NULL DEFAULT '',
      custom_panel_url     TEXT NOT NULL DEFAULT '',
      custom_installer_cmd TEXT NOT NULL DEFAULT '',
      cpu_cores            REAL NOT NULL DEFAULT 1,
      ram_mb               INTEGER NOT NULL DEFAULT 1024,
      storage_gb           INTEGER NOT NULL DEFAULT 20,
      bandwidth_gb         INTEGER NOT NULL DEFAULT 1000,
      storage_used_mb      INTEGER NOT NULL DEFAULT 0,
      bandwidth_used_gb    REAL NOT NULL DEFAULT 0,
      notes                TEXT NOT NULL DEFAULT '',
      created_at           TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_vps_instances_user ON vps_instances (user_id);
    CREATE INDEX IF NOT EXISTS idx_vps_instances_status ON vps_instances (status);

    -- Provisioned Web Hosting accounts owned by a hosting_admin user.
    CREATE TABLE IF NOT EXISTS hosting_accounts (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      label                TEXT NOT NULL,
      domain               TEXT NOT NULL UNIQUE,
      user_id              INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      package_id           INTEGER NOT NULL REFERENCES service_packages(id),
      status               TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended', 'terminated')),
      root_dir             TEXT NOT NULL DEFAULT '/var/www',
      linux_user           TEXT NOT NULL DEFAULT '',
      cpu_cores            REAL NOT NULL DEFAULT 0,
      ram_mb               INTEGER NOT NULL DEFAULT 256,
      storage_gb           INTEGER NOT NULL DEFAULT 10,
      bandwidth_gb         INTEGER NOT NULL DEFAULT 500,
      max_domains          INTEGER NOT NULL DEFAULT 1,
      max_subdomains       INTEGER NOT NULL DEFAULT 10,
      max_apps             INTEGER NOT NULL DEFAULT 2,
      max_databases        INTEGER NOT NULL DEFAULT 3,
      max_mailboxes        INTEGER NOT NULL DEFAULT 5,
      max_ftp_accounts     INTEGER NOT NULL DEFAULT 3,
      backup_slots         INTEGER NOT NULL DEFAULT 2,
      ssh_access           INTEGER NOT NULL DEFAULT 0,
      ssl_included         INTEGER NOT NULL DEFAULT 1,
      notes                TEXT NOT NULL DEFAULT '',
      created_at           TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_hosting_accounts_user ON hosting_accounts (user_id);
    CREATE INDEX IF NOT EXISTS idx_hosting_accounts_status ON hosting_accounts (status);

    -- cPanel FTP / SFTP sub-accounts scoped to a hosting domain.
    CREATE TABLE IF NOT EXISTS ftp_accounts (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      hosting_id     INTEGER REFERENCES hosting_accounts(id) ON DELETE SET NULL,
      domain         TEXT NOT NULL,
      username       TEXT NOT NULL UNIQUE,
      home_dir       TEXT NOT NULL DEFAULT '/var/www',
      quota_mb       INTEGER NOT NULL DEFAULT 1024,
      status         TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended')),
      password_hash  TEXT NOT NULL,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_ftp_accounts_domain ON ftp_accounts (domain);

    -- cPanel MultiPHP & php.ini directives per domain.
    CREATE TABLE IF NOT EXISTS php_domain_configs (
      domain               TEXT PRIMARY KEY,
      php_version          TEXT NOT NULL DEFAULT '8.3',
      memory_limit         TEXT NOT NULL DEFAULT '256M',
      upload_max_filesize  TEXT NOT NULL DEFAULT '64M',
      post_max_size        TEXT NOT NULL DEFAULT '64M',
      max_execution_time   INTEGER NOT NULL DEFAULT 120,
      max_input_vars       INTEGER NOT NULL DEFAULT 3000,
      display_errors       INTEGER NOT NULL DEFAULT 0,
      opcache_enabled      INTEGER NOT NULL DEFAULT 1,
      extensions_json      TEXT NOT NULL DEFAULT '["curl","mbstring","gd","intl","zip","pdo_mysql","opcache"]',
      updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- cPanel domain web rules: directory privacy (.htpasswd), IP blocker,
    -- hotlink protection, directory indexing, force HTTPS, and custom error pages.
    CREATE TABLE IF NOT EXISTS domain_web_rules (
      domain                   TEXT PRIMARY KEY,
      directory_indexing       TEXT NOT NULL DEFAULT 'off' CHECK(directory_indexing IN ('inherit', 'on', 'off')),
      force_https              INTEGER NOT NULL DEFAULT 1,
      hotlink_protection       INTEGER NOT NULL DEFAULT 0,
      hotlink_extensions       TEXT NOT NULL DEFAULT 'jpg,jpeg,png,gif,webp,mp4,svg',
      hotlink_allowed_domains  TEXT NOT NULL DEFAULT '',
      blocked_ips_json         TEXT NOT NULL DEFAULT '[]',
      custom_errors_json       TEXT NOT NULL DEFAULT '{}',
      protected_dirs_json      TEXT NOT NULL DEFAULT '[]',
      updated_at               TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- cPanel SSL/TLS Manager custom CSR & uploaded certs per domain.
    CREATE TABLE IF NOT EXISTS domain_custom_certs (
      domain           TEXT PRIMARY KEY,
      csr_pem          TEXT NOT NULL DEFAULT '',
      cert_pem         TEXT NOT NULL DEFAULT '',
      chain_pem        TEXT NOT NULL DEFAULT '',
      has_private_key  INTEGER NOT NULL DEFAULT 0,
      issuer_note      TEXT NOT NULL DEFAULT '',
      updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- cPanel Email Autoresponders per mailbox.
    CREATE TABLE IF NOT EXISTS email_autoresponders (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      email           TEXT NOT NULL UNIQUE,
      domain          TEXT NOT NULL,
      subject         TEXT NOT NULL,
      body            TEXT NOT NULL,
      interval_hours  INTEGER NOT NULL DEFAULT 24,
      start_at        TEXT NOT NULL DEFAULT '',
      end_at          TEXT NOT NULL DEFAULT '',
      is_active       INTEGER NOT NULL DEFAULT 1,
      updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_email_autoresponders_domain ON email_autoresponders (domain);

    -- cPanel SpamAssassin / Spam Filter policy per domain.
    CREATE TABLE IF NOT EXISTS email_spam_policies (
      domain             TEXT PRIMARY KEY,
      enabled            INTEGER NOT NULL DEFAULT 1,
      threshold_score    REAL NOT NULL DEFAULT 5.0,
      auto_delete_score  REAL NOT NULL DEFAULT 0,
      whitelist_json     TEXT NOT NULL DEFAULT '[]',
      blacklist_json     TEXT NOT NULL DEFAULT '[]',
      updated_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- WHM Feature Manager profiles controlling enabled cPanel capabilities.
    CREATE TABLE IF NOT EXISTS whm_feature_lists (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      name           TEXT NOT NULL UNIQUE,
      features_json  TEXT NOT NULL,
      is_default     INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Softaculous-style 1-Click Installed Apps per hosting domain.
    CREATE TABLE IF NOT EXISTS installed_web_apps (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      domain        TEXT NOT NULL,
      slug          TEXT NOT NULL,
      label         TEXT NOT NULL,
      install_path  TEXT NOT NULL DEFAULT '/',
      admin_url     TEXT NOT NULL DEFAULT '',
      db_name       TEXT NOT NULL DEFAULT '',
      version       TEXT NOT NULL DEFAULT 'latest',
      auto_upgrade  INTEGER NOT NULL DEFAULT 1,
      status        TEXT NOT NULL DEFAULT 'active',
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_installed_web_apps_domain ON installed_web_apps (domain);

    -- Built-in Cloudflare-equivalent Edge CDN, WAF, SSL, Tunnels & DDoS Shield
    CREATE TABLE IF NOT EXISTS edge_domain_settings (
      domain                 TEXT PRIMARY KEY,
      proxy_enabled          INTEGER NOT NULL DEFAULT 1,
      under_attack_mode      INTEGER NOT NULL DEFAULT 0,
      security_level         TEXT NOT NULL DEFAULT 'medium',
      waf_owasp_enabled      INTEGER NOT NULL DEFAULT 1,
      bot_fight_enabled      INTEGER NOT NULL DEFAULT 1,
      ddos_rate_limit_rpm    INTEGER NOT NULL DEFAULT 120,
      ddos_burst             INTEGER NOT NULL DEFAULT 30,
      cache_level            TEXT NOT NULL DEFAULT 'standard',
      edge_cache_ttl_sec     INTEGER NOT NULL DEFAULT 14400,
      browser_cache_ttl_sec  INTEGER NOT NULL DEFAULT 14400,
      dev_mode_until         TEXT,
      brotli_enabled         INTEGER NOT NULL DEFAULT 1,
      gzip_enabled           INTEGER NOT NULL DEFAULT 1,
      minify_html            INTEGER NOT NULL DEFAULT 0,
      minify_css             INTEGER NOT NULL DEFAULT 1,
      minify_js              INTEGER NOT NULL DEFAULT 1,
      http3_quic             INTEGER NOT NULL DEFAULT 1,
      early_hints            INTEGER NOT NULL DEFAULT 1,
      ssl_mode               TEXT NOT NULL DEFAULT 'full_strict',
      always_use_https       INTEGER NOT NULL DEFAULT 1,
      hsts_enabled           INTEGER NOT NULL DEFAULT 0,
      hsts_max_age           INTEGER NOT NULL DEFAULT 31536000,
      min_tls_version        TEXT NOT NULL DEFAULT 'TLSv1.2',
      always_online          INTEGER NOT NULL DEFAULT 1,
      last_purged_at         TEXT,
      updated_at             TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS edge_waf_rules (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      domain      TEXT NOT NULL,
      name        TEXT NOT NULL,
      field       TEXT NOT NULL,
      operator    TEXT NOT NULL,
      value       TEXT NOT NULL,
      action      TEXT NOT NULL DEFAULT 'block',
      priority    INTEGER NOT NULL DEFAULT 100,
      enabled     INTEGER NOT NULL DEFAULT 1,
      hits        INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_edge_waf_domain ON edge_waf_rules (domain, priority);

    CREATE TABLE IF NOT EXISTS edge_page_rules (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      domain        TEXT NOT NULL,
      url_pattern   TEXT NOT NULL,
      rule_type     TEXT NOT NULL DEFAULT 'cache',
      target_value  TEXT NOT NULL DEFAULT '',
      priority      INTEGER NOT NULL DEFAULT 1,
      enabled       INTEGER NOT NULL DEFAULT 1,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_edge_page_rules_domain ON edge_page_rules (domain, priority);

    CREATE TABLE IF NOT EXISTS edge_origin_certs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      domain          TEXT NOT NULL,
      hostnames       TEXT NOT NULL,
      validity_years  INTEGER NOT NULL DEFAULT 15,
      fingerprint     TEXT NOT NULL,
      cert_pem        TEXT NOT NULL,
      expires_at      TEXT NOT NULL,
      created_at      TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_edge_origin_certs_domain ON edge_origin_certs (domain);

    CREATE TABLE IF NOT EXISTS edge_tunnels (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      name               TEXT NOT NULL,
      hostname           TEXT NOT NULL,
      local_target       TEXT NOT NULL DEFAULT 'http://127.0.0.1:80',
      transport          TEXT NOT NULL DEFAULT 'wireguard_mesh',
      tunnel_token       TEXT NOT NULL,
      status             TEXT NOT NULL DEFAULT 'active',
      last_heartbeat_at  TEXT NOT NULL DEFAULT (datetime('now')),
      created_at         TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS edge_security_events (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      domain     TEXT NOT NULL,
      client_ip  TEXT NOT NULL,
      country    TEXT NOT NULL DEFAULT 'TZ',
      action     TEXT NOT NULL,
      rule_name  TEXT NOT NULL,
      path       TEXT NOT NULL,
      ts         TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_edge_events_domain_ts ON edge_security_events (domain, ts DESC);
  `);

  migrateSitesSchema(handle);
  migrateAppsSchema(handle);
  migrateUsersSchema(handle);
  migrateNotificationsSchema(handle);
  const { seedPreviewDb } = require("./previewSeed") as typeof import("./previewSeed");
  seedPreviewDb(handle);
}

function migrateNotificationsSchema(handle: Database.Database) {
  const cols = handle.prepare("PRAGMA table_info(notifications)").all() as ColumnInfo[];
  if (cols.length === 0) return;
  if (!cols.some((c) => c.name === "secret")) {
    // A Telegram channel's bot token, kept out of `target` so the list and
    // the audit log only ever show the user ID. The agent adds it too.
    handle.exec("ALTER TABLE notifications ADD COLUMN secret TEXT");
  }
}

function migrateUsersSchema(handle: Database.Database) {
  const cols = handle.prepare("PRAGMA table_info(users)").all() as ColumnInfo[];
  if (cols.length === 0) return;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("totp_last_step")) {
    // Last accepted TOTP time step, so a code is accepted only once.
    handle.exec("ALTER TABLE users ADD COLUMN totp_last_step INTEGER NOT NULL DEFAULT 0");
  }
  if (!names.has("display_name")) {
    handle.exec("ALTER TABLE users ADD COLUMN display_name TEXT NOT NULL DEFAULT ''");
  }
  if (!names.has("permissions_json")) {
    handle.exec(
      `ALTER TABLE users ADD COLUMN permissions_json TEXT NOT NULL DEFAULT '{"modules":[]}'`,
    );
  }
  if (!names.has("google_enabled")) {
    handle.exec("ALTER TABLE users ADD COLUMN google_enabled INTEGER NOT NULL DEFAULT 1");
  }
  if (!names.has("google_sub")) {
    handle.exec("ALTER TABLE users ADD COLUMN google_sub TEXT");
  }
  if (!names.has("is_active")) {
    handle.exec("ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1");
  }
  if (!names.has("last_login_at")) {
    handle.exec("ALTER TABLE users ADD COLUMN last_login_at TEXT");
  }
  // Ensure at least one super_admin exists when migrating from legacy single-admin installs.
  const superCount = handle
    .prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'super_admin'`)
    .get() as { c: number };
  if (superCount.c === 0) {
    const firstAdmin = handle
      .prepare(`SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1`)
      .get() as { id: number } | undefined;
    if (firstAdmin) {
      handle.prepare(`UPDATE users SET role = 'super_admin' WHERE id = ?`).run(firstAdmin.id);
    }
  }
}

function migrateAppsSchema(handle: Database.Database) {
  const cols = handle.prepare("PRAGMA table_info(apps)").all() as ColumnInfo[];
  if (cols.length === 0) return;
  const byName = new Map(cols.map((c) => [c.name, c]));
  if (!byName.has("repo_url")) {
    // Existing installs predate the GitHub-pull flow; add the column so
    // the /apps page can fetch upstream-status per app.
    handle.exec("ALTER TABLE apps ADD COLUMN repo_url TEXT");
  }
  if (!byName.has("folder_id")) {
    // /apps folder-grouping feature. Nullable — apps without a folder
    // render under "Ungrouped". No FK CASCADE because SQLite ALTER TABLE
    // can't add a foreign-key constraint retroactively; the cleanup is
    // handled in deleteAppFolderAction (sets folder_id back to NULL
    // before dropping the folder row).
    handle.exec("ALTER TABLE apps ADD COLUMN folder_id INTEGER");
  }
}

type ColumnInfo = {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
};

function migrateSitesSchema(handle: Database.Database) {
  const cols = handle.prepare("PRAGMA table_info(sites)").all() as ColumnInfo[];
  if (cols.length === 0) return;
  const byName = new Map(cols.map((c) => [c.name, c]));

  if (!byName.has("mode")) {
    handle.exec(
      "ALTER TABLE sites ADD COLUMN mode TEXT NOT NULL DEFAULT 'port'",
    );
  }
  if (!byName.has("folder_path")) {
    handle.exec("ALTER TABLE sites ADD COLUMN folder_path TEXT");
  }
  if (!byName.has("force_www_redirect")) {
    handle.exec(
      "ALTER TABLE sites ADD COLUMN force_www_redirect INTEGER NOT NULL DEFAULT 0",
    );
  }

  const portCol = byName.get("upstream_port");
  if (portCol && portCol.notnull === 1) {
    handle.exec("BEGIN TRANSACTION");
    try {
      handle.exec(`
        CREATE TABLE sites_new (
          domain               TEXT PRIMARY KEY,
          mode                 TEXT NOT NULL DEFAULT 'port' CHECK(mode IN ('port','folder')),
          upstream_port        INTEGER,
          folder_path          TEXT,
          force_www_redirect   INTEGER NOT NULL DEFAULT 0,
          ssl_requested        INTEGER NOT NULL DEFAULT 1,
          ssl_issued_at        TEXT,
          last_ssl_error       TEXT,
          created_at           TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO sites_new (domain, mode, upstream_port, folder_path, force_www_redirect,
                               ssl_requested, ssl_issued_at, last_ssl_error, created_at)
          SELECT domain,
                 COALESCE(mode, 'port'),
                 upstream_port,
                 folder_path,
                 COALESCE(force_www_redirect, 0),
                 ssl_requested,
                 ssl_issued_at,
                 last_ssl_error,
                 created_at
            FROM sites;
        DROP TABLE sites;
        ALTER TABLE sites_new RENAME TO sites;
      `);
      handle.exec("COMMIT");
    } catch (e) {
      handle.exec("ROLLBACK");
      throw e;
    }
  }
}
