// MailerLite's rich-text campaign editor wraps the authored letter in a nested table.
// Parse only the letter, and never copy source HTML or attributes directly into MDX.
import { createRequire } from "node:module";
const { parse } = createRequire(import.meta.url)("next/dist/compiled/node-html-parser");

const months = "January February March April May June July August September October November December".split(" ");
const dateLine = new RegExp("^(" + months.join("|") + ") (\\d{1,2}), (\\d{4})$", "i");
const signoff = /^In it with you[,!]?(?: Lizi(?: Shaw)?)?$/i;
const headerOrLink = /^(?:view (?:this email )?in (?:your )?browser|unsubscribe|latest post on the blog|forward to a friend|P\.?\s*S\s*[.:])/i;

function clean(text) {
  return text.replace(/[\u200b\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
}

function reject(message) {
  throw new Error("MailerLite note needs review: " + message);
}

function checkPublicText(text) {
  if (/\{\$|\{\{|\{%|\[\[(?:name|email)|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/iu.test(text)) {
    reject("possible personalization or recipient address in the letter");
  }
  for (const match of text.matchAll(/https?:\/\/[^\s<>"’”]+/giu)) safeLink(match[0]);
}

function escapeText(text) {
  // Character references render as literal characters even inside MDX.
  return text.replace(/[&<>\x60{}\\*_\[\]#~|]/gu, (ch) => "&#" + ch.codePointAt(0) + ";");
}

function safeLink(href) {
  let link;
  try { link = new URL(href); } catch { reject("unrecognized link in the letter"); }
  const host = link.hostname.toLowerCase();
  const trackedHost = /(?:^|\.)(?:mailerlite(?:app)?\.(?:com|io|eu)|mlsend(?:[a-z]+)?\.com|clicks?\.[a-z.]+|bit\.ly|t\.co|tinyurl\.com)$/iu;
  const privateHost = /(?:^|\.)(?:localhost|local|internal|test|invalid)$/iu;
  const trackingPath = /(?:^|\/)(?:unsubscribe|preferences|track|tracking|click|redirect|login|private)(?:\/|$)/iu;
  let decoded;
  try { decoded = decodeURIComponent(link.pathname + link.search + link.hash); }
  catch { reject("malformed public link"); }

  if (link.protocol !== "https:" || link.username || link.password || link.port
      || !/^[a-z0-9.-]+\.[a-z]{2,}$/iu.test(host) || privateHost.test(host) || trackedHost.test(host)
      || trackingPath.test(link.pathname) || /[{}@<>\x00-\x1f]|[\w-]{50,}/u.test(decoded)) {
    reject("link needs a verified public destination");
  }
  // Only ordinary editorial query fields may travel to the public page.
  for (const key of link.searchParams.keys()) {
    if (!["search", "version", "q", "passage", "reference", "v", "t", "page"].includes(key)) {
      reject("link contains potentially personalized query parameters");
    }
  }
  return link.href.replaceAll("(", "%28").replaceAll(")", "%29");
}

function inline(node) {
  if (node.nodeType === 3) return escapeText(node.text.replace(/[\ufeff\u200b]/gu, "").replace(/\s+/gu, " "));
  if (node.nodeType === 8) return "";
  const tag = node.tagName;
  if (tag === "BR") return "  \n";
  if (!["EM", "I", "STRONG", "B", "SPAN", "FONT", "A"].includes(tag)) {
    reject("unexpected element inside a paragraph");
  }
  const text = node.childNodes.map(inline).join("");
  if (!text.trim()) return text;
  const style = node.getAttribute("style") ?? "";
  if (/display:\s*none|visibility:\s*hidden|opacity:\s*0(?:;|$)/i.test(style)) {
    reject("hidden text inside a paragraph");
  }
  const bold = ["STRONG", "B"].includes(tag) || /font-weight:\s*(bold|[6-9]00)\b/i.test(style);
  const italic = ["EM", "I"].includes(tag) || /font-style:\s*italic\b/i.test(style);
  let wrapped = text.trim();
  if (bold) wrapped = "**" + wrapped + "**";
  if (italic) wrapped = "*" + wrapped + "*";
  if (tag === "A") wrapped = "[" + wrapped + "](" + safeLink(node.getAttribute("href")) + ")";
  return (text.startsWith(" ") ? " " : "") + wrapped + (text.endsWith(" ") ? " " : "");
}

function paragraphs(container) {
  const blocks = [];
  function visit(node, quote) {
    if (node.nodeType === 8) return;
    if (node.nodeType === 3) {
      if (clean(node.text)) blocks.push({ text: clean(node.text) });
      return;
    }
    const tag = node.tagName;
    if (["P", "H1", "H2", "H3", "H4", "H5", "H6"].includes(tag)) {
      if (clean(node.text) || node.querySelector("img,svg,iframe,object,input,video")) {
        blocks.push({ node, text: clean(node.text), quote });
      }
    } else if (["TABLE", "TR", "TD", "TBODY", "DIV", "BLOCKQUOTE"].includes(tag)) {
      for (const child of node.childNodes) visit(child, quote || tag === "BLOCKQUOTE");
    } else {
      blocks.push({ text: clean(node.text) });
    }
  }
  visit(container, false);
  return blocks;
}

function isoDate(text) {
  const match = dateLine.exec(text);
  if (!match) return null;
  const month = months.findIndex((name) => name.toLowerCase() === match[1].toLowerCase()) + 1;
  const date = [match[3], String(month).padStart(2, "0"), match[2].padStart(2, "0")].join("-");
  const parsed = new Date(date + "T12:00:00Z");
  if (!Number.isFinite(+parsed) || !parsed.toISOString().startsWith(date)) reject("invalid authored date");
  return date;
}

export function extractNoteContent({ html, subject, sentDate, preheader = "" }) {
  if (!html || !subject?.trim() || !/^\d{4}-\d{2}-\d{2}$/u.test(sentDate)) reject("missing campaign metadata");
  const title = clean(subject);
  checkPublicText(title);
  const document = parse(html);
  const article = document.querySelectorAll('table[role="article"]').filter((element) =>
    element.querySelectorAll("p").some((p) => clean(p.text) === "A Note for Moms"));
  if (article.length !== 1) reject("unrecognized A Note for Moms template");
  const markers = article[0].querySelectorAll("p").filter((node) => signoff.test(clean(node.text)));
  if (markers.length !== 1) reject("unique author sign-off was not found");
  const container = markers[0].closest("table");
  if (!container || container === article[0]) reject("cannot isolate the authored letter");
  // A template with an earlier sibling content table can split the letter.
  // Holding that edition protects against silently dropping its opening.
  for (const node of article[0].querySelectorAll("p,h1,h2,h3,blockquote,li")) {
    if (node.closest("table") === container) break;
    const text = clean(node.text);
    if (text && text !== title && text !== "A Note for Moms" && !/^view (?:this email )?in (?:your )?browser$/iu.test(text)) {
      reject("more content appears before the signed letter");
    }
  }
  const blocks = paragraphs(container);
  const end = blocks.findIndex(({ node }) => node === markers[0]);
  if (end < 0) reject("cannot locate the sign-off in the letter");
  if (!/\bLizi(?: Shaw)?$/i.test(blocks[end].text) && !/^Lizi(?: Shaw)?$/i.test(blocks[end + 1]?.text ?? "")) {
    reject("cannot confirm Lizi's signature");
  }
  const letter = blocks.slice(0, end);
  const dateline = isoDate(letter[0]?.text ?? "");
  if (dateline) letter.shift();
  const date = dateline || sentDate;
  if (letter[0]?.text === title) letter.shift();
  if (!letter.length) reject("empty letter");

  const body = letter.map(({ node, text, quote }) => {
    if (!node || node.tagName !== "P" || headerOrLink.test(text) || dateLine.test(text)) {
      reject("unexpected content inside the letter");
    }
    for (let ancestor = node; ancestor && ancestor !== container; ancestor = ancestor.parentNode) {
      if (ancestor.hasAttribute("hidden") || /display:\s*none|visibility:\s*hidden|opacity:\s*0(?:;|$)/iu.test(ancestor.getAttribute("style") ?? "")) {
        reject("hidden content inside the letter");
      }
    }
    checkPublicText(text);
    let value = node.childNodes.map(inline).join("").trim().replace(/ {2,}(?![ \n])/gu, " ");
    // Neutralize Markdown block prefixes and MDX ESM at the start of each line.
    value = value.replace(/^(import|export)(?=\s|\()/gmu, (word) => "&#" + word.charCodeAt(0) + ";" + word.slice(1))
      .replace(/^(?=[=+\-])/gmu, "\\").replace(/^(\d+)([.)])(?=\s)/gmu, "$1\\$2");
    return quote ? value.split("\n").map((line) => "> " + line).join("\n") : value;
  }).join("\n\n");

  // Reuse authored copy from the letter when a campaign has no editorial preheader.
  const opening = letter.find(({ text }) => text.length >= 20)?.text;
  if (!opening) reject("no excerpt in the letter");
  const excerpt = clean(preheader ?? "") || Array.from(new Intl.Segmenter("en", { granularity: "sentence" }).segment(opening))[0].segment.trim();
  checkPublicText(excerpt);
  return { title, date, excerpt, body };
}
