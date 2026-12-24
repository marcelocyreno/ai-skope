/**
 * Where in a question each attached image is meant.
 *
 * A reference is plain text — `[Image 2]`, the second image in the tray — so
 * the draft stays a string: it is sent, stored, copied, recalled and put back
 * like any other, and the model reads the same words the server titles the
 * image with (see images.go). Only the field and the transcript draw it as a
 * chip. Everything that edits one is here, away from the DOM.
 */
import type { ContextItem } from "@/api/types";

/** What a dragged reference carries, so the field knows it from other drops. */
export const REF_TYPE = "application/x-skope-image";

const pattern = () => /\[Image (\d+)\]/g;

export const refText = (n: number) => `[Image ${n}]`;

export interface Edit {
  text: string;
  caret: number;
}

export const isImage = (c: ContextItem) => c.type === "image";

/** An image's number: its place among the images, whatever else is attached. */
export function imageNumber(items: ContextItem[], index: number): number {
  return items.slice(0, index + 1).filter(isImage).length;
}

/**
 * The text in pieces, references apart. One with no such image is left as the
 * words it is: somebody may simply have typed them.
 */
export function splitRefs(text: string, images: number): (string | number)[] {
  const out: (string | number)[] = [];
  let from = 0;
  for (const m of text.matchAll(pattern())) {
    const n = Number(m[1]);
    if (n < 1 || n > images) continue;
    if (m.index > from) out.push(text.slice(from, m.index));
    out.push(n);
    from = m.index + m[0].length;
  }
  if (from < text.length) out.push(text.slice(from));
  return out;
}

export const hasRef = (text: string) => pattern().test(text);

/** Puts a reference at a position, spaced as a word would be. */
export function insertRef(text: string, at: number, n: number): Edit {
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before && !/[\s([{"'“‘]$/.test(before) ? " " : "";
  // Before punctuation there is no space; at the end there is one, because
  // that is where the next word goes.
  const trail = after === "" || /^[\p{L}\p{N}[]/u.test(after) ? " " : "";
  const put = lead + refText(n) + trail;
  return { text: before + put + after, caret: at + put.length };
}

/** Takes out the reference starting at a position, and the space it leaves. */
function cut(text: string, at: number): { text: string; at: number; length: number } {
  const ref = /^\[Image \d+\]/.exec(text.slice(at))?.[0] ?? "";
  let start = at;
  let end = at + ref.length;
  const next = text[end] ?? "";
  if (text[start - 1] === " " && (next === "" || /[\s?.,;:!)\]}]/.test(next))) start -= 1;
  else if (start === 0 && next === " ") end += 1;
  return { text: text.slice(0, start) + text.slice(end), at: start, length: end - start };
}

/** Moves the reference at one position to another. */
export function moveRef(text: string, from: number, to: number): Edit {
  const m = /^\[Image (\d+)\]/.exec(text.slice(from));
  if (!m || (to >= from && to <= from + m[0].length)) return { text, caret: to };
  const left = cut(text, from);
  const at = to <= left.at ? to : Math.max(left.at, to - left.length);
  return insertRef(left.text, at, Number(m[1]));
}

/** Rewrites every reference: to another number, or out when it maps to 0. */
function remap(text: string, to: (n: number) => number): string {
  for (const m of [...text.matchAll(pattern())].reverse()) {
    const n = to(Number(m[1]));
    text = n ? text.slice(0, m.index) + refText(n) + text.slice(m.index + m[0].length) : cut(text, m.index).text;
  }
  return text;
}

/** The text once image n is no longer attached; the later ones move up. */
export const withoutImage = (text: string, n: number) => remap(text, (x) => (x === n ? 0 : x > n ? x - 1 : x));

/** The text once some images have been attached ahead of its own. */
export const shiftRefs = (text: string, by: number) => remap(text, (x) => x + by);

/** The text with no references, for where the images do not go along. */
export const withoutRefs = (text: string) => remap(text, () => 0);
