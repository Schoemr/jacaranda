import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

let token = 0;
let currentTask: pdfjs.PDFDocumentLoadingTask | null = null;
let lastUrl: string | null = null;

/** 1 = fit to the pane's width. */
let zoom = 1;
let zoomTimer: number | undefined;

export const getZoom = (): number => zoom;

/**
 * Render every page of the PDF at `url` into `container`, scaled to its width
 * (times the zoom). A newer call cancels an older one that is still rendering.
 */
export async function showPdf(container: HTMLElement, url: string): Promise<void> {
  const mine = ++token;
  lastUrl = url;

  const task = pdfjs.getDocument({ url });
  let doc: pdfjs.PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (e) {
    void task.destroy();
    throw e;
  }
  if (mine !== token) {
    void task.destroy();
    return;
  }

  const width = Math.max((container.clientWidth - 24) * zoom, 100);
  const dpr = window.devicePixelRatio || 1;
  const canvases: HTMLCanvasElement[] = [];

  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    if (mine !== token) {
      void task.destroy();
      return;
    }
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / base.width });

    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas not supported");

    await page.render({
      canvas,
      canvasContext: ctx,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    }).promise;
    canvases.push(canvas);
  }

  if (mine !== token) {
    void task.destroy();
    return;
  }

  const scrollTop = container.scrollTop;
  const scrollLeft = container.scrollLeft;
  container.replaceChildren(...canvases);
  container.scrollTop = scrollTop;
  container.scrollLeft = scrollLeft;

  void currentTask?.destroy();
  currentTask = task;

  // Lets the separate PDF tab follow along (see viewer-link.ts).
  window.dispatchEvent(new CustomEvent("pdf-shown", { detail: { url } }));
}

/** Replace the preview with a message, and cancel any render still in flight. */
export function clearPdf(container: HTMLElement, message: string): void {
  token++;
  lastUrl = null;
  void currentTask?.destroy();
  currentTask = null;
  const el = document.createElement("div");
  el.id = "pdf-empty";
  el.textContent = message;
  container.replaceChildren(el);
}

/** Re-render the last PDF, e.g. after the pane is resized or zoomed. */
export function rerender(container: HTMLElement): void {
  if (lastUrl) void showPdf(container, lastUrl);
}

/**
 * Zoom immediately by scaling the existing pages, then re-render sharply
 * once the zooming pauses.
 */
export function setZoom(container: HTMLElement, next: number): void {
  const z = Math.min(4, Math.max(0.4, next));
  if (Math.abs(z - zoom) < 0.001) return;
  const ratio = z / zoom;
  zoom = z;

  const fx = container.scrollWidth ? container.scrollLeft / container.scrollWidth : 0;
  const fy = container.scrollHeight ? container.scrollTop / container.scrollHeight : 0;
  for (const c of container.querySelectorAll<HTMLCanvasElement>("canvas")) {
    c.style.width = `${parseFloat(c.style.width) * ratio}px`;
    c.style.height = `${parseFloat(c.style.height) * ratio}px`;
  }
  container.scrollLeft = fx * container.scrollWidth;
  container.scrollTop = fy * container.scrollHeight;

  window.clearTimeout(zoomTimer);
  zoomTimer = window.setTimeout(() => rerender(container), 250);
}

export const zoomBy = (container: HTMLElement, factor: number): void =>
  setZoom(container, zoom * factor);
