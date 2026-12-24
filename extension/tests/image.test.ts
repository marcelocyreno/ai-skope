import { describe, expect, it } from "vitest";
import { fit, pastedImages } from "@/pane/image";

const paste = (text: string, ...types: string[]) =>
  ({
    getData: (kind: string) => (kind === "text/plain" ? text : ""),
    files: types.map((type) => new File(["x"], "f", { type })),
  }) as unknown as DataTransfer;

describe("what counts as pasting an image", () => {
  it("takes the images and nothing else", () => {
    expect(pastedImages(paste("", "image/png", "application/pdf", "image/jpeg"))).toHaveLength(2);
    expect(pastedImages(null)).toEqual([]);
  });

  it("leaves a paste that has words in it alone", () => {
    // Copied spreadsheet cells arrive as text and as a picture of the cells.
    expect(pastedImages(paste("a\tb", "image/png"))).toEqual([]);
  });
});

describe("the size an image is sent at", () => {
  it("scales the long edge down, keeping the shape", () => {
    expect(fit(3136, 1568, 1568)).toEqual([1568, 784]);
    expect(fit(1000, 4000, 1000)).toEqual([250, 1000]);
  });
  it("never enlarges, and never rounds an edge away", () => {
    expect(fit(20, 10, 1568)).toEqual([20, 10]);
    expect(fit(10000, 1, 100)).toEqual([100, 1]);
  });
});
