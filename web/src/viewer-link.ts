// Keeps the separate PDF tab in step with the editor.
// pdf.ts announces every newly shown PDF; we pass its address on to the viewer tab.

const channel = "BroadcastChannel" in window ? new BroadcastChannel("jacaranda-pdf") : null;

let last: string | null = null;
let lastSent = "";

function send() {
  if (channel && last && last !== lastSent) {
    channel.postMessage({ type: "pdf", url: last });
    lastSent = last;
  }
}

window.addEventListener("pdf-shown", (ev) => {
  const url = (ev as CustomEvent<{ url: string }>).detail?.url;
  if (typeof url !== "string") return;
  last = url;
  send(); // re-renders of the same PDF (resize, zoom) have the same address and are skipped
});

// A newly opened viewer asks for the current PDF.
if (channel) {
  channel.onmessage = (e: MessageEvent) => {
    if ((e.data as { type?: string } | null)?.type === "hello" && last) {
      channel.postMessage({ type: "pdf", url: last });
      lastSent = last;
    }
  };
}

/** Open (or re-use) the live PDF tab. */
export function openViewer(): void {
  window.open("/preview", "jacaranda-pdf");
}
