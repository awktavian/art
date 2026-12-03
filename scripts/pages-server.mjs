#!/usr/bin/env node

import { createReadStream } from "node:fs";
import { access, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mountPrefix = "/art";
const host = process.env.PAGES_HOST ?? "127.0.0.1";
const port = Number(process.env.PAGES_PORT ?? 4173);

export const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
};

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function resolvePublishedPath(
  urlPath,
  { rootDir = repoRoot, prefix = mountPrefix } = {},
) {
  if (typeof urlPath !== "string") {
    return { status: 400, filePath: null, size: 0 };
  }
  if (urlPath === prefix) {
    urlPath = `${prefix}/`;
  }
  if (!urlPath.startsWith(`${prefix}/`)) {
    return { status: 404, filePath: null, size: 0 };
  }

  let relativePath;
  try {
    relativePath = decodeURIComponent(urlPath.slice(prefix.length));
  } catch {
    return { status: 400, filePath: null, size: 0 };
  }
  if (relativePath.includes("\0")) {
    return { status: 400, filePath: null, size: 0 };
  }
  if (relativePath.startsWith("/")) relativePath = relativePath.slice(1);
  if (!relativePath) relativePath = "index.html";

  const normalizedRoot = resolve(rootDir);
  const candidates = [];
  if (relativePath.endsWith("/")) {
    candidates.push(join(normalizedRoot, relativePath, "index.html"));
  } else if (!extname(relativePath)) {
    candidates.push(join(normalizedRoot, relativePath));
    candidates.push(join(normalizedRoot, `${relativePath}.html`));
    candidates.push(join(normalizedRoot, relativePath, "index.html"));
  } else {
    candidates.push(join(normalizedRoot, relativePath));
  }

  for (const candidate of candidates) {
    const resolved = resolve(candidate);
    if (resolved !== normalizedRoot && !resolved.startsWith(`${normalizedRoot}${sep}`)) {
      continue;
    }
    if (await exists(resolved)) {
      const info = await stat(resolved);
      if (info.isFile()) return { status: 200, filePath: resolved, size: info.size };
    }
  }

  return { status: 404, filePath: null, size: 0 };
}

export function createPagesServer({ rootDir = repoRoot, prefix = mountPrefix } = {}) {
  return createServer(async (request, response) => {
    try {
      const method = request.method ?? "GET";
      if (method !== "GET" && method !== "HEAD") {
        response.writeHead(405, {
          Allow: "GET, HEAD",
          "Content-Type": "text/plain; charset=utf-8",
        });
        response.end("Method Not Allowed");
        return;
      }

      const rawUrl = request.url ?? "/";
      if (!rawUrl.startsWith("/") || rawUrl.startsWith("//")) {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Bad Request");
        return;
      }
      let url;
      try {
        url = new URL(rawUrl, "http://localhost");
      } catch {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Bad Request");
        return;
      }

      const result = await resolvePublishedPath(url.pathname, { rootDir, prefix });
      if (result.status === 400) {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Bad Request");
        return;
      }
      if (!result.filePath) {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        response.end(method === "HEAD" ? undefined : "Not Found");
        return;
      }

      const headers = {
        "Content-Type": mimeTypes[extname(result.filePath).toLowerCase()] ?? "application/octet-stream",
        "Content-Length": String(result.size),
      };
      response.writeHead(200, headers);
      if (method === "HEAD") {
        response.end();
        return;
      }

      const stream = createReadStream(result.filePath);
      stream.on("error", () => {
        if (!response.headersSent) {
          response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
          response.end("Internal Server Error");
        } else {
          response.destroy();
        }
      });
      stream.pipe(response);
    } catch {
      if (!response.headersSent) {
        response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("Internal Server Error");
      } else {
        response.destroy();
      }
    }
  });
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const server = createPagesServer();
  server.listen(port, host, () => {
    process.stdout.write(`pages-server: http://${host}:${port}${mountPrefix}/\n`);
  });
}
