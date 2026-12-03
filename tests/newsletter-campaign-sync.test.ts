import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { syncNotes } from "../scripts/sync-newsletter-notes.mjs";

const note = { title: "A winter note", date: "2026-12-01", excerpt: "Snow fell.", body: "**Hi,**\n\nSnow fell." };
const campaign = {
  id: "202612010001111111", status: "sent", started_at: "2026-12-03 13:30:00", stats: { sent: 42 },
  emails: [{ id: "777", from_name: "A Note for Moms", from: "lizicshaw@gmail.com", subject: note.title,
    preview_url: "https://preview.mailerlite.io/preview/123/emails/777" }],
};

let directory: string;
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), "notes-import-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function fakeProvider(pages: (typeof campaign)[][]) {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    requests.push(url.pathname);
    if (url.origin === "https://connect.mailerlite.com") {
      expect(init?.headers).toHaveProperty("Authorization", "Bearer test-token");
      expect(url.searchParams.get("filter[status]")).toBe("sent");
      const page = Number(url.searchParams.get("page"));
      return Response.json({ data: pages[page - 1], meta: { current_page: page, last_page: pages.length } });
    }
    expect(url.host).toBe("preview.mailerlite.io");
    expect(init?.headers).toBeUndefined();
    return new Response("<html>authored sample</html>", { headers: { "content-type": "text/html" } });
  };
  return { requests, fetchImpl };
}

describe("sent campaigns", () => {
  it("imports the branded delivery on page two and performs no duplicate write on the next run", async () => {
    const altered = (subject: string, from: string) => ({ ...campaign,
      emails: [{ ...campaign.emails[0], subject, from }] });
    const { fetchImpl, requests } = fakeProvider([[{ ...campaign, status: "draft" },
      altered("[Test] A winter note", "lizicshaw@gmail.com"), altered(note.title, "different@example.com"),
      { ...campaign, started_at: "2026-10-25 12:00:00" }], [campaign]]);
    const options = { directory, token: "test-token", fetchImpl, extract: () => note };
    const result = await syncNotes(options);
    expect(result).toEqual({ urls: ["/notes/a-winter-note"], errors: [] });
    expect(await syncNotes(options)).toEqual(result);
    expect(requests.filter((p) => p.includes("/preview/"))).toHaveLength(1);
    expect(await readFile(path.join(directory, "a-winter-note.mdx"), "utf8")).toContain(`mailerLiteCampaignId: "${campaign.id}"`);
  });

  it("preserves manual body and excerpt, including minor differences in greeting emphasis", async () => {
    const original = '---\ntitle: "A winter note"\ndate: "2026-12-01"\nexcerpt: "Approved excerpt."\n---\n\nHi,\n\nSnow fell.\n';
    const file = path.join(directory, "my-winter-note.mdx");
    await writeFile(file, original);
    const result = await syncNotes({ directory, token: "test-token", ...fakeProvider([[campaign]]), extract: () => note });
    expect(result).toEqual({ urls: ["/notes/my-winter-note"], errors: [] });
    expect(await readFile(file, "utf8")).toBe(original);
    expect(await readdir(directory)).toEqual(["my-winter-note.mdx"]);
  });

  it("isolates an unsafe preview from a subsequent valid note", async () => {
    const bad = { ...campaign, id: "666", emails: [{ ...campaign.emails[0], preview_url: "https://example.com/private" }] };
    const result = await syncNotes({ directory, token: "test-token", ...fakeProvider([[bad, campaign]]), extract: () => note });
    expect(result.urls).toEqual(["/notes/a-winter-note"]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("666");
  });

  it("fetches full details and uses the builder share URL when the list omits the preview", async () => {
    const detail = { ...campaign, account_id: "123", emails: [
      { ...campaign.emails[0], type: "builder", preview_url: null },
    ] };
    const requests: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      requests.push(url.pathname);
      if (url.pathname === "/api/campaigns") {
        return Response.json({ data: [{ ...campaign, emails: [] }], meta: { current_page: 1, last_page: 1 } });
      }
      if (url.pathname === `/api/campaigns/${campaign.id}`) return Response.json({ data: detail });
      expect(url.href).toBe("https://dashboard.mailerlite.com/preview/123/emails/777");
      expect(init?.headers).toBeUndefined();
      return new Response("<html>authored sample</html>", { headers: { "content-type": "text/html" } });
    };
    const result = await syncNotes({ directory, token: "test-token", fetchImpl, extract: () => note });
    expect(requests).toHaveLength(3);
    expect(result).toEqual({ urls: ["/notes/a-winter-note"], errors: [] });
  });

  it("reports an unconfirmed source on the first run", async () => {
    const result = await syncNotes({ directory, token: "test-token", ...fakeProvider([[]]), extract: () => note });
    expect(result.errors[0]).toContain("No sent editions");
  });
});
