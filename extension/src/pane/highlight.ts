/**
 * Colours for fenced code, under the same rule as markdown.ts: the code comes
 * from a model that has read a web page, so every character of it goes through
 * escapeHtml here, and the only tags are the <span>s written below, with class
 * names from a fixed list. Nothing in the input chooses a tag or a class.
 *
 * It is not a parser. It knows strings, comments, numbers and words, which is
 * what makes code readable at a glance; where it cannot tell, it leaves the
 * text plain. A few hundred lines of our own instead of a library, because
 * Vue is the extension's only runtime dependency.
 */
import { escapeHtml } from "./markdown";

/** comment, string, number or constant, keyword, function, type, property, meta, inserted, deleted. */
type Kind = "c" | "s" | "n" | "k" | "f" | "t" | "p" | "m" | "ins" | "del";
type Rule = [Kind | "word" | "tag", string];

interface Grammar {
  re: RegExp;
  kinds: Rule[0][];
  keywords: Set<string>;
  anyCase: boolean;
}

const words = (s: string) => s.split(" ");

/**
 * Rules are tried in order at each position, so strings and comments lead. One
 * that reads a word and then looks past it starts with a lookbehind for the
 * word's edge; otherwise a long word is read again from each of its letters.
 */
function grammar(rules: Rule[], keywords = "", anyCase = false): Grammar {
  return {
    re: new RegExp(rules.map(([, src]) => `(${src})`).join("|"), "gm"),
    kinds: rules.map(([kind]) => kind),
    keywords: new Set(words(keywords)),
    anyCase,
  };
}

// Each of these also accepts running out of text: a block is coloured while it
// is still arriving, and a string without its end is normal then.
const DOUBLE = String.raw`"(?:[^"\\\n]|\\.)*"?`;
const SINGLE = String.raw`'(?:[^'\\\n]|\\.)*'?`;
const BACKTICK = "`(?:[^`\\\\]|\\\\[\\s\\S])*`?";
const TRIPLE = String.raw`"""[\s\S]*?(?:"""|(?![\s\S]))|'''[\s\S]*?(?:'''|(?![\s\S]))`;
/** One character in quotes. Rust writes a lifetime with the same quote and no end. */
const CHAR = String.raw`'(?:[^'\\\n]|\\[^\n][^'\n]{0,8})'`;
const BLOCK = String.raw`\/\*[\s\S]*?(?:\*\/|(?![\s\S]))`;
const SLASHES = String.raw`\/\/.*`;
/** Not inside a word or a URL's fragment. */
const HASH = String.raw`(?<![^\s;])#.*`;
const NUMBER = String.raw`(?<![\w.])(?:0[xXbBoO][\da-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[a-zA-Z%]{0,4}(?!\w)`;
const WORD = String.raw`[A-Za-z_$][\w$]*`;
const ATTRIBUTE = String.raw`@[A-Za-z_][\w.]*`;

const CONSTANTS = new Set(words("true false null nil none undefined nan infinity iota yes no on off"));

const cLike = (keywords: string, ...first: Rule[]) =>
  grammar([["c", `${BLOCK}|${SLASHES}`], ...first, ["s", DOUBLE], ["s", CHAR], ["m", ATTRIBUTE], ["n", NUMBER], ["word", WORD]], keywords);

const JS =
  "abstract any as async await boolean break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in infer instanceof interface is keyof let namespace never new number object of private protected public readonly return satisfies set static string super switch symbol this throw try type typeof unknown var void while with yield";

const GRAMMARS: Record<string, Grammar> = {
  json: grammar([
    ["c", `${BLOCK}|${SLASHES}`],
    ["p", String.raw`"(?:[^"\\\n]|\\.)*"(?=\s*:)`],
    ["s", `${DOUBLE}|${SINGLE}`],
    ["n", `-?${NUMBER}`],
    ["word", WORD],
  ]),
  yaml: grammar([
    ["c", HASH],
    ["p", String.raw`(?:"[^"\n]*"|'[^'\n]*'|(?<![\w.$\/-])[\w$][\w.$\/-]*)(?=[ \t]*:(?:\s|$))`],
    ["s", `${DOUBLE}|${SINGLE}`],
    ["m", String.raw`(?<![^\s\[,])[&*!][\w!.\/-]+|^(?:---|\.\.\.)$|[|>][+-]?$`],
    ["n", String.raw`(?<![^\s\[,])-?\d[\d_]*(?:\.\d+)?(?![^\s,\]])`],
    // A whole value, or every "on" in a sentence would light up. The first
    // letter is checked before looking back, or a long run of spaces is read
    // again from each of them.
    ["n", String.raw`(?=[tfnyo~])(?<=[:\-,\[] *)(?:true|false|null|yes|no|on|off|~)(?=[ \t]*(?:$|[,\]}#]))`],
  ]),
  toml: grammar([
    ["c", String.raw`(?<![^\s])[#;].*`],
    ["t", String.raw`^[ \t]*\[.*\]`],
    ["p", String.raw`^[ \t]*(?:export[ \t]+)?[\w."-]+(?=[ \t]*[=:])`],
    ["s", `${TRIPLE}|${DOUBLE}|${SINGLE}`],
    ["n", NUMBER],
    ["word", WORD],
  ]),
  hcl: grammar(
    [
      ["c", `${BLOCK}|${SLASHES}|${HASH}`],
      ["p", String.raw`(?<![\w-])[\w-]+(?=[ \t]*=(?!=))`],
      ["s", DOUBLE],
      ["n", NUMBER],
      ["word", WORD],
    ],
    "resource data variable output locals module provider terraform for in if else dynamic",
  ),
  js: grammar(
    [
      ["c", `${BLOCK}|${SLASHES}`],
      ["s", `${DOUBLE}|${SINGLE}|${BACKTICK}`],
      // A regular expression, told from a division by what stands before it.
      ["s", String.raw`(?<=(?:^|[=(,:!&|?{;[]|return)[ \t]{0,4})\/(?![\/*\s])(?:[^\/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*`],
      ["m", ATTRIBUTE],
      ["n", NUMBER],
      ["word", WORD],
    ],
    JS,
  ),
  go: cLike(
    "any bool break byte case chan comparable complex64 complex128 const continue default defer else error fallthrough float32 float64 for func go goto if import int int8 int16 int32 int64 interface map package range return rune select string struct switch type uint uint8 uint16 uint32 uint64 uintptr var",
    ["s", BACKTICK],
  ),
  java: cLike(
    "abstract as assert boolean break by byte case catch char class companion const constructor continue data def default do double else enum exports extends final finally float for fun if implements import in init instanceof int interface internal is it lateinit long match module native new object open operator out override package permits private protected public record return sealed short static strictfp super suspend switch synchronized this throw throws trait transient try typealias val var void volatile when while with yield",
    ["s", TRIPLE],
  ),
  c: cLike(
    "alignas alignof and as asm async auto await base bool break case catch char class concept const constexpr continue decimal default defer delegate delete do double dynamic else enum event explicit extern finally float for foreach friend get goto if implicit in inline int interface internal is lock long mutable namespace new noexcept object operator out override params private protected public readonly ref register requires return sealed set short signed sizeof static string struct super switch template this throw try typedef typename union unsigned using var virtual void volatile while yield",
    ["m", String.raw`^[ \t]*#[ \t]*[a-z]+`],
  ),
  rust: cLike(
    "as async await bool break char const continue crate dyn else enum extern f32 f64 fn for i8 i16 i32 i64 i128 if impl in isize let loop match mod move mut pub ref return self static str struct super trait type u8 u16 u32 u64 u128 union unsafe use usize where while",
    ["m", String.raw`#!?\[[^\]\n]*\]?|'[a-z_]\w*(?!')`],
  ),
  swift: cLike(
    "actor any as associatedtype async await break case catch class continue default defer deinit do dynamic else enum extension fallthrough final for func get guard if import in init inout internal is lazy let mutating nonisolated open operator override package private protocol public repeat required rethrows return self set some static struct subscript super switch throw throws try typealias unowned var weak where while abstract assert base const covariant dart enum export extends external factory final implements int double bool interface late library mixin new num on part required sealed show string this typedef void with yield",
    ["s", TRIPLE],
  ),
  proto: cLike(
    "bool bytes double enum extend extensions fixed32 fixed64 float import input int32 int64 interface map mutation message oneof option optional package query repeated required reserved returns rpc scalar schema service sint32 sint64 stream string subscription syntax type uint32 uint64 union",
  ),
  php: grammar(
    [
      ["c", `${BLOCK}|${SLASHES}|${HASH}`],
      ["m", String.raw`<\?(?:php|=)?|\?>`],
      ["s", `${DOUBLE}|${SINGLE}`],
      ["p", String.raw`\$\w+`],
      ["n", NUMBER],
      ["word", WORD],
    ],
    "abstract and array as bool break callable case catch class clone const continue declare default do echo else elseif enum extends final finally float fn for foreach function global if implements include instanceof int interface isset match mixed namespace new object or print private protected public readonly require require_once return self static string switch this throw trait try unset use var void while yield",
  ),
  python: grammar(
    [
      ["c", String.raw`#.*`],
      ["s", String.raw`(?:\b[rbfuRBFU]{1,2})?(?:${TRIPLE}|${DOUBLE}|${SINGLE})`],
      ["m", String.raw`^[ \t]*@[\w.]+`],
      ["n", NUMBER],
      ["word", WORD],
    ],
    "and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return self try while with yield",
  ),
  ruby: grammar(
    [
      ["c", String.raw`#(?!\{).*`],
      ["s", `${DOUBLE}|${SINGLE}`],
      ["p", String.raw`(?<![:\w]):[a-z_]\w*|@{1,2}\w+|\b[a-z_]\w*:(?=\s)`],
      ["n", NUMBER],
      ["word", String.raw`[A-Za-z_]\w*[?!]?`],
    ],
    "alias and attr_accessor attr_reader attr_writer begin break case class def defined? do else elsif end ensure extend for if in include loop module next not or private protected public raise redo require require_relative rescue retry return self super then undef unless until when while yield local function repeat",
  ),
  lua: grammar(
    [
      ["c", String.raw`--\[\[[\s\S]*?(?:\]\]|(?![\s\S]))|--.*`],
      ["s", `${DOUBLE}|${SINGLE}`],
      ["n", NUMBER],
      ["word", WORD],
    ],
    "and break do else elseif end for function goto if in local not or repeat return self then until while",
  ),
  shell: grammar(
    [
      ["c", HASH],
      ["s", String.raw`"(?:[^"\\]|\\[\s\S])*"?|'[^']*'?`],
      ["p", String.raw`\$(?:\{[^}\n]*\}?|\w+|[@#?*!$-])|^[ \t]*(?:export[ \t]+)?[A-Za-z_]\w*(?==)`],
      ["m", String.raw`(?<=\s)--?[A-Za-z][\w-]*|^[ \t]*[$%>](?=\s)`],
      ["n", String.raw`(?<=\s)\d+(?=\s|$)`],
      // The command itself, at the start of a line or after a pipe.
      ["word", String.raw`[A-Za-z_][\w.-]*`],
    ],
    "alias break case cd continue do done echo elif else esac eval exec exit export fi for function if in local read readonly return set shift source sudo then trap unset until while",
  ),
  docker: grammar([
    ["c", HASH],
    ["k", String.raw`^[ \t]*(?:FROM|RUN|CMD|LABEL|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|STOPSIGNAL|HEALTHCHECK|SHELL)\b|\bAS\b`],
    ["s", `${DOUBLE}|${SINGLE}`],
    ["p", String.raw`\$(?:\{[^}\n]*\}?|\w+)`],
    ["m", String.raw`(?<=\s)--?[A-Za-z][\w-]*`],
    ["n", String.raw`(?<=\s)\d+(?=\s|$)`],
  ]),
  make: grammar([
    ["c", String.raw`#.*`],
    ["f", String.raw`^[\w.%\/-]+(?=[ \t]*:(?!=))`],
    ["p", String.raw`\$[({][^)}\n]*[)}]?|\$[@<^*?]|^[A-Za-z_]\w*(?=[ \t]*[:?+]?=)`],
    ["s", `${DOUBLE}|${SINGLE}`],
    ["k", String.raw`^(?:include|ifeq|ifneq|ifdef|ifndef|else|endif|define|endef|export)\b|^\.PHONY`],
  ]),
  sql: grammar(
    [
      ["c", `${BLOCK}|--.*`],
      ["s", String.raw`'(?:[^']|'')*'?`],
      ["p", String.raw`"[^"\n]*"?|${"`[^`\\n]*`?"}`],
      ["n", NUMBER],
      ["word", WORD],
    ],
    "add all alter and as asc begin between bigint boolean by case cast char check column commit constraint create cross database date default delete desc distinct drop else end except exists foreign from full function group having if in index inner insert int integer intersect interval into is join key left like limit not numeric offset on or order outer over partition primary references returning right rollback select serial set table text then timestamp to transaction trigger truncate union unique update using uuid values varchar view when where with",
    true,
  ),
  css: grammar([
    ["c", `${BLOCK}|(?<![^\\s;{}])${SLASHES}`],
    ["s", `${DOUBLE}|${SINGLE}`],
    ["k", String.raw`@[\w-]+|!important`],
    ["p", String.raw`(?<![\w-])(?:--|\$)?[A-Za-z-][\w-]*(?=\s*:\s)|--[\w-]+|\$[\w-]+`],
    ["n", String.raw`#[\da-fA-F]{3,8}\b|(?<![\w-])-?(?:\d+\.?\d*|\.\d+)(?:[a-z]{1,5}|%)?(?![\w-])`],
    ["t", String.raw`[.#][A-Za-z_][\w-]*|::?[a-z-]+`],
    ["f", String.raw`(?<![\w-])[a-z-]+(?=\()`],
  ]),
  html: grammar([
    ["c", String.raw`<!--[\s\S]*?(?:-->|(?![\s\S]))`],
    ["m", String.raw`<[!?][^>]*>?|&#?\w+;`],
    ["tag", String.raw`<\/?[A-Za-z](?:[^<>"']|"[^"]*"?|'[^']*'?)*>?`],
  ]),
  diff: grammar([
    ["m", String.raw`^(?:@@.*|diff .*|index .*|(?:\+\+\+|---) .*)`],
    ["ins", String.raw`^\+.*`],
    ["del", String.raw`^-.*`],
  ]),
};

/** What stands inside one HTML tag. */
const TAG = grammar([
  ["s", String.raw`"[^"]*"?|'[^']*'?`],
  ["k", String.raw`^<\/?[\w:.-]+`],
  ["p", String.raw`[\w:@.#-]+(?=\s*=|[\s\/>]|$)`],
]);

const NAMES: Record<string, string> = {
  json: "json jsonc json5 jsonl ndjson geojson",
  yaml: "yaml yml",
  toml: "toml ini cfg conf properties env dotenv",
  hcl: "hcl tf terraform tfvars",
  js: "js jsx mjs cjs javascript ts tsx mts cts typescript",
  go: "go golang",
  java: "java kt kts kotlin scala groovy gradle",
  c: "c h cpp cc cxx hpp c++ cs csharp c# objc objective-c arduino glsl hlsl",
  rust: "rust rs",
  swift: "swift dart",
  proto: "proto protobuf graphql gql",
  php: "php",
  python: "python py python3 py3 starlark bzl",
  ruby: "ruby rb elixir ex exs",
  lua: "lua",
  shell: "bash sh shell zsh fish console terminal shell-session shellsession",
  docker: "docker dockerfile containerfile",
  make: "make makefile mk",
  sql: "sql postgres postgresql psql mysql sqlite plsql tsql",
  css: "css scss sass less",
  html: "html htm xhtml xml svg vue svelte astro plist rss",
  diff: "diff patch",
};
const BY_NAME = new Map(Object.entries(NAMES).flatMap(([id, all]) => words(all).map((n) => [n, id] as const)));

/**
 * Which grammar a fence asks for. Without a name only JSON is guessed, since
 * it is the one that cannot be mistaken; a wrong guess is worse than none.
 */
function languageOf(info: string, code: string): string | undefined {
  // "```ts title=x" and "```{.python}" both name one.
  const name = /[\w+#-]+/.exec(info)?.[0].toLowerCase();
  if (name) return BY_NAME.get(name);
  return /^\s*[[{]\s*(?:[[{]\s*)*"(?:[^"\\\n]|\\.)*"\s*[:,\]]/.test(code) ? "json" : undefined;
}

/** What a bare word is, from the word and what follows it. */
function kindOfWord(word: string, code: string, end: number, g: Grammar): Kind | null {
  const key = g.anyCase ? word.toLowerCase() : word;
  if (g.keywords.has(key)) return "k";
  if (CONSTANTS.has(word.toLowerCase()) && !/^(?:yes|no|on|off)$/i.test(word)) return "n";
  if (g === GRAMMARS.shell) return /(?:^|[\n|;&(])[ \t]*(?:[$%>][ \t]+)?$/.test(code.slice(Math.max(0, end - word.length - 40), end - word.length)) ? "f" : null;
  if (code[end] === "(") return "f";
  return /^[A-Z]\w*[a-z]/.test(word) && !g.anyCase ? "t" : null;
}

/** One per line, so that a comment over several can still be cut into lines. */
const span = (kind: Kind, text: string) =>
  text.replace(/[^\n]+/g, (line) => `<span class="tk-${kind}">${escapeHtml(line)}</span>`);

/**
 * Each line in an element of its own, which is what lets a long one wrap to
 * under its own indent rather than to the edge, where it would read as the
 * next line. The newline stays inside, so the text is still the code.
 */
function inLines(html: string, code: string): string {
  const source = code.split("\n");
  return html
    .split("\n")
    .map((line, i) => {
      const lead = /^[ \t]*/.exec(source[i])![0].replace(/\t/g, "  ").length;
      // Deep nesting may not take the whole width of a narrow pane.
      const end = i < source.length - 1 ? "\n" : "";
      return `<span class="sk-ln" style="--in:${Math.min(lead, 16) + 2}ch">${line}${end}</span>`;
    })
    .join("");
}

function paint(code: string, g: Grammar): string {
  let html = "";
  let at = 0;
  for (const m of code.matchAll(g.re)) {
    if (!m[0]) continue;
    html += escapeHtml(code.slice(at, m.index));
    at = m.index + m[0].length;
    const rule = g.kinds[m.findIndex((group, i) => i > 0 && group !== undefined) - 1];
    if (rule === "tag") html += paint(m[0], TAG);
    else {
      const kind = rule === "word" ? kindOfWord(m[0], code, at, g) : rule;
      html += kind ? span(kind, m[0]) : escapeHtml(m[0]);
    }
  }
  return html + escapeHtml(code.slice(at));
}

/** Past this nobody is reading for colour, and an answer is redrawn as it streams. */
const MAX = 30_000;

/** The blocks above the one being written do not change; colour them once. */
const seen = new Map<string, string>();

/**
 * Raw code in, escaped HTML out. Only a language it knows is cut into lines
 * that wrap: a block without one may be a diagram or columns of output, which
 * mean nothing once wrapped, so those keep scrolling.
 */
export function highlight(code: string, info = ""): string {
  const lang = code.length > MAX ? undefined : languageOf(info, code);
  if (!lang) return escapeHtml(code);
  const key = `${lang}\n${code}`;
  let html = seen.get(key);
  if (html === undefined) {
    html = inLines(paint(code, GRAMMARS[lang]), code);
    if (seen.size >= 100) seen.delete(seen.keys().next().value!);
    seen.set(key, html);
  }
  return html;
}
