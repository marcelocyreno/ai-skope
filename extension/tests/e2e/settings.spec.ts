/** The settings: the sheet in the pane, and the page behind it. */
import { test, expect, pair, type Harness } from "./harness";

async function openPage(h: Harness, section = "") {
  const page = await h.context.newPage();
  await page.goto(`chrome-extension://${h.extensionId}/options.html${section && `#${section}`}`);
  return page;
}
const api = (h: Harness, path: string) =>
  fetch(`${h.serverUrl}${path}`, { headers: { Authorization: `Bearer ${h.token}` } }).then((r) => r.json());

test("the sheet fits without scrolling, blocks the site, and reuses one settings tab", async ({ harness }) => {
  const { panel, context, fixture } = harness;
  await pair(harness);
  const tab = await context.newPage();
  await tab.goto(fixture("pricing.html"));
  await panel.bringToFront();
  await panel.setViewportSize({ width: 400, height: 720 });
  await panel.getByLabel("Settings").click();
  const body = panel.locator(".sk-settings .bd");
  expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);

  const block = panel.getByRole("switch", { name: "Block this site" });
  await block.click();
  await expect(block).toHaveAttribute("aria-checked", "true");
  await block.click();
  await expect(block).toHaveAttribute("aria-checked", "false");

  const tabs = () => context.pages().filter((p) => p.url().includes("options.html"));
  await panel.getByRole("button", { name: /^Folders/ }).click();
  await expect.poll(() => tabs().map((p) => p.url().split("#")[1])).toEqual(["folders"]);
  await panel.getByRole("button", { name: /^Server/ }).click();
  await expect.poll(() => tabs().map((p) => p.url().split("#")[1])).toEqual(["server"]);
});

test("the default model is saved as it is chosen", async ({ harness }) => {
  await pair(harness);
  const page = await openPage(harness, "models");
  const select = page.getByLabel("Default model");
  await expect(select).not.toHaveValue("");
  const other = await select.locator("option").evaluateAll((all) => {
    const now = (all[0].closest("select") as HTMLSelectElement).value;
    return (all as HTMLOptionElement[]).map((o) => o.value).find((v) => v && v !== now);
  });
  test.skip(!other, "this machine has only one model to choose from");
  await select.selectOption(other!);
  await expect.poll(async () => (await api(harness, "/v1/models")).default.model).toBe(other!.split("\0")[2]);
});

test("removing a folder asks first, and keeping it up to date is a switch", async ({ harness }) => {
  await pair(harness);
  const page = await openPage(harness, "folders");
  const row = page.locator(".sk-folder");
  const watch = row.getByRole("switch");
  await expect(watch).toHaveAttribute("aria-checked", "false");
  await watch.click();
  await expect(watch).toHaveAttribute("aria-checked", "true");

  await row.getByRole("button", { name: "Remove folder" }).click();
  await expect(row).toHaveCount(1);
  await row.getByRole("button", { name: "Remove?" }).click();
  await expect(row).toHaveCount(0);
});

test("a server address off this computer is refused, and the page says when the server is gone", async ({ harness }) => {
  await pair(harness);
  const page = await openPage(harness, "server");
  const url = page.getByLabel("Server URL");
  await expect(url).toHaveValue(harness.serverUrl);
  await url.fill("http://example.com:7331");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText("runs on this computer");
  await url.fill("http://127.0.0.1:9");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("brew install")).toBeVisible();
  await expect(page.getByText(/isn't reachable/)).toHaveCount(2); // Models and Folders
});

test("a key starts out usable by every agent that takes one", async ({ harness }) => {
  await pair(harness);
  const agents = (await api(harness, "/v1/runtimes")).runtimes.filter((r: { usesProviders: boolean; available: boolean }) => r.usesProviders && r.available);
  test.skip(agents.length === 0, "no installed agent takes a key");
  const page = await openPage(harness, "models");
  await page.getByRole("button", { name: "Add a key" }).click();
  // Ollama, at an address nothing answers on: no key and no network needed.
  await page.getByLabel("Provider").selectOption("ollama");
  await page.getByLabel("Address").fill("http://127.0.0.1:9");
  await page.getByRole("button", { name: "Add key" }).click();
  const row = page.locator(".sk-provider");
  await expect(row).toHaveCount(1);
  await expect(row.locator('.sk-chk[aria-pressed="true"]')).toHaveCount(agents.length);
  await row.locator(".sk-chk").first().click();
  await expect(row.locator('.sk-chk[aria-pressed="true"]')).toHaveCount(agents.length - 1);
});

test("the selection toolbar has its own switch, and keeps off blocked sites and a closed pane", async ({ harness }) => {
  const { panel, context, extensionId, fixture } = harness;
  await pair(harness);
  const tab = await context.newPage();
  await tab.goto(fixture("pricing.html"));
  await tab.reload();
  const bar = tab.locator("#ai-skope-overlay-host").getByRole("button", { name: "Add to chat" });
  const select = async () => {
    await tab.bringToFront();
    const box = (await tab.locator("p.pg-lede").boundingBox())!;
    await tab.mouse.click(2, 2); // clears the last selection
    await tab.mouse.move(box.x + 4, box.y + box.height / 2);
    await tab.mouse.down();
    await tab.mouse.move(box.x + box.width - 6, box.y + box.height / 2, { steps: 8 });
    await tab.mouse.up();
  };
  const flip = async (name: string) => {
    await panel.bringToFront();
    await panel.getByRole("switch", { name }).click();
  };
  const absent = async () => {
    await select();
    await tab.waitForTimeout(500); // it is asked for, so give it time to be wrong
    await expect(bar).toHaveCount(0);
  };

  await select();
  await expect(bar).toBeVisible();

  // The page has to be the last tab in front for the sheet to name its site.
  await panel.bringToFront();
  await panel.getByLabel("Settings").click();
  await panel.setViewportSize({ width: 400, height: 720 });
  await flip("Selection toolbar");
  await absent();
  await flip("Selection toolbar");
  await select();
  await expect(bar).toBeVisible();

  await flip("Block this site");
  await absent();
  await flip("Block this site");

  await panel.goto(`chrome-extension://${extensionId}/manifest.json`);
  await absent();
});
