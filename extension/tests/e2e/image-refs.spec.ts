/** Images placed in the question: a chip that behaves as one word. */
import { test, expect, pair } from "./harness";
import type { Page } from "@playwright/test";

const field = (p: Page) => p.getByLabel("Message", { exact: true });

/** What is written, with each chip as <n> and the caret not shown. */
const written = (p: Page) =>
  field(p).evaluate((el) => {
    const read = (n: Node): string =>
      n instanceof HTMLElement && n.dataset.image ? `<${n.dataset.image}>` : n.nodeName === "BR" ? "\n" : n.nodeType === 3 ? (n as Text).data : [...n.childNodes].map(read).join("");
    return read(el);
  });

async function paste(p: Page, colour: string) {
  const had = await p.locator(".sk-tray .is-image").count();
  await field(p).evaluate(async (el, colour) => {
    const c = document.createElement("canvas");
    c.width = c.height = 60;
    const x = c.getContext("2d")!;
    x.fillStyle = colour;
    x.fillRect(0, 0, 60, 60);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!)));
    const data = new DataTransfer();
    data.items.add(new File([blob], "i.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, colour);
  await expect(p.locator(".sk-tray .is-image")).toHaveCount(had + 1);
  await expect(field(p).locator(".sk-ref").nth(had)).toBeVisible();
}

test("images are pasted into the sentence, moved, deleted and sent as words", async ({ harness }) => {
  const { panel } = harness;
  await pair(harness);
  await panel.setViewportSize({ width: 400, height: 720 });
  const keys = panel.keyboard;
  const text = () => written(panel);
  await field(panel).click();
  await keys.type("what is here");
  await paste(panel, "red");
  await keys.type("and on here");
  await paste(panel, "blue");
  await expect.poll(text).toBe("what is here <1> and on here <2> ");

  // Typing straight after a chip, and a line of its own.
  await keys.press("Backspace");
  await keys.type("?");
  await keys.press("Shift+Enter");
  await keys.type("thanks");
  await expect.poll(text).toBe("what is here <1> and on here <2>?\nthanks");
  for (let i = 0; i < 7; i++) await keys.press("Backspace");
  await expect.poll(async () => (await text()).trimEnd()).toBe("what is here <1> and on here <2>?");

  // Dragged past the other one, by its middle, as a mouse would.
  const chips = field(panel).locator(".sk-ref");
  const target = (await chips.nth(1).boundingBox())!;
  await chips.nth(0).dragTo(chips.nth(1), { targetPosition: { x: target.width - 3, y: target.height / 2 } });
  await expect.poll(async () => (await text()).trimEnd()).toBe("what is here and on here <2> <1>?");
  await keys.press("ControlOrMeta+z");
  await expect.poll(async () => (await text()).trimEnd()).toBe("what is here <1> and on here <2>?");

  // One Backspace takes the whole chip; its image stays attached, and can be
  // put back from the tray by dragging it there.
  await keys.press("ControlOrMeta+ArrowDown");
  await keys.press("End");
  await keys.press("ArrowLeft");
  await keys.press("Backspace");
  await expect.poll(async () => (await text()).trimEnd()).toBe("what is here <1> and on here ?");
  await expect(panel.locator(".sk-tray .is-image")).toHaveCount(2);
  await panel.locator(".sk-tray .is-image").nth(1).dragTo(chips.nth(0), { targetPosition: { x: 2, y: 8 } });
  await expect.poll(async () => (await text()).trimEnd()).toBe("what is here <2> <1> and on here ?");

  // Copied whole and pasted back over itself.
  await keys.press("ControlOrMeta+a");
  await keys.press("ControlOrMeta+x");
  await expect.poll(text).toBe("");
  await keys.press("ControlOrMeta+v");
  await expect.poll(async () => (await text()).trimEnd()).toBe("what is here <2> <1> and on here ?");

  // Removing the first image takes its chip along, and the second is now 1.
  await panel.locator(".sk-tray").getByLabel("Remove").first().click();
  await expect.poll(async () => (await text()).trimEnd()).toBe("what is here <1> and on here ?");
  await panel.locator(".sk-tray").getByLabel("Remove").first().click();
  await expect.poll(async () => (await text()).trimEnd()).toBe("what is here and on here ?");
});

test("the transcript keeps the chips, and Up brings the words back without them", async ({ harness }) => {
  const { panel } = harness;
  await pair(harness);
  const { join } = await import("node:path");
  harness.aiss("runtimes", "command", "claude-code", join(import.meta.dirname, "../../../server/testdata/fakes/argv.sh"));
  harness.aiss("models", "--set", "claude-code", "haiku");
  await panel.reload();
  await expect(panel.locator(".sk-chip-model")).toContainText("haiku", { timeout: 20000 });
  await field(panel).click();
  await panel.keyboard.type("colour of");
  await paste(panel, "green");
  await panel.keyboard.press("Enter");
  const bubble = panel.locator(".sk-msg.user .sk-bubble");
  await expect(bubble.locator(".sk-ref")).toHaveText("Image 1");
  await expect(bubble).toHaveText("colour of Image 1");
  await expect(panel.locator(".sk-msg.ai .sk-ai-body")).toContainText("refers to it as [Image 1]", { timeout: 30000 });
  await field(panel).click();
  await panel.keyboard.press("ArrowUp");
  await expect.poll(() => written(panel)).toBe("colour of");
});
