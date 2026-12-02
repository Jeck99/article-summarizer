import { test } from "node:test";
import assert from "node:assert/strict";
import { extractArticle, decodeEntities } from "./extract.ts";

test("decodes named and numeric entities", () => {
  assert.equal(decodeEntities("Tom &amp; Jerry &#8212; &#x05D0;"), "Tom & Jerry — א");
});

test("prefers og:title and the <article> body, drops scripts and nav", () => {
  const para = "Real article sentence. ".repeat(40);
  const html = `<html><head><title>Site</title><meta property="og:title" content="The Headline"><script>evil()</script></head>
    <body><nav>Menu Home About</nav><article><h1>The Headline</h1><p>${para}</p></article><footer>(c)</footer></body></html>`;
  const { title, text } = extractArticle(html);
  assert.equal(title, "The Headline");
  assert.ok(text.includes("Real article sentence."));
  assert.ok(!text.includes("evil"));
  assert.ok(!text.includes("Menu Home"));
});

test("caps output length", () => {
  const html = `<p>${"x ".repeat(50_000)}</p>`;
  assert.ok(extractArticle(html, 1000).text.length <= 1000);
});
