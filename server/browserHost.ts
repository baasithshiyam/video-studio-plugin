import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * Runs the panel in an ordinary browser tab instead of inside an MCP client. The page at `/` plays
 * the client's part: it frames the panel and passes its tool calls to the server in this process.
 */

const APP_URI = "ui://video-studio/app.html";
const HEALTH_NAME = "video-studio-browser";
const IDLE_EXIT_MS = 30 * 60_000;
const MAX_BODY_BYTES = 32 * 1024 * 1024;

function browserPort(): number {
  return Number(process.env.VIDEO_STUDIO_BROWSER_PORT) || 47830;
}

export async function isBrowserHostRunning(): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${browserPort()}/health`, { signal: AbortSignal.timeout(1500) });
    return (await res.text()) === HEALTH_NAME;
  } catch {
    return false;
  }
}

function hostPage(key: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="studio-key" content="${key}">
<title>Video Studio</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%23181a20'/%3E%3Cpath d='M12 9l12 7-12 7z' fill='%23ff8a3d'/%3E%3C/svg%3E">
<style>
:root { color-scheme: light dark; }
html, body { margin: 0; height: 100%; }
iframe { border: 0; width: 100%; height: 100dvh; display: block; }
#stopped { position: fixed; inset: 0; display: grid; place-content: center; gap: 8px; padding: 24px; text-align: center; font: 16px/1.5 system-ui, sans-serif; background: Canvas; color: CanvasText; }
#stopped[hidden] { display: none; }
#stopped h1 { font-size: 22px; margin: 0; }
#stopped p { margin: 0; }
</style>
</head>
<body>
<iframe id="panel" title="Video Studio" allow="clipboard-write; fullscreen; autoplay" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"></iframe>
<div id="stopped" role="alert" hidden><h1>Video Studio has stopped</h1><p>Open it again from its icon. This page will reconnect by itself.</p></div>
<script type="module" src="/browser-host.js"></script>
</body>
</html>`;
}

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

/** Open Claude with the request typed in. The user still presses Enter to send it. */
function openInClaude(text: string, workspace: string): Promise<boolean> {
  const url = `claude://code/new?q=${encodeURIComponent(text)}&folder=${encodeURIComponent(workspace)}`;
  if (process.platform !== "darwin") return Promise.resolve(false);
  return new Promise((resolve) => execFile("/usr/bin/open", [url], (err) => resolve(!err)));
}

export async function startBrowserHost(
  server: McpServer,
  options: { workspace: () => string; onIdle: () => Promise<void> },
): Promise<void> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "video-studio-browser", version: "1.0.0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

  const port = browserPort();
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const key = crypto.randomBytes(24).toString("hex");
  const scriptPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "ui", "browser-host.js");

  const openPages = new Set<http.ServerResponse>();
  let idleTimer: NodeJS.Timeout | undefined;
  const watchIdle = () => {
    clearTimeout(idleTimer);
    if (openPages.size === 0) idleTimer = setTimeout(() => void options.onIdle(), IDLE_EXIT_MS);
  };

  const listener = http.createServer(async (req, res) => {
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, {
        "Content-Type": `${type}; charset=utf-8`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      });
      res.end(body);
    };
    try {
      // The tools can change files, so other websites must not reach them: the Host check stops
      // DNS rebinding, and the key is only readable by a page served from here.
      if (!allowedHosts.has(req.headers.host ?? "")) return send(403, "text/plain", "Forbidden");
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      const route = `${req.method} ${url.pathname}`;

      if (route === "GET /health") return send(200, "text/plain", HEALTH_NAME);
      if (route === "GET /") {
        res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
        return send(200, "text/html", hostPage(key));
      }
      if (route === "GET /browser-host.js") {
        return send(200, "text/javascript", fs.readFileSync(scriptPath, "utf-8"));
      }

      const given = req.headers["x-studio-key"] ?? url.searchParams.get("key");
      if (given !== key) return send(403, "text/plain", "Forbidden");

      if (route === "GET /alive") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
        res.write("retry: 2000\n\n");
        openPages.add(res);
        watchIdle();
        req.on("close", () => {
          openPages.delete(res);
          watchIdle();
        });
        return;
      }
      if (route === "GET /panel") {
        const { contents } = await client.readResource({ uri: APP_URI });
        const page = contents[0] as unknown as {
          text: string;
          _meta: { ui: { csp: { resourceDomains: string[]; connectDomains: string[] } } };
        };
        const { resourceDomains, connectDomains } = page._meta.ui.csp;
        const assets = resourceDomains.join(" ");
        res.setHeader(
          "Content-Security-Policy",
          [
            "default-src 'none'",
            `script-src 'unsafe-inline' ${assets}`,
            `style-src 'unsafe-inline' ${assets}`,
            `img-src data: blob: ${assets}`,
            `media-src data: blob: ${assets}`,
            `font-src data: ${assets}`,
            `connect-src ${connectDomains.join(" ")}`,
            "base-uri 'none'",
            "frame-ancestors 'self'",
          ].join("; "),
        );
        return send(200, "text/html", page.text);
      }
      if (route === "POST /call") {
        const { name, arguments: args } = JSON.parse(await readBody(req)) as {
          name: string;
          arguments?: Record<string, unknown>;
        };
        const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 10 * 60_000 });
        return send(200, "application/json", JSON.stringify(result));
      }
      if (route === "POST /claude") {
        const { text } = JSON.parse(await readBody(req)) as { text: string };
        const opened = await openInClaude(text, options.workspace());
        return send(200, "application/json", JSON.stringify({ opened }));
      }
      return send(404, "text/plain", "Not found");
    } catch (err) {
      if (res.headersSent) res.end();
      else send(500, "text/plain", err instanceof Error ? err.message : String(err));
    }
  });

  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(port, "127.0.0.1", resolve);
  });
  watchIdle();
  console.log(`Video Studio is at http://127.0.0.1:${port}`);
}
