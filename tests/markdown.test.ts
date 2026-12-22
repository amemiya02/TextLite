import { classHighlighter } from "@lezer/highlight";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { highlightCodeBlocks, renderMarkdown } from "../src/editor/markdown";

function render(source: string): HTMLDivElement {
  const div = document.createElement("div");
  div.append(renderMarkdown(source));
  return div;
}

/** innerHTML without the line/anchor bookkeeping, for structural assertions. */
const html = (source: string) => render(source).innerHTML.replace(/ data-(line|anchor)="[^"]*"/g, "");
const hrefs = (source: string) => [...render(source).querySelectorAll("a")].map((a) => a.getAttribute("data-href"));
const srcs = (source: string) => [...render(source).querySelectorAll("img")].map((i) => i.getAttribute("data-src"));

function assertInert(root: Element) {
  expect(root.querySelector("script, style, iframe, object, embed, form, svg, math, template")).toBeNull();
  for (const el of root.querySelectorAll("*")) {
    for (const { name } of el.attributes) {
      expect(name === "href" || name === "src" || name === "style" || name === "id" || name.startsWith("on")).toBe(false);
    }
    const href = el.getAttribute("data-href");
    if (href) expect(href).not.toMatch(/^\s*(javascript|data|file|vbscript):/i);
  }
}

describe("blocks and inline", () => {
  it("renders headings, ATX and Setext", () => {
    expect(html("# A\n### B ###\nC\n===\nD\nE\n---\n#")).toBe("<h1>A</h1><h3>B</h3><h1>C</h1><h2>D\nE</h2><h1></h1>");
  });

  it("gives headings deduplicated GitHub slugs and no id", () => {
    const root = render("# Hello, World!\n# Hello World\n# hello-world-1\n## Ünï `code` & _x_");
    expect([...root.children].map((e) => e.getAttribute("data-anchor"))).toEqual([
      "hello-world",
      "hello-world-1",
      "hello-world-1-1",
      "ünï-code--x",
    ]);
    expect(root.querySelector("[id]")).toBeNull();
  });

  it("renders paragraphs, emphasis, strikethrough, breaks, escapes and entities", () => {
    expect(html("a *b* **c** ~~d~~ ***e***")).toBe("<p>a <em>b</em> <strong>c</strong> <del>d</del> <em><strong>e</strong></em></p>");
    expect(html("a  \nb\\\nc")).toBe("<p>a<br>b<br>c</p>");
    expect(render("\\*x\\* &amp; &#65; &#x42; &copy; &#0;").textContent).toBe("*x* & A B © \ufffd");
  });

  it("renders inline, fenced and indented code", () => {
    expect(html("`` a`b `` `<i>`")).toBe("<p><code>a`b</code> <code>&lt;i&gt;</code></p>");
    expect(html("```ts {1}\nconst a = 1;\n\n  b\n```")).toBe('<pre><code data-lang="ts">const a = 1;\n\n  b</code></pre>');
    expect(html("    x\n\n    y")).toBe("<pre><code>x\n\ny</code></pre>");
    expect(render("  ```\n  a\n    b\n  ```").textContent).toBe("a\n  b");
    expect(render("> ```\n> a\n> b\n> ```").textContent).toBe("a\nb");
    expect(render("- ```\n  a\n  ```").textContent).toBe("a");
  });

  it("renders blockquotes and rules without leaking quote markers", () => {
    expect(html("> a\n> *b\n> c*\n\n---")).toBe("<blockquote><p>a\n<em>b\nc</em></p></blockquote><hr>");
  });

  it("renders nested lists, start numbers, tight and loose", () => {
    expect(html("- a\n- b\n  1. c\n\n7. d\n8. e")).toContain('<ol start="7"><li>d</li><li>e</li></ol>');
    expect(html("- a\n- b\n  1. c")).toBe("<ul><li>a</li><li>b<ol><li>c</li></ol></li></ul>");
    expect(html("1. a\n\n2. b")).toBe('<ol class="md-loose"><li><p>a</p></li><li><p>b</p></li></ol>');
    expect(html("- a\n\n  b")).toBe('<ul class="md-loose"><li><p>a</p><p>b</p></li></ul>');
    expect(html("- a\n- b\n\ntext")).toBe("<ul><li>a</li><li>b</li></ul><p>text</p>");
  });

  it("renders task lists with disabled checkboxes", () => {
    const boxes = [...render("- [ ] a\n- [x] *b*\n- [X] c").querySelectorAll("input")];
    expect(boxes.map((b) => [b.type, b.hasAttribute("disabled"), b.hasAttribute("checked")])).toEqual([
      ["checkbox", true, false],
      ["checkbox", true, true],
      ["checkbox", true, true],
    ]);
    expect(render("- [x] *b*").querySelector("li em")?.textContent).toBe("b");
  });

  it("renders tables with alignment, empty cells and escaped pipes", () => {
    const root = render("| a | b | c | d |\n|:--|:-:|--:|---|\n| 1 || `x\\|y` |\n| 2 | 3 | 4 | 5 | 6 |");
    expect([...root.querySelectorAll("th")].map((e) => e.getAttribute("align"))).toEqual(["left", "center", "right", null]);
    const rows = [...root.querySelectorAll("tbody tr")].map((tr) => [...tr.children].map((td) => td.textContent));
    expect(rows).toEqual([
      ["1", "", "x|y", ""],
      ["2", "3", "4", "5"],
    ]);
    expect(root.querySelector("tbody td:nth-child(3)")?.getAttribute("align")).toBe("right");
  });
});

describe("links and images", () => {
  it("renders links without href", () => {
    const a = render('[t *u*](https://e.com/a(1) "T &amp; t")').querySelector("a")!;
    expect(a.getAttribute("data-href")).toBe("https://e.com/a(1)");
    // The tooltip starts with the real target, whatever the title claims.
    expect(a.getAttribute("title")).toBe("https://e.com/a(1)\nT & t");
    expect(a.getAttribute("class")).toBe("md-link");
    expect(a.getAttribute("role")).toBe("link");
    expect(a.getAttribute("tabindex")).toBe("0");
    expect(a.hasAttribute("href")).toBe(false);
    expect(a.innerHTML).toBe("t <em>u</em>");
  });

  it("resolves reference links and leaves undefined ones as text", () => {
    const source = '[Full][Ref] [ref][] [ref] ![pic][ref]\n\n[REF]: <./a b.md> "Title"';
    expect(hrefs(source)).toEqual(["./a b.md", "./a b.md", "./a b.md"]);
    expect(srcs(source)).toEqual(["./a b.md"]);
    expect(html("see [1] and [*x*][nope]")).toBe("<p>see [1] and [<em>x</em>][nope]</p>");
  });

  it("links autolinks and bare URLs once", () => {
    expect(hrefs("<https://a.io> www.b.io https://c.io/x. me@d.io <e@f.io>")).toEqual([
      "https://a.io",
      "http://www.b.io",
      "https://c.io/x",
      "mailto:me@d.io",
      "mailto:e@f.io",
    ]);
    expect(hrefs("[https://a.io](https://b.io)")).toEqual(["https://b.io"]);
  });

  it("keeps safe URLs", () => {
    for (const url of ["http://a", "HTTPS://a", "mailto:a@b.c", "#frag", "../x.md", "/abs/x", "C:\\x.md", "C:/x.md", "?q=1"]) {
      expect(hrefs(`[x](<${url}>)`), url).toEqual([url]);
    }
    expect(hrefs("[x](C:\\_a\\.b)")).toEqual(["C:\\_a\\.b"]);
  });

  it("drops hostile URLs, however they are spelled", () => {
    const hostile = [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java\tscript:alert(1)",
      "java script:alert(1)",
      "\u0001javascript:alert(1)",
      "&#106;avascript:alert(1)",
      "javascript&colon;alert(1)",
      "javascript\\:alert(1)",
      "data:text/html,x",
      "data:image/svg+xml;base64,AAAA",
      "file:///c:/x",
      "vbscript:x",
      "ms-msdt:x",
      "//evil.com/a",
      "\\\\\\\\server\\\\share",
      "%5C%5Cserver%5Cshare",
    ];
    for (const url of hostile) {
      const source = `[x](<${url}>) ![y](<${url}>) <a href="${url}">z</a> <img src="${url}">`;
      // "&colon;" may stay literal where the DOM implementation lacks that entity, leaving a harmless relative path.
      for (const value of [...hrefs(source), ...srcs(source)]) {
        if (value !== null) expect(value, url).not.toMatch(/^\s*[a-z][\w+.-]+\s*:|^[\\/]{2}|^%5C/i);
      }
      assertInert(render(source));
    }
    expect(hrefs("<javascript:alert(1)>")).toEqual([null]);
  });

  it("never sets src, and allows base64 raster data in data-src only", () => {
    const img = render('![a *b*](x.png "t")').querySelector("img")!;
    expect([img.getAttribute("alt"), img.getAttribute("data-src"), img.getAttribute("title"), img.getAttribute("src")]).toEqual([
      "a b",
      "x.png",
      "t",
      null,
    ]);
    expect(srcs("![](data:image/png;base64,iVBOR=) ![](data:image/webp;base64,AA)")).toEqual([
      "data:image/png;base64,iVBOR=",
      "data:image/webp;base64,AA",
    ]);
    expect(hrefs("[x](data:image/png;base64,AA)")).toEqual([null]);
  });
});

describe("raw HTML", () => {
  it("copies allowed elements and attributes only", () => {
    const root = render(
      '<div align="CENTER" style="x" class="c" id="i" onclick="a()" data-x="1">\n<img src="a.png" width="10" height="2px" onerror="x">\n<a href="b.md" target="_blank">l</a>\n</div>',
    );
    const div = root.querySelector("div")!;
    expect([...div.attributes].map((a) => `${a.name}=${a.value}`).sort()).toEqual(["align=center", "data-anchor=i", "data-line=1"]);
    const img = root.querySelector("img")!;
    expect([img.getAttribute("width"), img.getAttribute("height"), img.getAttribute("data-src")]).toEqual(["10", null, "a.png"]);
    expect(root.querySelector("a")!.getAttribute("data-href")).toBe("b.md");
    assertInert(root);
  });

  it("drops dangerous elements with their contents and unwraps unknown ones", () => {
    const source =
      "<div>\n<script>bad1</script><style>bad2</style><iframe>bad3</iframe><form><b>bad4</b></form><svg><a>bad5</a></svg>" +
      "<math><mi>bad6</mi></math><template>bad7</template><object>bad8</object><font><b>ok</b></font><!-- bad9 -->\n</div>";
    const root = render(source);
    expect(root.textContent).not.toContain("bad");
    expect(root.querySelector("b")?.textContent).toBe("ok");
    expect(root.querySelector("font")).toBeNull();
    assertInert(root);
    expect(render("<script>\nalert(1)\n</script>").textContent?.trim()).toBe("");
  });

  it("nests inline tags, including around Markdown", () => {
    expect(html("<kbd>Ctrl</kbd>+<b>x *y*</b><br>z")).toBe("<p><kbd>Ctrl</kbd>+<b>x <em>y</em></b><br>z</p>");
    expect(html('a <span align="right" onclick="x">b</span>')).toBe('<p>a <span align="right">b</span></p>');
    expect(html("a <blink>b</blink> <!-- c -->d")).toBe("<p>a b d</p>");
    expect(html("a <script>alert(1)</script> b")).toBe("<p>a  b</p>");
    expect(render("use <form> in prose").textContent).toBe("use  in prose");
  });

  it("survives unbalanced tags", () => {
    expect(html("</b>a <b>b <i>c</b> d")).toBe("<p>a <b>b <i>c</i></b> d</p>");
    expect(html("*<u>a* b</u>")).toBe("<p><em><u>a</u></em> b</p>");
  });

  it("keeps Markdown inside details and div containers split by blank lines", () => {
    const root = render('<details open>\n<summary>S</summary>\n\n**in**\n\n</details>\n\nout\n\n<div align="center">\n\n# T\n\n</div>\n\nend');
    expect(root.querySelector("details[open] > p > strong")?.textContent).toBe("in");
    expect(root.querySelector("div[align=center] > h1")?.textContent).toBe("T");
    expect([...root.children].map((e) => e.localName)).toEqual(["details", "p", "div", "p"]);
    expect([...root.children].map((e) => e.getAttribute("data-line"))).toEqual(["1", "8", "10", "16"]);
  });
});

describe("common documents", () => {
  it("keeps the ideographic indentation of paragraphs", () => {
    expect(render("\u3000\u3000中文段落").textContent).toBe("\u3000\u3000中文段落");
  });

  it("does not take a footnote for a link target", () => {
    const root = render("Text[^1] and [real].\n\n[^1]: Note.\n\n[real]: b.md");
    expect(root.textContent).toContain("[^1]: Note.");
    expect([...root.querySelectorAll("a")].map((a) => a.getAttribute("data-href"))).toEqual(["b.md"]);
  });

  it("lays out Markdown in the cells of an HTML table", () => {
    const cells = (source: string) =>
      [...render(source).querySelectorAll("tr")].map((row) => [...row.children].map((cell) => `${cell.localName}:${cell.textContent!.trim()}`));
    expect(cells("<table>\n<tr>\n<td>\n\n**a**\n\n</td>\n<td>\n\n- b\n\n</td>\n</tr>\n</table>\n\nend")).toEqual([["td:a", "td:b"]]);
    expect(cells("<table><tr><td>\n\n`a`\n\n</td><td>b</td></tr><tr><th>c</th><td>\n\nd\n\n</td></tr></table>")).toEqual([["td:a", "td:b"], ["th:c", "td:d"]]);
    const root = render("<table><tr><td>\n\n**a**\n\n</td></tr></table>\n\nend");
    expect(root.querySelector("td strong")).not.toBeNull();
    expect([...root.children].map((e) => e.localName)).toEqual(["table", "p"]);
  });

  it("puts what follows a closing tag outside of the container", () => {
    const root = render("<div align=center>\n\nin\n\n<p>still in</p></div><p>out</p>\n\nafter");
    expect(root.querySelector("div")!.textContent).toContain("still in");
    expect(root.querySelector("div")!.textContent).not.toContain("out");
    expect(root.textContent).toMatch(/in\s*still in\s*out\s*after/);
  });

  it("closes a container at a closing tag within a paragraph or list", () => {
    for (const inside of ["Some text.", "**Logo**", "- item", "- a\n- b"]) {
      const root = render(`<details>\n<summary>S</summary>\n\n${inside}</details>\n\n# Next`);
      expect([...root.children].map((e) => e.localName), inside).toEqual(["details", "h1"]);
    }
  });

  it("does not take a closing tag in an attribute or a script for a real one", () => {
    const root = render('<div>\n\n<p><img alt="the </div> tag" src="a.png"><script>x = "</div>secret"</script></p>\n\nin\n\n</div>\n\nout');
    expect([...root.children].map((e) => e.localName)).toEqual(["div", "p"]);
    expect(root.querySelector("img")!.getAttribute("alt")).toBe("the </div> tag");
    expect(root.textContent!.replace(/\s+/g, " ").trim()).toBe("inout");
  });

  it("handles HTML within brackets that are not a link", () => {
    expect(html("[<kbd>Ctrl</kbd>] key")).toBe("<p>[<kbd>Ctrl</kbd>] key</p>");
    expect(render("[a <script>bad</script> b]").textContent).toBe("[a  b]");
  });

  it("takes <!--> for an empty comment", () => {
    const root = render("<div>\n<!--> visible\n</div>\n\nafter");
    expect([...root.children].map((e) => e.textContent!.trim())).toEqual(["visible", "after"]);
  });

  it("ends a forgotten inline tag with its paragraph", () => {
    expect(html("<kbd>a\n\nb")).toBe("<p><kbd>a</kbd></p><p>b</p>");
    expect(html("a <b>b\n\nc")).toBe("<p>a <b>b</b></p><p>c</p>");
  });

  it("does not let a picture's title pass for the target of its link", () => {
    const root = render('[![b](x.png "https://bank.com")](https://evil.com) <a href="https://evil.com"><b title="https://bank.com">x</b></a> ![c](y.png "Kept")');
    expect([...root.querySelectorAll("[title]")].map((e) => e.getAttribute("title"))).toEqual(["https://evil.com", "https://evil.com", "Kept"]);
  });

  it("marks source lines within HTML", () => {
    const root = render("<details>\n<summary>a</summary>\n\nb\n\n</details>\n<details>\n<summary>c</summary>\n</details>");
    expect([...root.querySelectorAll("details, summary, p")].map((e) => Number(e.getAttribute("data-line")))).toEqual([1, 2, 4, 7, 8]);
  });

  it("keeps attributes on a limited number of formatting tags", () => {
    const root = render(Array.from({ length: 50 }, (_, i) => `<b id="n${i}">x</b>`).join(" "));
    expect(root.querySelectorAll("b").length).toBe(50);
    expect([...root.querySelectorAll("b[data-anchor]")].map((e) => e.getAttribute("data-anchor"))).toEqual(Array.from({ length: 20 }, (_, i) => `n${i}`));
  });

  it("keeps the targets of HTML anchors", () => {
    const root = render('<h1 id="Top">T</h1>\n\n<a name="here"></a>text [up](#top)');
    expect([...root.querySelectorAll("[data-anchor]")].map((e) => e.getAttribute("data-anchor"))).toEqual(["top", "here"]);
    expect(root.querySelector("[id], [name]")).toBeNull();
  });
});

describe("front matter and source lines", () => {
  const source = [
    "---", // 1
    "title: x", // 2
    "---", // 3
    "", // 4
    "# H", // 5
    "", // 6
    "- a", // 7
    "  - b", // 8
    "", // 9
    "```", // 10
    "c", // 11
    "```", // 12
    "> q", // 13
    "",
    "| t |", // 15
    "|---|",
    "",
    "<p>h</p>", // 18
    "",
    "***", // 20
  ];

  it("renders front matter as a pre", () => {
    const first = render(source.join("\n")).firstElementChild!;
    expect([first.localName, first.className, first.textContent]).toEqual(["pre", "md-frontmatter", "title: x"]);
    expect(html("---\n\nnot closed")).toBe("<hr><p>not closed</p>");
    expect(html("---\n---\nx")).toBe('<pre class="md-frontmatter"></pre><p>x</p>');
  });

  it.each(["\n", "\r\n", "\r"])("numbers top-level blocks and list items exactly (%j)", (eol) => {
    const root = render(source.join(eol));
    const lines = (nodes: Iterable<Element>) => [...nodes].map((e) => Number(e.getAttribute("data-line")));
    expect(lines(root.children)).toEqual([1, 5, 7, 10, 13, 15, 18, 20]);
    expect(lines(root.querySelectorAll("li"))).toEqual([7, 8]);
    expect(root.textContent).not.toContain("\r");
  });
});

describe("limits", () => {
  it.each(
    [
      `${"> ".repeat(5000)}x`,
      `${"- ".repeat(2000)}x`,
      `${"*a ".repeat(3000)}${"a* ".repeat(3000)}`,
      `${"*".repeat(20000)}a${"*".repeat(20000)}`,
      `${"<div>".repeat(3000)}x`,
      `a ${"<b>".repeat(3000)}x`,
      "<div>\n\n".repeat(500),
      "![".repeat(2000) + "x" + "](a)".repeat(2000),
    ].map((source) => [source.slice(0, 12), source]),
  )("does not overflow on deep nesting: %s", (_, source) => {
    expect(() => render(source)).not.toThrow();
  }, 20_000);

  it("bounds the parser's quadratic cases", () => {
    const start = performance.now();
    for (const source of [
      `${"- ".repeat(100_000)}x`,
      "a_ ".repeat(100_000),
      "[".repeat(100_000) + "]".repeat(100_000),
      `www.a.com/${")".repeat(100_000)}`,
    ]) {
      render(source);
    }
    expect(performance.now() - start).toBeLessThan(20_000);
    expect(render("- - - - x\n\n" + "* ".repeat(300)).querySelector("hr")).not.toBeNull();
  }, 30_000);

  it("is quick on markers with several spaces between them", () => {
    const prose = `\n\n${"Some ordinary prose. ".repeat(30)}`;
    const start = performance.now();
    for (const line of [`${"-  ".repeat(40)}x`, `${"*    ".repeat(30)}*`, `-${" ".repeat(3000)}-${" ".repeat(3000)}x`, "1.   ".repeat(30)]) {
      render(line + prose);
    }
    expect(performance.now() - start).toBeLessThan(5000);
  }, 20_000);

  it("bounds how deep elements nest, without losing text", () => {
    const depth = (el: Element): number => 1 + Math.max(0, ...[...el.children].map(depth));
    for (const source of [
      `${(`${"<ul>".repeat(97)}<div>\n\n`).repeat(19)}x`,
      `${"> ".repeat(90)}${"<div>".repeat(400)}\n${"> ".repeat(90)}x`,
      `<div>${"<b>".repeat(500)}x`,
      `<div>${"<span>".repeat(5000)}x`,
      `${`<table><tr><td>${"<div>".repeat(250)}</table>`.repeat(5)}x`,
    ]) {
      const root = render(source);
      expect(depth(root)).toBeLessThan(310);
      expect(root.textContent).toContain("x");
    }
  }, 20_000);

  it("reads hostile tags in linear time", () => {
    const start = performance.now();
    for (const source of [
      `<div>${'<a "'.repeat(50_001)}'>`,
      `<div>${"<a ".repeat(50_000)}`,
      `<div>${"<form>".repeat(20_000)}`,
      `<div>${"<!--".repeat(50_000)}`,
      `<div><a ${"x= ".repeat(50_000)}>`,
      `<div><a x${" ".repeat(100_000)}>`,
      `<div>${"<td>".repeat(10_000)}${"</b>".repeat(10_000)}`,
      "<b><i><u><s><em><strong><table><tr><td>\n\nc\n\n</td></tr></table>\n\n".repeat(300),
    ]) {
      render(source);
    }
    expect(performance.now() - start).toBeLessThan(10_000);
  }, 20_000);

  it("bounds the cells added to short table rows and the search for open containers", () => {
    const root = render(`|${"h|".repeat(64)}\n|${"-|".repeat(64)}\n${"x\n".repeat(2000)}`);
    expect(root.querySelectorAll("td").length).toBeLessThan(55_000);
    expect(root.querySelectorAll("tr").length).toBe(2001);
    expect(render("| a | b |\n|---|---|\n| x |").querySelectorAll("td").length).toBe(2);
  }, 20_000);

  it("takes time in proportion to the length of ordinary Markdown", () => {
    const chunk = "## Title\n\nSome *emphasis*, `code`, a [link](https://e.com) and more words here to fill the line.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nlet x = 1;\n```\n\n";
    // A ratio, not a time limit: happy-dom is some twenty times slower than a browser, and more so on a busy machine.
    const best = (copies: number) =>
      Math.min(...[0, 1, 2].map(() => {
        const start = performance.now();
        renderMarkdown(chunk.repeat(copies));
        return performance.now() - start;
      }));
    best(20);
    expect(best(400) / best(100)).toBeLessThan(12);
  });
});

describe("highlightCodeBlocks", () => {
  it("colours known languages, keeps the text, and leaves unknown or large blocks alone", async () => {
    const big = `const a = 1;\n${"x".repeat(100 * 1024)}`;
    const root = render(`\`\`\`js\nconst a = 1;\n\nb();\n\`\`\`\n\n\`\`\`zzqq\nconst a\n\`\`\`\n\n\`\`\`js\n${big}\n\`\`\``);
    await highlightCodeBlocks(root, classHighlighter);
    const [js, unknown, large] = root.querySelectorAll("code");
    expect(js.querySelector("span.tok-keyword")?.textContent).toBe("const");
    expect(js.textContent).toBe("const a = 1;\n\nb();");
    expect(unknown.children.length).toBe(0);
    expect(large.children.length).toBe(0);
  });

  it("never rejects", async () => {
    const root = render("```js\nconst a\n```");
    const broken = {
      style: () => {
        throw new Error("boom");
      },
    };
    await expect(highlightCodeBlocks(root, broken)).resolves.toBeUndefined();
    expect(root.textContent).toBe("const a");
  });
});

describe("property: output is inert", () => {
  const snippets = [
    "<script>", "</script>", "<style>", "<iframe>", "</iframe>", "<svg onload=a()>", "<img src=javascript:a onerror=a()>",
    "<a href='javascript:a'>", "</a>", "<div style=x onclick=y>", "</div>", "<details>", "<form>", "<math>", "<template>", "<!--", "-->",
    "[x](javascript:a)", "![x](data:text/html,a)", "<javascript:a>", "[r]: javascript:a", "[r]", "](", "`", "```", "*", "**", "_", "~~",
    "> ", "- ", "1. ", "[ ] ", "|", "|-|", "---", "===", "# ", "\n", "\n\n", "    ", "\\", "&", "&#x3c;", "<", ">", '"', "'", "=",
    "onload=", "text", " ",
  ];

  it("for arbitrary strings and hostile snippet sequences", () => {
    const hostile = fc.array(fc.constantFrom(...snippets), { maxLength: 40 }).map((parts) => parts.join(""));
    fc.assert(
      fc.property(fc.oneof(fc.string({ unit: "binary", maxLength: 200 }), hostile), (source) => {
        assertInert(render(source));
      }),
      { numRuns: 600 },
    );
  });
});
