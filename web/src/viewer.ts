import { clearPdf, rerender, setZoom, showPdf, zoomBy } from "./pdf";
import "./viewer.css";

const host = document.getElementById("pdf") as HTMLElement;
const live = document.getElementById("live") as HTMLElement;
const channel = "BroadcastChannel" in window ? new BroadcastChannel("jacaranda-pdf") : null;

async function load(url: string) {
  try {
    await showPdf(host, url);
    live.textContent = `Live · updated ${new Date().toLocaleTimeString()}`;
  } catch {
    clearPdf(host, "Could not load the PDF. Make sure you are signed in on the editor tab, then compile again.");
    live.textContent = "Not available";
  }
}

if (!channel) {
  clearPdf(host, "This browser can't link tabs, so the live preview is unavailable.");
} else {
  channel.onmessage = (e: MessageEvent) => {
    const d = e.data as { type?: string; url?: unknown } | null;
    if (d?.type === "pdf" && typeof d.url === "string" && d.url.startsWith("/api/projects/")) {
      void load(d.url);
    }
  };
  // Ask the editor tab for the PDF it is showing right now.
  channel.postMessage({ type: "hello" });
  window.setTimeout(() => {
    if (!host.querySelector("canvas")) {
      live.textContent = "No PDF yet";
      clearPdf(host, "No PDF yet. Compile in the editor tab and it will appear here.");
    }
  }, 2500);
}

host.addEventListener(
  "wheel",
  (ev) => {
    if (!ev.ctrlKey) return;
    ev.preventDefault();
    zoomBy(host, ev.deltaY < 0 ? 1.1 : 1 / 1.1);
  },
  { passive: false },
);

document.addEventListener("keydown", (ev) => {
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
  if (ev.key === "+" || ev.key === "=") zoomBy(host, 1.1);
  else if (ev.key === "-") zoomBy(host, 1 / 1.1);
  else if (ev.key === "0") setZoom(host, 1);
  else return;
  ev.preventDefault();
});

let lastWidth = 0;
let timer: number | undefined;
new ResizeObserver(() => {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    const w = host.clientWidth;
    if (w > 0 && Math.abs(w - lastWidth) > 2) {
      lastWidth = w;
      rerender(host);
    }
  }, 200);
}).observe(host);
