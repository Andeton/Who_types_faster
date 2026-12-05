// Global leaderboard API (Vercel serverless function).
// Storage: Vercel Blob, one JSON file "leaderboard.json".
// Requires a Blob store connected to the project (BLOB_READ_WRITE_TOKEN).
// Login is intentionally minimal: nickname + random device token kept in
// the browser. No email, no password, no personal data.
import { put, list } from "@vercel/blob";

const BLOB_NAME = "leaderboard.json";
const MAX_ENTRIES = 200;
const MAX_CPM = 1500; // above this is not human typing of real words
const MIN_CPM = 10;

function cleanNick(raw) {
  return String(raw || "")
    .replace(/[<>&"'`\\]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 20);
}
function cleanPlatform(raw) {
  return String(raw || "")
    .replace(/[<>&"'`\\]/g, "")
    .trim()
    .slice(0, 60);
}
function cleanToken(raw) {
  const t = String(raw || "");
  return /^[A-Za-z0-9_-]{16,64}$/.test(t) ? t : null;
}

async function readBoard() {
  try {
    const { blobs } = await list({ prefix: BLOB_NAME });
    const hit = blobs.find((b) => b.pathname === BLOB_NAME);
    if (!hit) return [];
    const res = await fetch(hit.url, { cache: "no-store" });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

async function writeBoard(entries) {
  await put(BLOB_NAME, JSON.stringify(entries), {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 0,
  });
}

function publicView(entries) {
  return entries
    .slice()
    .sort((a, b) => b.cpm - a.cpm)
    .slice(0, 50)
    .map((e) => ({ nick: e.nick, cpm: e.cpm, platform: e.platform, date: e.date }));
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(503).json({ error: "storage_not_configured" });
  }

  if (req.method === "GET") {
    const entries = await readBoard();
    return res.status(200).json({ scores: publicView(entries) });
  }

  if (req.method === "POST") {
    let body = req.body;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch { body = {}; }
    }
    body = body || {};
    const nick = cleanNick(body.nick);
    const token = cleanToken(body.token);
    const platform = cleanPlatform(body.platform);
    const cpm = Math.round(Number(body.cpm));
    if (!nick || !token) return res.status(400).json({ error: "bad_identity" });
    if (!Number.isFinite(cpm) || cpm < MIN_CPM || cpm > MAX_CPM) {
      return res.status(400).json({ error: "bad_cpm" });
    }

    const entries = await readBoard();
    const now = new Date().toISOString();
    const mine = entries.find((e) => e.token === token);
    if (mine) {
      mine.nick = nick;
      if (cpm > mine.cpm) {
        mine.cpm = cpm;
        mine.platform = platform;
        mine.date = now;
      }
    } else {
      entries.push({ token, nick, cpm, platform, date: now });
    }
    entries.sort((a, b) => b.cpm - a.cpm);
    await writeBoard(entries.slice(0, MAX_ENTRIES));
    return res.status(200).json({ scores: publicView(entries) });
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "method_not_allowed" });
}
