import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import matter from "gray-matter";
import { extractNoteContent } from "./mailerlite-note-content.mjs";

const startDate = "2026-11-01";
const senderAddresses = new Set([
  "lizicshaw@gmail.com",
  "lizicshaw.gmail.com@send.mailerlite.eu",
]);
const previewHosts = new Set([
  "preview.mailerlite.io",
  "preview.mailerlite.com",
  "dashboard.mailerlite.com",
]);
const numericId = (id) => typeof id === "string" && /^\d+$/.test(id);

function isNewsletter(email) {
  return email.from_name?.trim().toLowerCase() === "a note for moms"
    && senderAddresses.has(email.from?.trim().toLowerCase())
    && !/^\s*(?:\[(?:test|preview)\]|(?:test|preview)\s*:)/i.test(email.subject ?? "");
}

function createReader(token, fetchImpl) {
  return async (endpoint) => {
    const response = await fetchImpl(`https://connect.mailerlite.com/api/${endpoint}`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) throw new Error(`MailerLite API returned HTTP ${response.status}.`);
    return response.json();
  };
}

async function* sentCampaigns(read) {
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({ "filter[status]": "sent", limit: "100", page: String(page) });
    const result = await read(`campaigns?${query}`);
    if (!Array.isArray(result.data) || result.meta?.current_page !== page
        || !Number.isInteger(result.meta.last_page) || result.meta.last_page < page) {
      throw new Error("MailerLite returned an incomplete campaigns page.");
    }
    yield* result.data;
    if (page === result.meta.last_page) return;
  }
}

async function previewHtml(address, fetchImpl) {
  let url = new URL(address);
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (url.protocol !== "https:" || !previewHosts.has(url.hostname) || url.port || url.username || url.password) {
      throw new Error("The campaign preview uses an unrecognized MailerLite origin.");
    }
    const response = await fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(25_000) });
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.has("location")) {
      url = new URL(response.headers.get("location"), url);
      continue;
    }
    if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) {
      throw new Error(`The campaign preview did not return HTML (HTTP ${response.status}).`);
    }
    return response.text();
  }
  throw new Error("Too many campaign preview redirects.");
}

async function emailHtml(email, accountId, read, fetchImpl) {
  if (email.preview_url) return previewHtml(email.preview_url, fetchImpl);
  if (!numericId(email.id)) throw new Error("Missing email ID.");
  // The HTML API handles the simple editor. Older builder campaigns can have a
  // null preview_url, but MailerLite also exposes an account/email share URL.
  if (email.type !== "builder" || !numericId(accountId)) {
    const response = await read(`emails/${email.id}/html`);
    if (typeof response.data?.html !== "string" || !response.data.html.trim()) {
      throw new Error("No campaign HTML is available.");
    }
    return response.data.html;
  }
  return previewHtml(`https://dashboard.mailerlite.com/preview/${accountId}/emails/${email.id}`, fetchImpl);
}

function slugify(title) {
  return title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").slice(0, 100).replace(/^-|-$/g, "");
}

async function readNotes(directory) {
  const files = (await readdir(directory)).filter((file) => file.endsWith(".mdx"));
  return Promise.all(files.map(async (file) => {
    const { data, content } = matter(await readFile(path.join(directory, file), "utf8"));
    return { ...data, slug: file.slice(0, -4), body: content };
  }));
}

function comparableBody(body) {
  return body
    .replace(/(\*{1,2})([^*\n]+)\1/g, "$2")
    .replace(/\\([!-/:-@\[-`{-~])/g, "$1")
    .replace(/\s+/g, " ").trim();
}

async function saveNote(directory, records, note, campaignId) {
  const eligible = records.filter((record) => (record.kind ?? "note") === "note");
  const identical = eligible.find((record) => comparableBody(record.body) === comparableBody(note.body));
  if (identical) return identical.slug;
  const base = slugify(note.title) || `note-${note.date}`;
  if (eligible.some((record) => slugify(record.title) === base && record.date === note.date)) {
    throw new Error("A local note with that title and date has different text.");
  }
  const slug = records.some((record) => record.slug === base) ? `${base}-${note.date}` : base;
  const data = { title: note.title, date: note.date, excerpt: note.excerpt, mailerLiteCampaignId: campaignId };
  const header = Object.entries(data).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join("\n");
  await writeFile(path.join(directory, `${slug}.mdx`), `---\n${header}\n---\n\n${note.body.trim()}\n`, { flag: "wx" });
  records.push({ ...data, body: note.body, slug });
  return slug;
}

export async function syncNotes({ directory, token, fetchImpl = fetch, extract = extractNoteContent }) {
  if (!token?.trim()) throw new Error("Configure the MAILERLITE_API_TOKEN repository secret.");
  const read = createReader(token, fetchImpl);
  const records = await readNotes(directory);
  const urls = new Set(records.filter((entry) => entry.mailerLiteCampaignId && entry.kind !== "blog")
    .map((entry) => `/notes/${entry.slug}`));
  const errors = [];
  for await (const summary of sentCampaigns(read)) {
    if (summary.status !== "sent") continue;
    const id = summary.id;
    let stage = "read the sent campaign's sender and delivery information";
    try {
      if (!numericId(id)) throw new Error("Invalid campaign ID.");
      const summaryDate = summary.started_at || summary.finished_at;
      if (summaryDate && summaryDate.slice(0, 10) < startDate) continue;
      let campaign = summary;
      if (!summary.emails?.length || summary.emails.some((email) => !email.from || !email.from_name)
          || !summaryDate || !summary.stats) {
        campaign = (await read(`campaigns/${id}`)).data;
        if (campaign?.id !== id || campaign.status !== "sent" || !campaign.emails?.length) {
          throw new Error("Incomplete sent campaign detail.");
        }
      }
      const candidateEmails = campaign.emails.filter(isNewsletter);
      if (!candidateEmails.length) continue;
      const date = (campaign.started_at || campaign.finished_at)?.slice(0, 10);
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("No verified send date.");
      if (date < startDate || campaign.is_currently_sending_out) continue;
      if (!(Number(campaign.stats?.sent) > 0)) throw new Error("No confirmed delivery.");
      if (records.some((entry) => entry.mailerLiteCampaignId === id)) continue;
      const email = candidateEmails.length === 1 && campaign.emails.length === 1
        ? candidateEmails[0] : candidateEmails.find((entry) => entry.is_winner === true);
      if (!email) throw new Error("No unambiguous sent email variant.");
      stage = "retrieve the email HTML from its MailerLite preview or editor endpoint";
      const html = await emailHtml(email, campaign.account_id || email.account_id, read, fetchImpl);
      stage = "isolate the authored letter, sign-off and excerpt from the email template";
      const note = extract({ html, subject: email.subject, sentDate: date, preheader: email.preheader });
      stage = "match the edition to a local note or create a new file without overwriting existing copy";
      const slug = await saveNote(directory, records, note, id);
      urls.add(`/notes/${slug}`);
    } catch {
      // Provider content and preview URLs can contain private data. Keep them out of public Actions logs.
      errors.push(`MailerLite campaign ${numericId(id) ? id : "(unknown ID)"}: could not ${stage}.`);
    }
  }
  if (urls.size === 0 && errors.length === 0) {
    errors.push("No sent editions from A Note for Moms were found. Verify the MailerLite account and newsletter sender.");
  }
  return { urls: [...urls].sort(), errors };
}

async function main() {
  const manifest = process.env.NOTES_VERIFY_MANIFEST;
  if (!manifest) throw new Error("Set NOTES_VERIFY_MANIFEST to a temporary output filename.");
  const result = await syncNotes({ directory: "content/notes", token: process.env.MAILERLITE_API_TOKEN });
  await writeFile(manifest, JSON.stringify(result.urls));
  await writeFile(`${manifest}.errors`, JSON.stringify(result.errors));
  console.log(`${result.urls.length} note URLs to verify; ${result.errors.length} campaigns need attention.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
