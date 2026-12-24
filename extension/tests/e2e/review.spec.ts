/**
 * The pane as it is used for longer than one question: follow-ups, pasted
 * images, a long model list, shortcuts while it is open, and leaving a page
 * while it is still being answered about.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, expect, pair, type Harness } from "./harness";
import type { Page } from "@playwright/test";

const fakes = join(fileURLToPath(new URL(".", import.meta.url)), "../../../server/testdata/fakes");
const PAGE_QUESTION = /^Send page text with your questions on/;

/** Stands a fake in for an installed agent, and makes it the default. */
async function pretend(h: Harness, runtime: string, script: string, model: string) {
  h.aiss("runtimes", "command", runtime, join(fakes, script));
  h.aiss("models", "--set", runtime, model);
  await h.panel.reload();
  await expect(h.panel.locator(".sk-chip-model")).toContainText(new RegExp(model, "i"), { timeout: 20000 });
}

/** Puts an image on the clipboard event, the way ⌘V on a screenshot does. */
async function pasteImage(panel: Page) {
  await panel.getByLabel("Message", { exact: true }).evaluate(async (field) => {
    const c = document.createElement("canvas");
    c.width = 3200;
    c.height = 1600;
    c.getContext("2d")!.fillRect(0, 0, 1600, 1600);
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), "image/png"));
    const data = new DataTransfer();
    data.items.add(new File([blob], "image.png", { type: "image/png" }));
    field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
}

const answers = (panel: Page) => panel.locator(".sk-msg.ai .sk-ai-body");

test("a follow-up to a picked element does not ask for the page", async ({ harness }) => {
  const { panel, context, fixture } = harness;
  await pair(harness);
  const tab = await context.newPage();
  await tab.goto(fixture("pricing.html"));
  await panel.bringToFront();
  await panel.getByLabel("Pick an element from the page").click();
  await tab.bringToFront();
  const tier = tab.locator("article.pg-tier.featured");
  await tier.hover();
  await tier.click();
  await panel.bringToFront();
  await expect(panel.locator(".sk-tray .sk-ctx")).toHaveCount(1);

  for (const [i, text] of ["What is this?", "And what does it cost?"].entries()) {
    await panel.getByLabel("Message", { exact: true }).fill(text);
    await panel.getByLabel("Send").click();
    await expect(answers(panel)).toHaveCount(i + 1);
    await expect(panel.getByLabel("Send")).toBeVisible({ timeout: 30000 });
  }
  await expect(panel.getByText(PAGE_QUESTION)).toHaveCount(0);
  // The switch says what is going, and turning it on sends it.
  const pageText = panel.getByRole("switch", { name: /Page text/ });
  await expect(pageText).toHaveAttribute("aria-checked", "false");
  await expect(answers(panel).last()).not.toContainText("unlimited seats");
  await pageText.click();
  await expect(pageText).toHaveAttribute("aria-checked", "true");
  await panel.getByLabel("Message", { exact: true }).fill("And the rest of the page?");
  await panel.getByLabel("Send").click();
  await expect(answers(panel).last()).toContainText("unlimited seats", { timeout: 30000 });
});

test("a link within the page keeps the chat", async ({ harness }) => {
  const { panel, context, fixture } = harness;
  await pair(harness);
  const tab = await context.newPage();
  await tab.goto(fixture("pricing.html"));
  await panel.bringToFront();
  await panel.getByLabel("Message", { exact: true }).fill("What is this?");
  await panel.getByLabel("Send").click();
  await panel.getByRole("button", { name: "Without it" }).click();
  await expect(answers(panel)).toHaveCount(1);
  await tab.evaluate(() => (location.hash = "faq"));
  await panel.waitForTimeout(800);
  await expect(panel.locator(".sk-msg.user")).toHaveCount(1);
});

test("an image is pasted, shown, sent and kept", async ({ harness }) => {
  const { panel } = harness;
  await pair(harness);
  await pretend(harness, "claude-code", "argv.sh", "haiku");

  await pasteImage(panel);
  const chip = panel.locator(".sk-tray .sk-ctx.is-image");
  await expect(chip.locator("img")).toBeVisible();
  await expect(chip).toContainText("Image 1");
  await panel.getByLabel("Message", { exact: true }).fill("What is in this?");
  await panel.getByLabel("Send").click();
  await expect(panel.getByText(PAGE_QUESTION)).toHaveCount(0);
  await expect(answers(panel)).toContainText(/It is the file .*attachments.*\.png/, { timeout: 30000 });

  // The thumbnail comes back from the server with the transcript.
  await panel.reload();
  await expect(panel.locator(".sk-msg-ctx .sk-ctx.is-image img")).toBeVisible({ timeout: 20000 });
});

test("an image is refused before the turn by a runtime that cannot take one", async ({ harness }) => {
  const { panel } = harness;
  await pair(harness);
  await pasteImage(panel);
  await panel.getByLabel("Message", { exact: true }).fill("What is in this?");
  await expect(panel.getByText(/can't be sent images/)).toBeVisible();
  await expect(panel.getByLabel("Send")).toBeDisabled();
  await panel.locator(".sk-tray").getByLabel("Remove").click();
  await expect(panel.getByLabel("Send")).toBeEnabled();
});

test("the switcher is searched and chosen from by keyboard, and remembers", async ({ harness }) => {
  const { panel } = harness;
  await pair(harness);
  await pretend(harness, "claude-code", "argv.sh", "opus");

  await panel.locator(".sk-chip-model").click();
  await expect(panel.getByLabel("Find a model")).toBeFocused();
  await panel.keyboard.type("haiku claude");
  await expect(panel.locator(".sk-model")).toHaveCount(1);
  await panel.keyboard.press("Enter");
  await expect(panel.locator(".sk-switcher")).toBeHidden();
  await expect(panel.locator(".sk-chip-model")).toContainText("haiku");
  await expect(panel.getByLabel("Message", { exact: true })).toBeFocused();

  await panel.reload();
  await panel.locator(".sk-chip-model").click();
  await expect(panel.getByRole("group", { name: "Recent" }).getByRole("option")).toHaveText([/haiku/]);
});

test("a shortcut works while the pane is already open", async ({ harness }) => {
  const { panel, context, extensionId } = harness;
  await pair(harness);
  await panel.getByLabel("Message", { exact: true }).fill("hello");
  await panel.getByLabel("Send").click();
  const without = panel.getByRole("button", { name: "Without it" });
  if (await without.isVisible({ timeout: 2000 }).catch(() => false)) await without.click();
  await expect(answers(panel)).toHaveCount(1);
  // The worker's message, sent from another of the extension's own pages:
  // Playwright cannot press a browser-level shortcut.
  const other = await context.newPage();
  await other.goto(`chrome-extension://${extensionId}/options.html`);
  const reply = await other.evaluate(() => chrome.runtime.sendMessage({ kind: "skope:command", command: "new-chat" }));
  expect(reply).toEqual({ received: true });
  await expect(panel.locator(".sk-msg")).toHaveCount(0);
});

test("a blocked site is neither read nor asked about", async ({ harness }) => {
  const { panel, context, fixture } = harness;
  await pair(harness);
  const tab = await context.newPage();
  await tab.goto(fixture("pricing.html"));
  await panel.evaluate(async () => {
    const { settings } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings: { ...settings, blockedHosts: ["127.0.0.1"], pageAccess: "always" } });
  });
  await panel.bringToFront();
  await expect(panel.getByRole("switch", { name: /Page text off/ })).toBeDisabled();
  await panel.getByLabel("Pick an element from the page").click();
  await expect(panel.getByText("This site is on your blocked list")).toBeVisible();
  await panel.getByLabel("Message", { exact: true }).fill("What is this?");
  await panel.getByLabel("Send").click();
  await expect(answers(panel)).toContainText("Growth caps", { timeout: 30000 });
  await expect(answers(panel)).not.toContainText("pricing.html");
});

test("a short pane scrolls its suggestions instead of covering the field", async ({ harness }) => {
  const { panel } = harness;
  await pair(harness);
  await panel.setViewportSize({ width: 400, height: 480 });
  const empty = (await panel.locator(".sk-empty").boundingBox())!;
  const composer = (await panel.locator(".sk-composer").boundingBox())!;
  expect(empty.y + empty.height).toBeLessThanOrEqual(composer.y + 1);
  await panel.getByRole("button", { name: "Explain the selected text" }).click();
});

test("the answer length says when it is not Auto, and stays until changed", async ({ harness }) => {
  const { panel } = harness;
  await pair(harness);
  const button = panel.locator(".sk-len");
  await expect(button).toHaveText("");
  await button.click();
  await expect(panel.getByRole("menuitemradio", { name: /^Auto/ })).toBeFocused();
  await panel.keyboard.press("ArrowDown");
  await panel.keyboard.press("ArrowDown");
  await panel.keyboard.press("Enter");
  await expect(button).toHaveText("Short");
  await panel.reload();
  await expect(button).toHaveText("Short");
  await panel.getByLabel("Message", { exact: true }).fill("hello");
  await panel.getByLabel("Send").click();
  const without = panel.getByRole("button", { name: "Without it" });
  if (await without.isVisible({ timeout: 2000 }).catch(() => false)) await without.click();
  await expect(answers(panel)).toContainText("Keep the answer short", { timeout: 30000 });
});

test("the chip names the version and the effort, and auto can be gone back to", async ({ harness }) => {
  const { panel } = harness;
  await pair(harness);
  await pretend(harness, "claude-code", "claude-alias.sh", "opus");
  await panel.setViewportSize({ width: 400, height: 700 });
  await panel.reload();
  const chip = panel.locator(".sk-chip-model");
  await expect(chip.locator(".name")).toHaveText("Opus 5.6");
  await expect(chip.locator(".eff")).toHaveText("auto");
  await expect(chip.locator(".eff")).toBeVisible();

  await chip.click();
  await panel.getByRole("button", { name: "medium", exact: true }).click();
  await expect(chip.locator(".eff")).toHaveText("medium");
  // All of it fits at the width the pane opens at, longest length included.
  await panel.keyboard.press("Escape");
  await panel.locator(".sk-len").click();
  await panel.getByRole("menuitemradio", { name: /^Detailed/ }).click();
  // In fractions of a pixel, which scrollWidth rounds off and an ellipsis does not.
  const cut = await chip.locator(".name").evaluate((e) => {
    const text = document.createRange();
    text.selectNodeContents(e);
    return text.getBoundingClientRect().width - e.getBoundingClientRect().width;
  });
  expect(cut).toBeLessThan(0.01);

  // The turn asks for the alias; the answer is signed by the version.
  await panel.getByLabel("Message", { exact: true }).fill("hello");
  await panel.getByLabel("Send").click();
  await expect(answers(panel)).toContainText("--model opus --effort medium", { timeout: 30000 });
  await expect(panel.locator(".sk-ai-head .mdl")).toHaveText("Opus 5.6");

  await chip.click();
  await panel.getByRole("button", { name: "auto", exact: true }).click();
  await expect(chip.locator(".eff")).toHaveText("auto");
});

test("a long path in a tool call does not push the thread sideways", async ({ harness }) => {
  const { panel } = harness;
  await pair(harness);
  await panel.setViewportSize({ width: 400, height: 600 });
  const spill = await panel.evaluate(() => {
    const t = document.createElement("div");
    t.className = "sk-thread";
    t.innerHTML = '<div class="sk-msg ai"><div class="sk-tool">Read <code></code></div></div>';
    t.querySelector("code")!.textContent = "/Users/someone/" + "a-long-folder-name/".repeat(8);
    document.querySelector(".sk-pane")!.append(t);
    const over = t.scrollWidth - t.clientWidth;
    t.remove();
    return over;
  });
  expect(spill).toBe(0);
});

test("page text turned on stays on across a site, and another site asks for itself", async ({ harness }) => {
  const { panel, context, fixture } = harness;
  await pair(harness);
  const tab = await context.newPage();
  const go = async (url: string) => {
    await tab.goto(url);
    await tab.bringToFront();
    await panel.bringToFront();
  };
  const ask = async (text: string) => {
    await panel.getByLabel("Message", { exact: true }).fill(text);
    await panel.getByLabel("Send").click();
  };
  const toggle = panel.getByRole("switch", { name: /Page text/ });
  const strip = panel.getByRole("button", { name: "Include page" });

  await go(fixture("pricing.html"));
  await expect(toggle).toHaveText("Page text off");
  await toggle.click();
  await expect(toggle).toHaveText("Page text on");
  await ask("one");
  await expect(answers(panel)).toHaveCount(1, { timeout: 30000 });
  await expect(strip).toHaveCount(0);

  // Another page of the same site: a fresh chat, and the switch holds.
  await go(fixture("pricing.html") + "?plan=team");
  await expect(answers(panel)).toHaveCount(0);
  await expect(toggle).toHaveText("Page text on");
  await ask("two");
  await expect(answers(panel)).toHaveCount(1, { timeout: 30000 });
  await expect(strip).toHaveCount(0);

  // Nobody said anything about this one.
  await go(fixture("pricing.html").replace("127.0.0.1", "localhost"));
  await expect(toggle).toHaveText("Page text off");
  await ask("three");
  await expect(strip).toBeVisible();
});
