import { beforeEach, describe, expect, it, vi } from "vitest";
import { LENGTH_STOPS, lengthStop } from "@/pane/length";
import { loadSettings } from "@/stores/storage";

const stored: Record<string, unknown> = {};
beforeEach(() => vi.stubGlobal("chrome", { storage: { local: { get: async () => stored } } }));

describe("answer length", () => {
  it("starts on Auto, which asks the model for nothing", async () => {
    delete stored.settings;
    expect(lengthStop((await loadSettings()).conciseness).label).toBe("Auto");
    expect(LENGTH_STOPS[0].label).toBe("Auto");
  });

  it("takes a step that is no longer offered to the nearest one", async () => {
    stored.settings = { conciseness: 2 };
    // In the settings themselves, or the button and the server would disagree.
    expect((await loadSettings()).conciseness).toBe(3);
  });
});
