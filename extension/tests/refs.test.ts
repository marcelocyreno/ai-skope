import { describe, expect, it } from "vitest";
import { insertRef, moveRef, shiftRefs, splitRefs, withoutImage, withoutRefs } from "@/pane/refs";

/** A position written as a | in the text. */
const at = (marked: string) => [marked.replace("|", ""), marked.indexOf("|")] as const;
const shown = (e: { text: string; caret: number }) => `${e.text.slice(0, e.caret)}|${e.text.slice(e.caret)}`;

describe("placing a reference", () => {
  it.each([
    ["|", "[Image 1] |"],
    ["what is here|", "what is here [Image 1] |"],
    ["what is here |", "what is here [Image 1] |"],
    ["what is here |?", "what is here [Image 1]|?"],
    ["compare |with this", "compare [Image 1] |with this"],
    ["(|)", "([Image 1]|)"],
    ["one\n|", "one\n[Image 1] |"],
  ])("%s", (from, to) => {
    expect(shown(insertRef(...at(from), 1))).toBe(to);
  });
});

describe("moving a reference", () => {
  it("takes its space along and leaves the sentence whole", () => {
    const text = "what is in [Image 1]? and on here?";
    expect(moveRef(text, 11, text.length - 1).text).toBe("what is in? and on here [Image 1]?");
    expect(moveRef(text, 11, 0).text).toBe("[Image 1] what is in? and on here?");
  });
  it("swaps two", () => {
    expect(moveRef("[Image 1] [Image 2]", 10, 0).text).toBe("[Image 2] [Image 1]");
  });
  it("dropped on itself stays put", () => {
    expect(moveRef("a [Image 1] b", 2, 5).text).toBe("a [Image 1] b");
  });
});

describe("the images changing under the text", () => {
  it("drops a removed one and renumbers the rest", () => {
    expect(withoutImage("a [Image 1], b [Image 2], c [Image 3]?", 2)).toBe("a [Image 1], b, c [Image 2]?");
  });
  it("makes room for images put back in front", () => {
    expect(shiftRefs("see [Image 1]", 2)).toBe("see [Image 3]");
  });
  it("leaves none in a recalled message, whose images did not come back", () => {
    expect(withoutRefs("colours here [Image 1]? and [Image 2]?")).toBe("colours here? and?");
  });
});

it("only draws references to images there are", () => {
  expect(splitRefs("a [Image 1] b [Image 2]", 1)).toEqual(["a ", 1, " b [Image 2]"]);
  expect(splitRefs("[Image 0]", 1)).toEqual(["[Image 0]"]);
});
