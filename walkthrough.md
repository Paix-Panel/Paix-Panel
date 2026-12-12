# Security Summary

**Reviewed Files**: 48
**Issues Resolved**: 11

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Forged Origin Bypass in CSRF Check | `src/lib/csrf.ts` | 14 | `originRefusal()` trusted `X-Forwarded-Host` and did not enforce `Sec-Fetch-Site: cross-site` rejection. An attacker spoofing `X-Forwarded-Host` could match a forged `Origin` header on mutating routes. | High | Fixed | Removed `X-Forwarded-Host` from the allowed origin host set and blocked `Sec-Fetch-Site: cross-site` outside preview iframes. |
| Missing Origin Check & Impersonation Loss on Token Refresh | `src/app/api/auth/refresh/route.ts` | 19 | `POST /api/auth/refresh` did not invoke `originRefusal()` before rotating cookies and dropped WHM impersonation claims across refreshes. | Medium | Fixed | Added `originRefusal(req.headers)` enforcement at entry and preserved validated impersonation claims (`imp`) on rotated tokens. |
| IP Header Spoofing Against Rate Limiters | `src/lib/getClientIp.ts`, `src/lib/networks/peer.ts`, `src/app/api/mcp/route.ts` | 5 | Client IP extractors accepted arbitrary unvalidated strings in `x-real-ip` / `x-forwarded-for`, allowing attackers to bypass IP rate limits and inject arbitrary values into audit logs. | Medium | Fixed | Validated extracted address candidates with Node's `node:net` `isIP()` parser, discarding malformed or spoofed values. |
| Unbounded Failed Current-Password Guesses | `src/server-actions/auth.ts` | 218 | `changePasswordAction` verified the current password without IP/user brute-force rate limiting, allowing unlimited guesses with an active session. | Medium | Fixed | Applied `checkLogin` and `recordLoginAttempt` throttling (`pwchange:<email>`) across failed attempts. |
| Missing Root/Traversal Boundary Guards on File Streams | `src/app/api/files/upload/route.ts`, `src/app/api/files/download/route.ts` | 48 | Next.js streaming file endpoints forwarded `root`, `path`, and `name` parameters straight to the agent without pre-validating at the web boundary. | High | Fixed | Validated `root` format (`^[a-z0-9_-]{1,32}$`), rejected NUL bytes and `..` segments in `path`, and rejected path separators/dot names in upload `name` before proxying. |
| Terminal Command API CSRF & Argument Boundary | `src/app/api/terminal/exec/route.ts` | 25 | Streaming command endpoint relied solely on proxy checks for origin validation and accepted unvalidated `run_as` usernames or extreme `timeout_secs` values. | High | Fixed | Added direct `originRefusal()` verification, NUL/traversal checks on `cwd`, POSIX username regex on `run_as`, and `1..3600` clamping on `timeout_secs`. |
| Redirect-Based SSRF on Live Access Webhook | `src/lib/liveAccess.ts` | 576 | Outbound `custom_webhook` `fetch()` validated the initial URL against private/loopback IP ranges but followed HTTP redirects, enabling 302 redirects to internal/metadata endpoints. | High | Fixed | Set `redirect: "error"` on outbound webhook `fetch()` calls so redirects cannot bypass host/IP validation. |
| Permissive `postMessage` Target & Unescaped Quotes | `src/app/api/auth/google/callback/route.ts` | 48 | Callback HTML allowed wildcard `"*"` target origin fallback for `window.opener.postMessage` and omitted quote escaping in error messages. | Medium | Fixed | Guarded `postMessage` so wildcard targets are never dispatched and escaped `&`, `<`, `>`, `"`, and `'` in status text alongside per-response nonced CSP. |
| Broken Google OAuth Polling Endpoint Filename | `src/app/api/auth/session/route.ts` | 1 | Session status endpoint was named `root.ts` instead of `route.ts`, causing popup polling to hit 404. | Low | Fixed | Renamed handler to `route.ts` returning `{ authenticated, redirectTo }` with `Cache-Control: no-store`. |
| Optional Direct IP & IP:Port Exposure After Domain Setup | `src/proxy.ts`, `src/lib/ipPanelLock.ts`, `src/app/api/files/upload/route.ts` | 37 | Once a Host Panel Domain (`panel.domain.com`) was set, external scanners could still target the panel via raw `SERVER_IP` or `IP:PORT`. | Medium | Fixed | Added an optional `Lock Direct IP & IP:Port` toggle (unlocked during IP-first startup and safely gated until an FQDN is saved) that returns HTTP 403 for non-loopback IP `Host` hits across middleware and `/api/files/upload`. |
| Browser Security Header Hardening | `next.config.ts`, `src/lib/csp.ts`, `scripts/nginx/panel.conf.template` | 9 | Nginx advertised version details, CSP omitted `object-src 'none'`, and responses lacked HSTS, DNS prefetch, and cross-domain policy restrictions. | Low | Fixed | Added `server_tokens off;`, `object-src 'none'`, `Strict-Transport-Security`, `X-DNS-Prefetch-Control: off`, `X-Permitted-Cross-Domain-Policies: none`, and `Cross-Origin-Opener-Policy`. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Passwords & Session Signing | `src/lib/auth.ts` | Passwords use `@node-rs/argon2`; sessions use HS256 JWTs with random `jti`, database revocation tracking, `HttpOnly` cookies, and server-side TOTP verification (`totp_last_step` replay guard). |
| Role-Based & Tenant Scoping | `src/lib/permissions.ts` | Enforces distinct `super_admin`, `admin`, and scoped `user` permissions plus explicit domain/database/VPS ownership assignment before actions execute. |
| SQLite Database Access | `src/lib/db.ts`, `src/server-actions/*` | Uses `better-sqlite3` parameterized `.prepare(...).get/run/all(...)` statements across panel queries, preventing SQL injection. |
| Brute-Force Protection | `src/lib/rateLimit.ts` | Tracks failed password, TOTP, Google OAuth, password-change, and MCP bearer attempts per validated IP and account with sliding lockout windows. |
| OAuth Secret Handling | `src/lib/googleAuth.ts` | Google client secret and HMAC-signed OAuth state remain strictly server-side; public helper strips secrets before sending status to settings UI. |
| Dependency Security | `package.json`, `package-lock.json` | Verified via `npm audit --audit-level=moderate` (`0 vulnerabilities`). |

---

## PoC Verification

### 1. Forged `X-Forwarded-Host` CSRF Bypass Blocked
#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Site Request Forgery Host Header Spoofing |
| Impact | High |
| Affected File | `src/lib/csrf.ts:14` |
| Test Scenario | `POST /api/auth/refresh` with `Host: panel.example.com`, `Origin: https://attacker.example`, `X-Forwarded-Host: attacker.example`, `Sec-Fetch-Site: cross-site` |

#### How It Was Fixed
`originRefusal()` now rejects `Sec-Fetch-Site: cross-site` outside AI Studio preview iframes and omits `X-Forwarded-Host` from the allowed `Origin` host set so only the real `Host` or configured `PANEL_HOST` is trusted.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/auth/refresh` enters handler and invokes `originRefusal(req.headers)` (`src/app/api/auth/refresh/route.ts:19`). | Enters CSRF guard |
| 2 | `originRefusal()` inspects `sec-fetch-site: cross-site` (`src/lib/csrf.ts:17`). | Returns `{ status: 403, message: "cross-site request blocked" }` |
| 3 | Even without `Sec-Fetch-Site`, `allowed` (`src/lib/csrf.ts:39-53`) excludes `X-Forwarded-Host`, so `attacker.example` is absent (`src/lib/csrf.ts:57`). | Returns `403 origin mismatch` (**Blocked**) |

#### Conclusion
**Fix Verified** - Spoofing `X-Forwarded-Host` can no longer whitelist a foreign `Origin` or reach token refresh and state-changing actions.

---

### 2. Redirect-Based SSRF Blocked on Custom DDNS Webhook
#### Summary
| Field | Value |
|---|---|
| Issue Type | Server-Side Request Forgery via HTTP Redirect |
| Impact | High |
| Affected File | `src/lib/liveAccess.ts:576` |
| Test Scenario | Custom webhook configured at a public URL returning `302 Found -> http://127.0.0.1:8080/internal` |

#### How It Was Fixed
Outbound `fetch()` calls for `custom_webhook` DDNS syncs now specify `redirect: "error"`, aborting any HTTP redirect response before connecting to an internal or metadata IP.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `syncLiveAccessNow()` validates the webhook URL with `validateWebhookUrl(cfg.webhookUrl)` (`src/lib/liveAccess.ts:568`). | Initial private/loopback URLs rejected |
| 2 | `fetch(target, { ..., redirect: "error" })` (`src/lib/liveAccess.ts:573-579`) receives HTTP `302`. | `fetch` rejects redirect automatically |
| 3 | Catch block logs sync error status without connecting to `127.0.0.1` (`src/lib/liveAccess.ts:595`). | **Handled Safely** |

#### Conclusion
**Fix Verified** - External webhook endpoints cannot pivot panel outbound requests to loopback or cloud metadata services via redirects.

---

### 3. Direct IP & IP:Port Access Lock Switch Enforcement
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unwanted Exposure via Raw IP / IP:Port After Domain Configuration |
| Impact | Medium |
| Affected File | `src/proxy.ts:38`, `src/app/api/files/upload/route.ts:27` |
| Test Scenario | Request to `GET http://203.0.113.42:3000/login` or `POST http://203.0.113.42:10000/api/files/upload` when `panelHost="panel.example.com"` and Direct IP Lock switch is ON |

#### How It Was Fixed
When the admin enables the Direct IP & IP:Port lock switch (`toggleIpPanelAccessAction(true)` after saving a valid domain), `ip-lock.json` records `blockDirectIp: true` and `panelHost`. Both `src/proxy.ts` and `/api/files/upload` parse the `Host` header, exempt loopback (`127.0.0.1`, `localhost`, `::1`) and preview domains, and reject IP literal hosts with HTTP 403.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request with `Host: 203.0.113.42:3000` hits `proxy()` (`src/proxy.ts:38`). | Lock state read (`blockDirectIp: true`, `panelHost: "panel.example.com"`) |
| 2 | `extractHostWithoutPort("203.0.113.42:3000")` yields `"203.0.113.42"` (`src/proxy.ts:39`). | Parsed as IP literal (`isIP !== 0`) |
| 3 | Not loopback and not `.run.app` preview host (`src/proxy.ts:41`). | Immediately returns `HTTP 403` directing caller to `https://panel.example.com/` |

#### Conclusion
**Fix Verified** - Once the operator turns ON the optional lock switch after configuring a Host Panel Domain, attackers and scanners hitting raw `IP` or `IP:Port` receive `HTTP 403` across all web pages, API routes, and upload streams.

---

### 4. Path Traversal & Invalid Parameter Blocking on File Upload / Download & Terminal Exec
#### Summary
| Field | Value |
|---|---|
| Issue Type | Path Traversal & Unvalidated Command Metadata |
| Impact | High |
| Affected File | `src/app/api/files/upload/route.ts:48`, `src/app/api/files/download/route.ts:40`, `src/app/api/terminal/exec/route.ts:51` |
| Test Scenario | `GET /api/files/download?root=../etc&path=../../passwd` and `POST /api/terminal/exec` with `cwd: "/tmp/../etc"` or `run_as: "root;id"` |

#### How It Was Fixed
Added strict allowlist validation at the Next.js boundary for `root` (`^[a-z0-9_-]{1,32}$`), `..` segment rejection, NUL-byte checks, POSIX `run_as` username validation, and timeout clamping before touching preview handlers or the Rust agent socket.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Authenticated download request reaches `GET` (`src/app/api/files/download/route.ts:37`). | Enters boundary check |
| 2 | `!/^[a-z0-9_-]{1,32}$/.test(root)` and `path.split(/[\\/]/).includes("..")` match. | Immediately returns `400 invalid root or path` |
| 3 | Terminal request with `run_as: "root;id"` reaches `src/app/api/terminal/exec/route.ts:59`. | Returns `400 invalid run_as username` (**Blocked**) |

#### Conclusion
**Fix Verified** - Malformed roots, directory traversal segments, and unsafe terminal usernames are rejected at the Next.js boundary before reaching agent or filesystem layers.
