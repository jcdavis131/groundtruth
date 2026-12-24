// Static server for web/ that passes /api/* to the live site, so the page runs here as it would there.
//   node tools/serve.mjs [port] [--saved]   --saved answers cell, scene and terrain from tests-data/austin, whatever cell is asked for
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".wasm": "application/wasm", ".css": "text/css", ".json": "application/json", ".jpg": "image/jpeg", ".txt": "text/plain" };
// The live site's own policy, so that anything it would block is blocked here too.
export const POLICY = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss:; media-src 'self' blob: https:; worker-src 'self' blob:; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
/** Where /api goes: the live site, or DROP_SITE=http://127.0.0.1:3917 for a build of the site on this machine. */
const SITE = process.env.DROP_SITE ?? "https://www.arxiviq.com";
export function serve({ port = 0, saved = false, dir = join(root, "../map/public/drop"), log = () => {} } = {}) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    try {
      if (url.pathname.startsWith("/api/")) {
        const part = /^\/api\/world\/(cell|scene|terrain)$/.exec(url.pathname)?.[1], kind = part === "cell" ? (url.searchParams.get("part") === "ground" ? "terrain" : "scene") : part;
        if (saved && kind) return res.writeHead(200, { "content-type": "application/json" }).end(await readFile(join(root, `tests-data/austin/${kind}.json`)));
        const reply = await fetch(`${SITE}${url.pathname}${url.search}`, { headers: { "user-agent": "universe-probe/1.0" } });
        log(reply.status, url.pathname + url.search);
        const head = { "content-type": reply.headers.get("content-type") ?? "application/json" };
        if (reply.headers.get("retry-after")) head["retry-after"] = reply.headers.get("retry-after");
        return res.writeHead(reply.status, head).end(Buffer.from(await reply.arrayBuffer()));
      }
      const path = normalize(url.pathname.replace(/^\/drop(?=\/)/, "")).replace(/^([/\\])+/, "");
      if (path.startsWith("..")) return res.writeHead(403).end();
      const body = await readFile(join(dir, path || "index.html"));
      res.writeHead(200, { "content-type": types[extname(path || "index.html")] ?? "application/octet-stream", "content-security-policy": POLICY, "x-frame-options": "DENY" }).end(body);
    } catch (error) { log(error.message); res.writeHead(error.code === "ENOENT" ? 404 : 502).end(String(error.message)); }
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok({ port: server.address().port, close: () => server.close() })));
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { port } = await serve({ port: Number(process.argv[2]) || 8787, saved: process.argv.includes("--saved"), log: console.log });
  console.log(`http://127.0.0.1:${port}/drop/index.html`);
}
