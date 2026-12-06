// Global leaderboard + pair-battle stats API (Vercel serverless function).
// Storage: Vercel Blob (@vercel/blob 0.27.x, public store), one JSON file
// "leaderboard.json" shaped as
//   { v: 2,
//     scores:  [{tokenHash, nick, cpm, platform, date}],
//     players: <distinct devices that ever submitted a score>,
//     pairs:   { battles: <count>, wins: { "n:<nick lowercase>": {nick, wins} },
//                seen: [<battleId>, ...] } }
// Older shapes are migrated on read (and persisted on the next real write):
//   - a bare array of scores;
//   - score entries with a raw "token" field (replaced by tokenHash);
//   - wins keyed by the bare lowercase nick (re-keyed to "n:<nick>");
//   - no "players" counter (initialised as max(stored, scores.length)).
// Requires a Blob store connected to the project (BLOB_READ_WRITE_TOKEN;
// @vercel/blob 0.27 reads only this variable, OIDC is not supported there).
// Login is intentionally minimal: nickname + random device token kept in
// the browser. No email, no password, no personal data.
//
// Abuse note: one record per device token is enforced here, but nothing stops
// a client from minting new tokens. Without a trusted client IP we do not try
// to rate-limit in code; configure a Vercel WAF rate-limit rule for
// POST /api/scores (e.g. a few requests per minute per IP) instead.
import { put, list } from "@vercel/blob";
import { createHash } from "node:crypto";

const BLOB_NAME = "leaderboard.json";
const MAX_ENTRIES = 200;
const MAX_SEEN = 500; // remembered battle ids, for duplicate protection
const MAX_CPM = 1500; // above this is not human typing of real words
const MIN_CPM = 10;
// Device tokens are stored only as sha256(pepper + ":" + token). The blob is
// public in this store, so it is better to set LB_TOKEN_PEPPER to a long random
// secret in the project env; the fallback constant only prevents plain-token
// leaks, not offline guessing. Changing the pepper detaches existing records
// from their devices, so pick it once.
const TOKEN_PEPPER = process.env.LB_TOKEN_PEPPER || "who-types-faster:leaderboard:v1";

const GET_CACHE = "public, s-maxage=15, stale-while-revalidate=60";
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

class StorageError extends Error {}

// ---------- validation ----------
const UNSAFE_CHARS = /[<>&"`\\]/g;          // HTML/JS-dangerous; apostrophe is allowed
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Cs}]/gu; // control, zero-width, bidi overrides, lone surrogates

function cleanText(raw, maxLen) {
  const s = String(raw ?? "")
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(UNSAFE_CHARS, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...s].slice(0, maxLen).join("").trim(); // cut by code points, not UTF-16 units
}
const cleanNick = (raw) => cleanText(raw, 20);
const cleanPlatform = (raw) => cleanText(raw, 60);
function cleanToken(raw) {
  const t = String(raw ?? "");
  return /^[A-Za-z0-9_-]{16,64}$/.test(t) ? t : null;
}
function cleanBattleId(raw) {
  const t = String(raw ?? "");
  return /^[A-Za-z0-9_-]{8,64}$/.test(t) ? t : null;
}
function cleanCpm(raw) {
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n >= MIN_CPM && n <= MAX_CPM ? n : null;
}
const sameNick = (a, b) => a.toLowerCase() === b.toLowerCase();
// "n:" prefix => a key can never be "__proto__", "constructor", etc.
const winKey = (nick) => "n:" + nick.toLowerCase();
const hashToken = (token) =>
  createHash("sha256").update(TOKEN_PEPPER + ":" + token).digest("hex");

// ---------- storage ----------
function emptyBoard() {
  return { v: 2, scores: [], players: 0, pairs: { battles: 0, wins: Object.create(null), seen: [] } };
}

// Converts any stored shape into the current one. Pure, never throws.
function normalize(data) {
  const board = emptyBoard();
  const raw = Array.isArray(data) ? { scores: data } : data && typeof data === "object" ? data : {};

  if (Array.isArray(raw.scores)) {
    for (const e of raw.scores) {
      if (!e || typeof e !== "object") continue;
      const cpm = Number(e.cpm);
      if (typeof e.nick !== "string" || !Number.isFinite(cpm)) continue;
      let tokenHash = typeof e.tokenHash === "string" ? e.tokenHash : null;
      if (!tokenHash && typeof e.token === "string" && e.token) tokenHash = hashToken(e.token);
      board.scores.push({
        tokenHash,
        nick: e.nick,
        cpm,
        platform: typeof e.platform === "string" ? e.platform : "",
        date: typeof e.date === "string" ? e.date : null,
      });
    }
  }
  board.players = Math.max(Math.round(Number(raw.players) || 0), board.scores.length);

  const p = raw.pairs && typeof raw.pairs === "object" ? raw.pairs : {};
  board.pairs.battles = Math.max(0, Math.round(Number(p.battles) || 0));
  if (p.wins && typeof p.wins === "object") {
    for (const k of Object.keys(p.wins)) {
      const w = p.wins[k];
      const wins = Math.round(Number(w && w.wins));
      if (!w || typeof w.nick !== "string" || !w.nick || !Number.isFinite(wins) || wins <= 0) continue;
      const key = winKey(w.nick);
      if (hasOwn(board.pairs.wins, key)) board.pairs.wins[key].wins += wins;
      else board.pairs.wins[key] = { nick: w.nick, wins };
    }
  }
  if (Array.isArray(p.seen)) board.pairs.seen = p.seen.filter((x) => typeof x === "string").slice(-MAX_SEEN);
  return board;
}

// Throws StorageError on any failure. Only a genuinely missing blob (first
// run) yields an empty board — returning an empty board on a read error would
// make the next write wipe the whole table.
async function readBoard() {
  let res;
  try {
    const { blobs } = await list({ prefix: BLOB_NAME });
    const hit = blobs.find((b) => b.pathname === BLOB_NAME);
    if (!hit) return emptyBoard();
    res = await fetch(hit.url, { cache: "no-store" });
  } catch (e) {
    throw new StorageError("read failed: " + (e && e.message));
  }
  if (!res || !res.ok) throw new StorageError("read failed: HTTP " + (res && res.status));
  let data;
  try {
    data = await res.json();
  } catch {
    throw new StorageError("leaderboard.json is not valid JSON");
  }
  return normalize(data);
}

async function writeBoard(board) {
  await put(BLOB_NAME, JSON.stringify(board), {
    access: "public",        // 0.27 supports only public stores
    addRandomSuffix: false,
    allowOverwrite: true,    // ignored by 0.27 (overwrite is the default there); required by >=1.0
    contentType: "application/json",
    cacheControlMaxAge: 0,
  });
}

function publicView(board) {
  const scores = board.scores
    .slice()
    .sort((a, b) => b.cpm - a.cpm)
    .slice(0, 50)
    .map((e) => ({ nick: e.nick, cpm: e.cpm, platform: e.platform, date: e.date }));
  const pairs = Object.values(board.pairs.wins)
    .filter((w) => w && w.nick && w.wins > 0)
    .sort((a, b) => b.wins - a.wins)
    .slice(0, 20)
    .map((w) => ({ nick: w.nick, wins: w.wins }));
  return {
    scores,
    stats: {
      players: board.players,
      battles: board.pairs.battles,
      pairLeader: pairs.length ? pairs[0] : null,
    },
    pairs,
  };
}

// ---------- request helpers ----------
function isJsonRequest(req) {
  const ct = String((req.headers && req.headers["content-type"]) || "").toLowerCase();
  return ct.split(";")[0].trim() === "application/json";
}

// Returns a plain object or null. In Vercel's Node runtime req.body is a lazy
// getter that throws on malformed JSON, so the access itself is guarded.
function readJsonBody(req) {
  let body;
  try {
    body = req.body;
    if (typeof body === "string") body = JSON.parse(body);
    else if (Buffer.isBuffer(body)) body = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  return body && typeof body === "object" && !Array.isArray(body) ? body : null;
}

// ---------- mutations (return true if the board changed) ----------
function applyPair(board, battleId, winnerNick) {
  if (board.pairs.seen.includes(battleId)) return false;
  board.pairs.seen.push(battleId);
  board.pairs.seen = board.pairs.seen.slice(-MAX_SEEN);
  board.pairs.battles += 1;
  if (winnerNick) {
    const key = winKey(winnerNick);
    const cur = hasOwn(board.pairs.wins, key) ? board.pairs.wins[key] : { nick: winnerNick, wins: 0 };
    cur.nick = winnerNick;
    cur.wins += 1;
    board.pairs.wins[key] = cur;
  }
  return true;
}

function applyScore(board, tokenHash, nick, cpm, platform) {
  const now = new Date().toISOString();
  const mine = board.scores.find((e) => e.tokenHash === tokenHash);
  let changed = false;
  if (mine) {
    if (mine.nick !== nick) { mine.nick = nick; changed = true; }
    if (cpm > mine.cpm) {
      mine.cpm = cpm;
      mine.platform = platform;
      mine.date = now;
      changed = true;
    }
  } else {
    board.scores.push({ tokenHash, nick, cpm, platform, date: now });
    board.players += 1; // counts devices even if the entry is trimmed below
    changed = true;
  }
  if (changed) {
    board.scores.sort((a, b) => b.cpm - a.cpm);
    board.scores = board.scores.slice(0, MAX_ENTRIES);
  }
  return changed;
}

// ---------- handler ----------
async function handlePost(req, res) {
  if (!isJsonRequest(req)) return res.status(415).json({ error: "unsupported_media_type" });
  const body = readJsonBody(req);
  if (!body) return res.status(400).json({ error: "bad_json" });

  // --- Pair-battle result report (sent once by the room host) ---
  if (body.type === "pair") {
    const battleId = cleanBattleId(body.battleId);
    const token = cleanToken(body.token);
    const hostNick = cleanNick(body.hostNick);
    const guestNick = cleanNick(body.guestNick);
    if (!battleId || !token || !hostNick || !guestNick || sameNick(hostNick, guestNick)) {
      return res.status(400).json({ error: "bad_battle" });
    }
    const hostMax = cleanCpm(body.hostMax);
    const guestMax = cleanCpm(body.guestMax);
    if (hostMax === null || guestMax === null) return res.status(400).json({ error: "bad_cpm" });
    // Winner must match the reported maximums (null only on a tie).
    const expected = hostMax === guestMax ? null : hostMax > guestMax ? hostNick : guestNick;
    const winnerNick = body.winnerNick == null ? null : cleanNick(body.winnerNick);
    const winnerOk = expected === null ? winnerNick === null : winnerNick !== null && sameNick(winnerNick, expected);
    if (!winnerOk) return res.status(400).json({ error: "bad_winner" });

    const board = await readBoard();
    if (applyPair(board, battleId, expected)) await writeBoard(board);
    return res.status(200).json(publicView(board));
  }

  // --- Personal-best score submit ---
  const nick = cleanNick(body.nick);
  const token = cleanToken(body.token);
  if (!nick || !token) return res.status(400).json({ error: "bad_identity" });
  const cpm = cleanCpm(body.cpm);
  if (cpm === null) return res.status(400).json({ error: "bad_cpm" });
  const platform = cleanPlatform(body.platform);

  const board = await readBoard();
  if (applyScore(board, hashToken(token), nick, cpm, platform)) await writeBoard(board);
  return res.status(200).json(publicView(board));
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(503).json({ error: "storage_not_configured" });
  }
  try {
    if (req.method === "GET") {
      const board = await readBoard();
      res.setHeader("Cache-Control", GET_CACHE);
      return res.status(200).json(publicView(board));
    }
    if (req.method === "POST") return await handlePost(req, res);
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method_not_allowed" });
  } catch (e) {
    console.error("[api/scores]", e);
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ error: "storage_unavailable" });
  }
}
