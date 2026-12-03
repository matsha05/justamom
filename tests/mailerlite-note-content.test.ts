import { describe, expect, it } from "vitest";
import { extractNoteContent } from "../scripts/mailerlite-note-content.mjs";

const subject = "The lamp by the door";
const sentDate = "2026-11-16";

// Synthetic fixture shaped like Lizi's November rich-text edition.
function campaign(body: string, signoff = "<p>In it with you,</p><p>Lizi</p>") {
  return `<table role="article" class="mlMainContent"><tr><td>
    <table><tr><td style="display:none">Hidden preview</td></tr></table>
    <table class="mlMainContent"><tr><td>
      <div><p><em>\ufeffNovember 12, 2026</em></p></div>
      <div><p><strong>Hi,</strong></p></div>
      ${body}
      ${signoff}<p>P.S. Subscriber-only treat.</p><p>Latest Post on the Blog</p>
    </td></tr></table>
    <table><tr><td><p><b>A Note for Moms</b></p><p>Mailing address</p></td></tr></table>
    </td></tr></table>`;
}

function extract(body: string, signoff?: string) {
  return extractNoteContent({ html: campaign(body, signoff), subject, sentDate });
}

describe("extracting a signed MailerLite letter for the public site", () => {
  it("preserves authored text and formatting and stops at the shared sign-off", () => {
    const body = "<div><p>A lamp lights the door. It is <em>very</em> bright.</p></div>" +
      "<blockquote><p>It lights my path.</p></blockquote>";
    expect(extract(body)).toEqual({
      title: subject, date: "2026-11-12", excerpt: "A lamp lights the door.",
      body: "**Hi,**\n\nA lamp lights the door. It is *very* bright.\n\n> It lights my path.",
    });
  });

  it("renders source resembling MDX as literal article text", () => {
    const edition = extract("<p>export const greeting = {23};</p><p>&lt;script&gt; literal &amp; safe<br>1. words</p>");
    expect(edition.body).toContain("&#101;xport const greeting = &#123;23&#125;;");
    expect(edition.body).toContain("&#60;script&#62; literal &#38; safe  \n1\\. words");
  });

  it.each([
    "<p>It lights the door. Open <a href='https://example.com/track?recipient=123'>your copy</a>.</p>",
    "<p>The quiet night is here. Dear {$name}.</p>",
    "<p>Reply to example@example.com today.</p>",
    "<p><a href='https://clicks.mlsend.com/track/123'>A tracked destination</a></p>",
    "<p>A complete paragraph.</p><p><img src='/illustration.jpg'></p>",
    "<p style='display:none'>A hidden recipient detail.</p>",
    "<p>An ordinary story.</p><img src='/some-important-illustration.jpg'>",
    "<div>A paragraph outside the expected template.</div>",
  ])("flags ambiguous or personalized content before publication", (body) => {
    expect(() => extract(body)).toThrow(/needs review/);
  });

  it("keeps public editorial destinations for books and Scripture", () => {
    const result = extract("<p>I read <a href='https://bookshop.org/books/the-door'>a book</a> " +
      "and <a href='https://www.biblegateway.com/passage/?search=John%203&amp;version=ESV'>John 3</a>.</p>");
    expect(result.body).toContain("[a book](https://bookshop.org/books/the-door)");
    expect(result.body).toContain("[John 3](https://www.biblegateway.com/passage/?search=John%203&version=ESV)");
  });

  it("detects authored text split into a previous content table", () => {
    const html = campaign("<p>The final paragraph belongs with its opening.</p>").replace(
      '<table class="mlMainContent"><tr>', '<table><tr><td><p>The missing opening.</p></td></tr></table><table class="mlMainContent"><tr>');
    expect(() => extractNoteContent({ html, subject, sentDate })).toThrow(/before the signed letter/);
  });

  it("requires the author's sign-off with her name", () => {
    expect(() => extract("<p>A lamp lights the front door.</p>", "<p>In it with you,</p>")).toThrow(/signature/);
  });
});
