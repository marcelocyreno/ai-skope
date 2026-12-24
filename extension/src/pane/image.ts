/**
 * A pasted picture, made ready to send.
 *
 * It is always drawn again rather than passed through. That scales a retina
 * screenshot down to what models look at anyway, turns whatever the clipboard
 * held into a format every agent reads, and leaves the original's metadata —
 * where a photo was taken, for one — behind.
 */
import type { ContextItem } from "@/api/types";

/** The long edge models scale images to themselves; more is only upload. */
const MAX_EDGE = 1568;
/** Base64 adds a third, and a message may carry several under one 8 MB cap. */
const MAX_BYTES = 1_200_000;
const THUMB_EDGE = 160;

/** The most images one message takes. Mirrors maxImages in chat/images.go. */
export const MAX_IMAGES = 4;

/** The size an image is drawn at to fit within an edge; never enlarged. */
export function fit(w: number, h: number, edge: number): [number, number] {
  const k = Math.min(1, edge / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/**
 * The images in a paste, unless it is really text. Copying cells or a slide
 * puts a picture of them on the clipboard beside the words, and there the
 * words are what was meant.
 */
export function pastedImages(data: DataTransfer | null): File[] {
  if (!data || data.getData("text/plain")) return [];
  return [...data.files].filter((f) => f.type.startsWith("image/"));
}

function draw(from: ImageBitmap, edge: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = fit(from.width, from.height, edge);
  canvas.getContext("2d")!.drawImage(from, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const bytesOf = (dataUrl: string) => (dataUrl.length - dataUrl.indexOf(",") - 1) * 0.75;

/** JPEG has no transparency: without a ground, clear pixels come out black. */
function jpeg(canvas: HTMLCanvasElement, quality: number): string {
  const ctx = canvas.getContext("2d")!;
  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", quality);
}

/** Reads an image into a context item, or throws if it is not one. */
export async function readImage(file: Blob): Promise<ContextItem> {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = draw(bitmap, MAX_EDGE);
    // PNG keeps the small text of a screenshot sharp; a photo is too big as
    // one, and is what JPEG is for.
    let url = canvas.toDataURL("image/png");
    for (const quality of [0.9, 0.75, 0.5]) {
      if (bytesOf(url) <= MAX_BYTES) break;
      url = jpeg(canvas, quality);
    }
    return {
      type: "image",
      data: url.slice(url.indexOf(",") + 1),
      thumb: jpeg(draw(bitmap, THUMB_EDGE), 0.8),
    };
  } finally {
    bitmap.close();
  }
}
