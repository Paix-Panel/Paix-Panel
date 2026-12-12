export const WHM_FEATURE_KEYS = [
  { key: "softaculous", label: "1-Click App Installer (WordPress, Laravel, Node, PHP)" },
  { key: "ftp_manager", label: "FTP / SFTP Accounts Manager" },
  { key: "multiphp", label: "MultiPHP Version Selector" },
  { key: "php_ini", label: "MultiPHP INI Editor & Extensions" },
  { key: "directory_privacy", label: "Directory Privacy (.htpasswd Protect)" },
  { key: "ip_blocker", label: "IP Blocker" },
  { key: "hotlink_protection", label: "Hotlink Protection & Indexing" },
  { key: "custom_error_pages", label: "Custom Error Pages (403, 404, 500)" },
  { key: "autoresponders", label: "Email Autoresponders" },
  { key: "spam_filter", label: "Spam Filter (SpamAssassin)" },
  { key: "csr_ssl", label: "SSL/TLS CSR & Custom Certificate Manager" },
  { key: "visitor_metrics", label: "Visitor Metrics, Bandwidth & Disk Breakdown" },
  { key: "file_manager", label: "File Manager (Folder Upload & ZIP)" },
  { key: "backups", label: "Backup & Restore Snapshots" },
  { key: "cron_jobs", label: "Cron Jobs Scheduler" },
  { key: "webmail", label: "Roundcube Webmail" },
] as const;

export type WhmFeatureMap = Record<string, boolean>;

export const ONE_CLICK_CATALOG = [
  { slug: "wordpress", label: "WordPress CMS", version: "6.7", runtime: "PHP 8.3 + MariaDB", summary: "Full blog, WooCommerce & business CMS" },
  { slug: "laravel", label: "Laravel Framework", version: "11.x", runtime: "PHP 8.3 + Composer", summary: "Modern PHP MVC application scaffold" },
  { slug: "php-site", label: "Custom PHP Site", version: "8.3", runtime: "PHP-FPM + Nginx", summary: "Public web root ready for PHP upload" },
  { slug: "nextjs", label: "Next.js Web App", version: "16.x", runtime: "Node.js 22", summary: "React SSR & API routes starter" },
  { slug: "python-django", label: "Django / Python", version: "5.1", runtime: "Python 3.12", summary: "Python web backend & admin" },
  { slug: "static-site", label: "Static HTML / Landing", version: "HTML5", runtime: "Nginx Fast Serve", summary: "Static website with index.html" },
] as const;

export const PHP_EXTENSIONS = [
  "curl",
  "mbstring",
  "gd",
  "intl",
  "zip",
  "pdo_mysql",
  "pgsql",
  "redis",
  "imagick",
  "xml",
  "bcmath",
  "opcache",
] as const;
