import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

/** The page around the panel when it runs in a browser tab. See server/browserHost.ts. */

const key = document.querySelector<HTMLMetaElement>('meta[name="studio-key"]')!.content;
const panel = document.getElementById("panel") as HTMLIFrameElement;
const stopped = document.getElementById("stopped")!;

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Studio-Key": key },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json() as Promise<T>;
}

const bridge = new AppBridge(
  null,
  { name: "Video Studio browser", version: "1.0.0" },
  { serverTools: {}, message: { text: {} }, openLinks: {} },
  { hostContext: {} },
);
bridge.oncalltool = (params) => post("/call", params);
bridge.onmessage = async ({ content }) => {
  const text = content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  const { opened } = await post<{ opened: boolean }>("/claude", { text });
  return opened ? {} : { isError: true };
};
bridge.onopenlink = async ({ url }) => {
  if (!/^https?:$/.test(new URL(url).protocol)) return { isError: true };
  window.open(url, "_blank", "noopener");
  return {};
};

await bridge.connect(new PostMessageTransport(panel.contentWindow!, panel.contentWindow!));
panel.src = `/panel?key=${key}`;

// Keeps the server running while this tab is open. A restarted server has a new key, so reload.
new EventSource(`/alive?key=${key}`).onerror = () => {
  stopped.hidden = false;
  const retry = setInterval(async () => {
    const back = await fetch("/health").then((r) => r.ok, () => false);
    if (back) {
      clearInterval(retry);
      location.reload();
    }
  }, 2000);
};
