/**
 * Getting a message out of the pane: the per-message copy action, and the
 * chat-level one in the composer's hint row. Run against a real browser and a
 * real server, so the clipboard here is the system clipboard.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, pair } from "./harness";
import type { Page } from "@playwright/test";

async function ask(panel: Page, text: string): Promise<void> {
  await expect(panel.getByLabel("Message")).toBeVisible();
  await panel.getByLabel("Message").fill(text);
  await panel.getByLabel("Send").click();
  const strip = panel.getByText(/^Send page text with your questions on/);
  if (await strip.isVisible({ timeout: 2000 }).catch(() => false)) {
    await panel.getByRole("button", { name: "Include page" }).click();
  }
  await expect(panel.locator(".sk-msg.ai .sk-ai-body")).toBeVisible({ timeout: 30000 });
}

const clipboard = (panel: Page) => panel.evaluate(() => navigator.clipboard.readText());

test("a message and an answer can each be copied", async ({ harness }) => {
  const { panel } = harness;
  await panel.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await pair(harness);

  const question = "Is Growth enough for 40M events?";
  await ask(panel, question);

  // The row is revealed by pointing at the message, as the timestamp already was.
  const user = panel.locator(".sk-msg.user").last();
  await user.hover();
  await user.getByRole("button", { name: "Copy message" }).click();

  // The glyph swap is the confirmation, and it is what says the write landed;
  // there is no toast for a single message.
  await expect(user.getByRole("button", { name: "Copied" })).toBeVisible();
  await expect(panel.locator(".sk-toast")).toHaveCount(0);
  expect(await clipboard(panel)).toBe(question);

  // An answer travels as the Markdown the model sent, not the rendered HTML.
  const ai = panel.locator(".sk-msg.ai").last();
  await ai.hover();
  await ai.getByRole("button", { name: "Copy answer" }).click();
  await expect(ai.getByRole("button", { name: "Copied" })).toBeVisible();

  const answer = await clipboard(panel);
  expect(answer).toContain("**Limits**");
  expect(answer).not.toContain("<strong>");
});

test("copy chat takes the whole conversation, without the pane's furniture", async ({ harness }) => {
  const { panel } = harness;
  await panel.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await pair(harness);

  const question = "Is Growth enough for 40M events?";
  await ask(panel, question);

  // This one is worth a toast: what it took is mostly off-screen.
  await panel.getByRole("button", { name: "Copy chat" }).click();
  await expect(panel.getByText("Conversation copied")).toBeVisible();

  const transcript = await clipboard(panel);
  expect(transcript.split("\n")[0]).toContain(question);
  expect(transcript).toContain("## You");
  expect(transcript).toContain(question);

  // Tool lines are progress, not content, so they stay behind.
  const toolLine = (await panel.locator(".sk-msg.ai .sk-tool").first().innerText()).trim();
  expect(toolLine.length).toBeGreaterThan(0);
  expect(transcript).not.toContain(toolLine);
});

test("coloured code still copies as code", async ({ harness }) => {
  const { panel, context } = harness;
  await pair(harness);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const code = `{\n  "a": "<b>${" and more".repeat(20)}",\n\n  "n": 1\n}`;
  const script = join(harness.projectDir, "json.sh");
  const line = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "```json\n" + code + "\n```" }] } });
  writeFileSync(script, `#!/bin/sh\ncat > /dev/null\ncat <<'END'\n${line}\n{"type":"result","subtype":"success"}\nEND\n`, { mode: 0o755 });
  harness.aiss("runtimes", "command", "custom:e2e", script);
  await ask(panel, "json please");
  await expect(panel.locator(".sk-pre .tk-p")).toHaveText(['"a"', '"n"'], { timeout: 30000 });
  await panel.locator(".sk-pre").hover();
  await panel.getByRole("button", { name: "Copy code" }).click();
  await expect.poll(() => clipboard(panel)).toBe(code);

  // Nor does a selection by hand pick up the lines it is shown in.
  await panel.evaluate(() => getSelection()!.selectAllChildren(document.querySelector(".sk-pre code")!));
  expect(await panel.evaluate(() => getSelection()!.toString())).toBe(code);

  // The long line wraps whatever the width, and a wide pane is used.
  const pre = panel.locator(".sk-pre pre");
  for (const width of [400, 1000]) {
    await panel.setViewportSize({ width, height: 700 });
    expect(await pre.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  }
  expect((await pre.boundingBox())!.width).toBeGreaterThan(900);
});
