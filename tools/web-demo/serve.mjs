#!/usr/bin/env bun
/**
 * Tiny static file server for the Wave 2 e2e demo harness.
 *
 * Serves this directory at http://localhost:8080/ and sends
 * `Service-Worker-Allowed: /` on pushto-sw.js so the drop-in worker can be
 * registered at root scope ('/') even if it were ever served from a
 * subpath. Not strictly required when serving from the directory root (the
 * default scope already covers '/'), but this matches PLAN §6.2's harness
 * requirement and makes the demo robust to being reverse-proxied under a
 * prefix later.
 *
 * Plain .mjs (not .ts) on purpose — this is a throwaway local test tool, not
 * part of the published package, so it isn't worth pulling in bun-types/
 * @types/node as a new dependency just to type-check a 50-line script.
 *
 * Usage:
 *   bun run tools/web-demo/serve.mjs [port]
 */

import { extname, join, normalize } from 'node:path';

const ROOT = import.meta.dir;
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 8080);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

Bun.serve({
  port: PORT,
  hostname: '0.0.0.0',
  async fetch(request) {
    const url = new URL(request.url);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';

    // Prevent path traversal outside ROOT.
    const filePath = normalize(join(ROOT, pathname));
    if (!filePath.startsWith(ROOT)) {
      return new Response('Forbidden', { status: 403 });
    }

    const file = Bun.file(filePath);
    if (!(await file.exists())) {
      return new Response('Not found', { status: 404 });
    }

    const headers = {
      'Content-Type': MIME[extname(filePath)] ?? 'application/octet-stream',
      // Never cache the SW file — a stale cached copy during iterative local
      // testing is a classic footgun (PLAN §6.2's harness must always serve
      // the latest build).
      'Cache-Control': 'no-store',
    };
    if (pathname === '/pushto-sw.js') {
      // Lets a service worker served from ANY path control the whole
      // origin ('/'). Harmless (and inert) when already served from root,
      // but keeps the harness correct if ever reverse-proxied under a
      // subpath (PLAN §6.2).
      headers['Service-Worker-Allowed'] = '/';
    }

    return new Response(file, { headers });
  },
});

console.log(`web-demo serving http://localhost:${PORT} (Ctrl+C to stop)`);
