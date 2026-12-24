import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { highlight } from "@/pane/highlight";
import { escapeHtml, renderMarkdown } from "@/pane/markdown";

const tk = (kind: string, text: string) =>
  text.replace(/[^\n]+/g, (line) => `<span class="tk-${kind}">${escapeHtml(line)}</span>`);
/** Without the elements around each line, which are tested on their own. */
const joined = (html: string) => html.replace(/<span class="sk-ln"[^>]*>((?:[^<]|<span class="tk-\w+">[^<]*<\/span>)*)<\/span>/g, "$1");
/** The text a reader sees, and what the copy button takes. */
const plain = (html: string) => html.replace(/<\/?span[^>]*>/g, "");

const SAMPLES: Record<string, [code: string, ...expected: string[]]> = {
  json: ['{"a": "x: 1", "n": -2.5e3, "ok": true, "z": null}', tk("p", '"a"'), tk("s", '"x: 1"'), tk("n", "-2.5e3"), tk("n", "true"), tk("n", "null")],
  yaml: ["# top\nname: web # note\nurl: http://x.io/#a\non: [push]\nreplicas: 3\ndebug: false\ntext: turn it on now", tk("c", "# top"), tk("p", "name"), tk("c", "# note"), "http://x.io/#a\n", tk("n", "3"), tk("n", "false"), "turn it on now"],
  toml: ['[server]\nport = 80 # c\nname = "x"', tk("t", "[server]"), tk("p", "port"), tk("n", "80"), tk("s", '"x"')],
  go: ['// hi\nfunc main() {\n\tfmt.Println("a // b", `raw\n"q"`, \'x\')\n}', tk("c", "// hi"), tk("k", "func"), tk("f", "main"), tk("s", '"a // b"'), tk("s", '`raw\n"q"`'), tk("s", "'x'")],
  java: ["@Override\npublic List<String> of(int n) { return null; }", tk("m", "@Override"), tk("k", "public"), tk("t", "List"), tk("f", "of"), tk("n", "null")],
  kotlin: ["fun main() { val s = 1L }", tk("k", "fun"), tk("k", "val"), tk("n", "1L")],
  ts: ["const re = /a\"b/g; let x: number = a / b / 2; // c", tk("s", '/a"b/g'), tk("k", "number"), "a / b / ", tk("c", "// c")],
  python: ['@app.get\ndef f(x):\n    """doc\n    # not"""\n    return f"{x}" # c', tk("m", "@app.get"), tk("k", "def"), tk("s", '"""doc\n    # not"""'), tk("s", 'f"{x}"'), tk("c", "# c")],
  rust: ["fn f<'a>(s: &'a str) -> char { 'x' }", tk("k", "fn"), tk("m", "'a"), tk("s", "'x'")],
  cpp: ["#include <vector>\nint main() { return 0; }", tk("m", "#include"), tk("k", "int"), tk("f", "main")],
  bash: ['$ curl -s "$URL" | jq . # get\nNAME=x', tk("f", "curl"), tk("m", "-s"), tk("f", "jq"), tk("c", "# get"), tk("p", "NAME")],
  sql: ["SELECT id FROM t WHERE n = 'it''s' -- c", tk("k", "SELECT"), tk("k", "FROM"), tk("s", "'it''s'"), tk("c", "-- c")],
  css: ["a:hover { color: #fff; margin: -4px }", tk("t", ":hover"), tk("p", "color"), tk("n", "#fff"), tk("n", "-4px")],
  html: ['<a href="/x" hidden>it\'s</a><!-- c -->', tk("k", "<a"), tk("p", "href"), tk("s", '"/x"'), "it's", tk("k", "</a"), tk("c", "<!-- c -->")],
  dockerfile: ["FROM node:20 AS build\nRUN npm ci --quiet", tk("k", "FROM"), tk("k", "RUN"), tk("m", "--quiet")],
  diff: ["@@ -1 +1 @@\n-old\n+new\n same", tk("m", "@@ -1 +1 @@"), tk("del", "-old"), tk("ins", "+new"), "\n same"],
};

describe("highlighting code", () => {
  it.each(Object.entries(SAMPLES))("%s", (lang, [code, ...expected]) => {
    const html = joined(highlight(code, lang));
    for (const e of expected) expect(html).toContain(e.startsWith("<span") ? e : escapeHtml(e));
    expect(plain(html)).toBe(escapeHtml(code));
  });

  it("changes nothing but colour, in any language, wherever the stream has got to", () => {
    const hostile = `</code><script>alert(1)</script><img src=x onerror="a('b')"> " ' \` """ /* <!-- & &lt; \u0000 \\`;
    for (const lang of Object.keys(SAMPLES)) {
      const code = SAMPLES[lang][0] + "\n" + hostile;
      for (let n = 0; n <= code.length; n++) {
        const html = highlight(code.slice(0, n), lang);
        expect(plain(html)).toBe(escapeHtml(code.slice(0, n)));
        expect(html.replace(/<span class="(?:tk-(?:[a-z]|ins|del)|sk-ln" style="--in:\d+ch)">|<\/span>/g, "")).not.toMatch(/[<>]/);
      }
    }
  });

  it("leaves a language it does not know alone, and guesses only JSON", () => {
    expect(highlight("if x then y", "brainfuck")).toBe("if x then y");
    expect(highlight("return the book", "")).toBe("return the book");
    expect(highlight('{\n  "a": 1\n}', "")).toContain(tk("p", '"a"'));
    expect(highlight("[see the note]", "")).toBe("[see the note]");
  });

  it("stays quick on text made to be slow", () => {
    // Per input: a rule that rereads a word from every letter takes a second or
    // more on one of these, where the rest take some ten milliseconds.
    for (const lang of Object.keys(SAMPLES))
      for (const bit of ['"', "'", '\\"', "/*", "<a ", "a", " ", "`", "- ", "<!--", "${", "[", "'''", "\t#", "A-", "a."]) {
        const code = bit.repeat(Math.floor(28_000 / bit.length));
        const t = performance.now();
        highlight(code, lang);
        expect(performance.now() - t, `${lang} ${bit}`).toBeLessThan(400);
      }
  });

  it("reads the language off the fence, and an indented block without its indent", () => {
    expect(joined(renderMarkdown("1. Do:\n   ```yaml\n   a:\n     b: 1\n   ```"))).toContain(`<pre><code>${tk("p", "a")}:\n  ${tk("p", "b")}: ${tk("n", "1")}</code></pre>`);
  });

  it("gives a line its own indent to wrap under, and leaves a diagram whole", () => {
    expect(highlight("a:\n    b\n", "yaml")).toBe(
      `<span class="sk-ln" style="--in:2ch">${tk("p", "a")}:\n</span><span class="sk-ln" style="--in:6ch">    b\n</span><span class="sk-ln" style="--in:2ch"></span>`,
    );
    expect(highlight("+--+\n|  |\n+--+", "")).toBe("+--+\n|  |\n+--+");
  });
});

describe("colours", () => {
  const css = (f: string) => readFileSync(`${process.cwd()}/src/styles/${f}.css`, "utf8");
  const vars = (sheet: string, selector: string) => {
    const at = sheet.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return Object.fromEntries([...sheet.slice(at, sheet.indexOf("}", at)).matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  };
  const light = vars(css("tokens"), ':root, [data-theme="light"]');
  const dark = vars(css("tokens"), ':root[data-theme="dark"], [data-theme="dark"]');
  const palettes = ["nocturne", "sage", "ember", "arctic", "mono"];
  const luminance = (hex: string) =>
    [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  // They had drifted: five palettes showed some of their light colours to
  // anyone whose dark theme came from the system.
  it("are the same whether dark was chosen or came from the system", () => {
    expect(vars(css("tokens"), ':root:not([data-theme="light"])')).toEqual(dark);
    for (const p of palettes)
      expect(vars(css("themes"), `:root:not([data-theme="light"])[data-palette="${p}"]`), p).toEqual(vars(css("themes"), `[data-palette="${p}"][data-theme="dark"]`));
  });

  it("can be read on a code block in every palette", () => {
    const sheets = [["graphite light", light], ["graphite dark", dark]].concat(
      palettes.flatMap((p) => [
        [`${p} light`, { ...light, ...vars(css("themes"), `[data-palette="${p}"]`) }],
        [`${p} dark`, { ...dark, ...vars(css("themes"), `[data-palette="${p}"][data-theme="dark"]`) }],
      ]),
    ) as [string, Record<string, string>][];
    for (const [name, v] of sheets)
      for (const token of Object.keys(v).filter((k) => k.startsWith("--code-")).concat("--ink-3", "--accent-ink"))
        expect(contrast(v[token], v["--surface-2"]), `${name} ${token}`).toBeGreaterThanOrEqual(4.5);
  });
});
