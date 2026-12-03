import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import matter from "gray-matter";
import htmlParser from "next/dist/compiled/node-html-parser/index.js";
import { compileMDX } from "next-mdx-remote/rsc";
import { renderToStaticMarkup } from "react-dom/server";

const site = "https://www.lizishaw.com";
const routePattern = /^\/notes\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
const normalize = (text) => text.replace(/\s+/g, " ").trim();

async function expectedNote(route) {
  assert(routePattern.test(route), "Invalid note route in verification manifest.");
  const file = await readFile(`content${route}.mdx`, "utf8");
  const { data, content } = matter(file);
  // Authors can later add site-specific MDX components to a published note.
  // The shared page still supplies its title, date, article and signature.
  let body = null;
  if (!/<[A-Z][\w.]*[\s/>]/.test(content)) {
    const rendered = await compileMDX({ source: content });
    body = normalize(htmlParser.parse(renderToStaticMarkup(rendered.content)).structuredText);
  }
  const date = new Intl.DateTimeFormat("en-US", {
    dateStyle: "long", timeZone: "UTC",
  }).format(new Date(data.date));
  return { route, title: data.title, date, body };
}

async function fetchPage(pathname) {
  const response = await fetch(new URL(pathname, site), {
    signal: AbortSignal.timeout(12_000),
    headers: { "Cache-Control": "no-cache" },
  });
  assert(response.ok, `${pathname} returned HTTP ${response.status}.`);
  return htmlParser.parse(await response.text());
}

async function verify(notes) {
  const [archive, sitemap] = await Promise.all([fetchPage("/notes"), fetchPage("/sitemap.xml")]);
  const archiveLinks = new Set(archive.querySelectorAll("a[href]").map(link => link.getAttribute("href")));
  const sitemapPaths = new Set(sitemap.querySelectorAll("loc").map(loc => new URL(loc.text).pathname));

  for (const note of notes) {
    assert(archiveLinks.has(note.route), `Missing in Notes archive: ${note.route}`);
    assert(sitemapPaths.has(note.route), `Missing from sitemap: ${note.route}`);
    const page = await fetchPage(note.route);
    assert.equal(page.querySelector(".note-article-title")?.text.trim(), note.title, `Title mismatch at ${note.route}`);
    assert.equal(page.querySelector(".note-article-date")?.text.trim(), note.date, `Date mismatch at ${note.route}`);
    const body = normalize(page.querySelector(".note-article-content")?.structuredText ?? "");
    assert(body && (note.body === null || body === note.body), `Article mismatch at ${note.route}`);
    assert.equal(page.querySelectorAll(".note-signoff img[alt=Lizi]").length, 1, `Signature mismatch at ${note.route}`);
  }
}

const paths = JSON.parse(await readFile(process.env.NOTES_VERIFY_MANIFEST, "utf8"));
assert(Array.isArray(paths), "Expected a verification manifest containing note routes.");
if (paths.length) {
  const notes = await Promise.all([...new Set(paths)].map(expectedNote));
  const deadline = Date.now() + 300_000;
  for (;;) {
    try {
      await verify(notes);
      console.log(`Verified ${notes.length} public note(s), archive and sitemap.`);
      break;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      console.log("Waiting for the public site to serve the expected notes.");
      await delay(15_000);
    }
  }
}
