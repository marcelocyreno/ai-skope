import { describe, expect, it } from "vitest";
import { blockableHost, chooseTab, isBlocked, pageKey } from "@/stores/page";

const content = (id: number, url: string, active = false) => ({ id, url, active });
const pane = (id: number) => ({ id, url: "chrome-extension://abc/sidepanel.html", active: true });

describe("chooseTab", () => {
  it("describes the active tab", () => {
    const tabs = [content(1, "https://a.example"), content(2, "https://b.example", true)];
    expect(chooseTab(tabs, null)?.id).toBe(2);
  });

  it("never describes the pane itself", () => {
    const tabs = [content(1, "https://a.example"), pane(2)];
    expect(chooseTab(tabs, null)?.id).toBe(1);
  });

  it("falls back to the tab the user last looked at, not the last in the strip", () => {
    // The pane is active, so no content tab is: without the memory this would
    // answer about whichever tab happens to sit last.
    const tabs = [content(1, "https://a.example"), content(3, "https://c.example"), pane(2)];
    expect(chooseTab(tabs, 1)?.id).toBe(1);
  });

  it("prefers a real active tab over the remembered one", () => {
    const tabs = [content(1, "https://a.example"), content(3, "https://c.example", true)];
    expect(chooseTab(tabs, 1)?.id).toBe(3);
  });

  it("has nothing to describe when every tab is an extension page", () => {
    expect(chooseTab([pane(2)], null)).toBeNull();
  });

  it("stays on the page when the user opens a blank tab", () => {
    const tabs = [content(1, "https://a.example"), { id: 4, url: "about:blank", active: true }];
    expect(chooseTab(tabs, 1)?.id).toBe(1);
  });

  it("ignores the browser's own pages", () => {
    const tabs = [content(1, "https://a.example"), { id: 5, url: "brave://settings", active: true }];
    expect(chooseTab(tabs, 1)?.id).toBe(1);
  });

  it("ignores tabs whose URL Chrome withheld", () => {
    expect(chooseTab([{ id: 1 }, content(2, "https://b.example")], null)?.id).toBe(2);
  });
});

describe("which page a URL is", () => {
  it("ignores where on the page the reader is", () => {
    expect(pageKey("https://a.test/doc?x=1#install")).toBe("https://a.test/doc?x=1");
    expect(pageKey("https://a.test/doc#")).toBe("https://a.test/doc");
  });
  it("keeps a fragment that is a route", () => {
    expect(pageKey("https://mail.test/#/inbox")).toBe("https://mail.test/#/inbox");
    expect(pageKey("https://old.test/#!/a")).toBe("https://old.test/#!/a");
  });
});

describe("blocked sites", () => {
  it("covers the site and its subdomains, and no lookalike", () => {
    expect(isBlocked(["example.com"], "https://example.com/x")).toBe(true);
    expect(isBlocked(["*.example.com"], "https://mail.example.com/")).toBe(true);
    expect(isBlocked(["example.com"], "https://notexample.com/")).toBe(false);
    expect(isBlocked([], "https://example.com/")).toBe(false);
  });
  it("understands an address pasted whole", () => {
    expect(blockableHost(" https://Mail.google.com/mail/u/0 ")).toBe("mail.google.com");
    expect(blockableHost("localhost:3000")).toBe("localhost:3000");
    expect(blockableHost("not a host")).toBe("");
    expect(isBlocked(["https://mail.google.com/"], "https://mail.google.com/x")).toBe(true);
  });
});
