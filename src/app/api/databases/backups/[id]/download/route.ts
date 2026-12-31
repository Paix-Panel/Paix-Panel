import fs from "node:fs";
import http from "node:http";
import { NextRequest } from "next/server";
import { relayBody } from "@/lib/agent";
import { getSession, isAdminRole } from "@/lib/auth";
import { config } from "@/lib/config";
import {
  canUseDbBackups,
  getAuthorizedArchive,
  resolveSafeLocalArchivePath,
} from "@/lib/dbBackups";
import { isDatabaseAllowed } from "@/lib/permissions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const session = await getSession();
  if (!session || session.needsTotp) {
    return new Response("unauthorized", { status: 401 });
  }
  if (!canUseDbBackups(session)) {
    return new Response("forbidden", { status: 403 });
  }

  const { id } = await context.params;
  if (!id || !/^[a-z0-9-]+$/i.test(id)) {
    return new Response("invalid archive id", { status: 400 });
  }

  const archive = getAuthorizedArchive(id, session.userId, session.role);
  if (!archive) {
    return new Response("not found", { status: 404 });
  }

  if (archive.engine === "panel" && !isAdminRole(session.role)) {
    return new Response("forbidden", { status: 403 });
  }
  if (archive.engine !== "panel") {
    const allowedAll = archive.databases.every((dbName) =>
      isDatabaseAllowed(session, dbName),
    );
    if (!allowedAll) {
      return new Response("forbidden", { status: 403 });
    }
  }

  const safeDownloadName = archive.file_name.replace(/[^A-Za-z0-9._-]/g, "_");
  const baseHeaders = {
    "Content-Type": "application/gzip",
    "Content-Disposition": `attachment; filename="${safeDownloadName}"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  };

  if (config.isPreviewMock || archive.storage_mode === "local") {
    try {
      const fullPath = resolveSafeLocalArchivePath(archive.storage_path);
      if (!fs.existsSync(fullPath)) {
        return new Response("archive file missing", { status: 404 });
      }
      const data = fs.readFileSync(fullPath);
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          ...baseHeaders,
          "Content-Length": String(data.byteLength),
        },
      });
    } catch {
      return new Response("invalid archive path", { status: 400 });
    }
  }

  const rel = archive.storage_path.replace(/^\/+/, "");
  if (!rel.startsWith("db-backups/") || rel.includes("..") || rel.includes("\0")) {
    return new Response("invalid archive path", { status: 400 });
  }
  const query = new URLSearchParams({ root: "drive", path: rel });

  return new Promise<Response>((resolve) => {
    const upstream = http.request(
      {
        socketPath: config.agentSocket,
        method: "GET",
        path: `/files/download?${query.toString()}`,
        headers: { Authorization: `Bearer ${config.agentToken}` },
      },
      (res) => {
        const status = res.statusCode ?? 500;
        if (status >= 400) {
          resolve(new Response("archive unavailable", { status }));
          return;
        }
        const stream = relayBody(res);
        resolve(
          new Response(stream, {
            status: 200,
            headers: baseHeaders,
          }),
        );
      },
    );
    upstream.on("error", (e) =>
      resolve(new Response(`agent unreachable: ${e.message}`, { status: 502 })),
    );
    upstream.end();
  });
}
