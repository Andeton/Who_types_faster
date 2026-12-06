// Global leaderboard + pair-battle stats API (Vercel serverless function).
// Storage: Vercel Blob (@vercel/blob 0.27.x, public store), one JSON file
// "leaderboard.json" shaped as
//   { v: 3,
//     sprint:        [{tokenHash, nick, cpm, ms, phraseId, keys, corr, acc, platform, date}],
//     sprintPlayers: <distinct devices that ever submitted a sprint result>,
//     sprintSeen:    [<first 12 hex chars of tokenHash>, ...], // devices already counted
//     scores:  [{tokenHash, nick, cpm, platform, date}],   // legacy chat records, frozen
//     players: <distinct devices that ever submitted a chat record>, // legacy, frozen
//     pairs:   { battles: <count>, wins: { "n:<nick lowercase>": {nick, wins} },
//                seen: [<battleId>, ...] } }
// The public leaderboard is the sprint only: one fixed phrase (api/phrases.js),
// the server recomputes the speed from the phrase length and the time.
// Chat records ("scores"/"players") are kept in the blob untouched, under
// their old field names, but are no longer shown and no longer written.
// Unknown top-level fields are carried over unchanged on every write, so a
// newer version can add data without this one erasing it.
// ROLLBACK WARNING: the previous version (before the sprint, b9374f5) does not
// know "sprint"/"sprintPlayers"/"sprintSeen" and rebuilds the blob from the
// fields it knows, so its FIRST write (any chat record or pair report) wipes
// the whole sprint table. Before rolling back, download leaderboard.json from
// the Blob store and keep the copy; to come back, re-upload it.
// Older shapes are migrated on read (and persisted on the next real write):
//   - a bare array of scores;
//   - score entries with a raw "token" field (replaced by tokenHash);
//   - wins keyed by the bare lowercase nick (re-keyed to "n:<nick>");
//   - no "players" counter (initialised as max(stored, scores.length));
//   - no "sprint" list (v2 and older): an empty one.
// Storage backend, first one configured wins:
//   1. Postgres (Supabase), WTF_PG_URL/WTF_PG_KEY/WTF_PG_SECRET — see
//      "shared stores" below and supabase/wtf.sql;
//   2. Upstash Redis, KV_REST_API_URL/KV_REST_API_TOKEN;
//   3. the Blob file (BLOB_READ_WRITE_TOKEN; @vercel/blob 0.27 reads only
//      this variable): last write wins, rate limit per instance only.
// The shared stores keep the same document under key "wtf:board"
// ("wtf:preview:board" on previews), write it with compare-and-set and
// rate-limit POSTs across all instances. Their first run copies the Blob
// table: see seedFromBlob.
// Login is intentionally minimal: nickname + random device token kept in
// the browser. No email, no password, no personal data.
//
// Abuse note: one record per device token is enforced here, but nothing stops
// a client from minting new tokens. Without a trusted client IP we do not try
// to rate-limit in code; configure a Vercel WAF rate-limit rule for
// POST /api/scores (e.g. a few requests per minute per IP) instead.
import { put, list } from "@vercel/blob";
import { createHash } from "node:crypto";
import { PHRASE_TEXT } from "./phrases.js";

// Preview deployments share the Blob store with production, so they keep
// their own file: testing a branch never touches the live leaderboard.
const BLOB_NAME =
  process.env.VERCEL_ENV === "preview" ? "leaderboard-preview.json" : "leaderboard.json";
const MAX_ENTRIES = 200;
const MAX_SEEN = 500; // remembered battle ids, for duplicate protection
const MAX_CPM = 1500; // pair battles (free chat): above this is not human typing
const SPRINT_MAX_CPM = 1200; // sprint: same constant as in index.html
const MIN_CPM = 10;
const MAX_SEEN_DEVICES = 5000; // sprintSeen size (~70 KB of JSON at most)
const MAX_KEYS_PER_CHAR = 20; // sanity cap for the reported keystroke count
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

// Strings only: a number, object or array is not a nickname.
function cleanText(raw, maxLen) {
  if (typeof raw !== "string") return "";
  const s = raw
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
  return typeof raw === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(raw) ? raw : null;
}
function cleanBattleId(raw) {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(raw) ? raw : null;
}
function cleanCpm(raw) {
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n >= MIN_CPM && n <= MAX_CPM ? n : null;
}
function cleanInt(raw, min, max) {
  const n = typeof raw === "number" ? raw : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}
// Phrase length in code points (all phrases are plain letters, so this is
// also the number of characters the player has to type).
const phraseLen = (id) => [...PHRASE_TEXT[id]].length;
function cleanPhraseId(raw) {
  return typeof raw === "string" && hasOwn(PHRASE_TEXT, raw) ? raw : null;
}
// Speed of a sprint, the same formula as the client: the clock starts AT the
// first letter, so a phrase of N letters spans N-1 inter-key gaps.
const sprintCpm = (len, ms) => Math.round((len - 1) / (ms / 60000));
// Best first; on a tie the earlier result keeps the higher place.
const byCpm = (a, b) => b.cpm - a.cpm || String(a.date || "").localeCompare(String(b.date || ""));
const sameNick = (a, b) => a.toLowerCase() === b.toLowerCase();
// "n:" prefix => a key can never be "__proto__", "constructor", etc.
const winKey = (nick) => "n:" + nick.toLowerCase();
const hashToken = (token) =>
  createHash("sha256").update(TOKEN_PEPPER + ":" + token).digest("hex");
// Short device id for the "already counted" set: 48 bits of the peppered hash
// (collisions are negligible for thousands of devices, and it reveals nothing
// beyond the full hash that is already public in the same blob).
const seenId = (tokenHash) => tokenHash.slice(0, 12);

// ---------- storage ----------
function emptyBoard() {
  return {
    v: 3,
    sprint: [], sprintPlayers: 0, sprintSeen: [],
    scores: [], players: 0,
    pairs: { battles: 0, wins: Object.create(null), seen: [] },
  };
}
const str = (v) => (typeof v === "string" ? v : "");
const int0 = (v) => Math.max(0, Math.round(Number(v) || 0));

const KNOWN_FIELDS = new Set(["v", "sprint", "sprintPlayers", "sprintSeen", "scores", "players", "pairs"]);

// Converts any stored shape into the current one. Pure, never throws.
function normalize(data) {
  const board = emptyBoard();
  const raw = Array.isArray(data) ? { scores: data } : data && typeof data === "object" ? data : {};
  // Forward compatibility: fields written by a newer version stay as they are.
  for (const k of Object.keys(raw)) {
    if (!KNOWN_FIELDS.has(k) && k !== "__proto__") board[k] = raw[k];
  }
  if (Number.isInteger(raw.v) && raw.v > board.v) board.v = raw.v;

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

  if (Array.isArray(raw.sprint)) {
    for (const e of raw.sprint) {
      if (!e || typeof e !== "object") continue;
      const cpm = Number(e.cpm);
      if (typeof e.tokenHash !== "string" || typeof e.nick !== "string" || !Number.isFinite(cpm)) continue;
      board.sprint.push({
        tokenHash: e.tokenHash,
        nick: e.nick,
        cpm,
        ms: int0(e.ms),
        phraseId: str(e.phraseId),
        keys: int0(e.keys),
        corr: int0(e.corr),
        acc: int0(e.acc),
        platform: str(e.platform),
        date: typeof e.date === "string" ? e.date : null,
      });
    }
    board.sprint.sort(byCpm);
  }
  // Devices already counted in sprintPlayers. Seeded from the table itself
  // for blobs written before this set existed.
  const seen = new Set(Array.isArray(raw.sprintSeen)
    ? raw.sprintSeen.filter((x) => typeof x === "string" && /^[0-9a-f]{12}$/.test(x)) : []);
  for (const e of board.sprint) seen.add(seenId(e.tokenHash));
  board.sprintSeen = [...seen].slice(-MAX_SEEN_DEVICES);
  board.sprintPlayers = Math.max(Math.round(Number(raw.sprintPlayers) || 0), board.sprint.length);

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
async function blobRead() {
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

async function blobWrite(board) {
  await put(BLOB_NAME, JSON.stringify(board), {
    access: "public",        // 0.27 supports only public stores
    addRandomSuffix: false,
    allowOverwrite: true,    // ignored by 0.27 (overwrite is the default there); required by >=1.0
    contentType: "application/json",
    cacheControlMaxAge: 0,
  });
}

// ---------- shared stores (Postgres or Redis) ----------
// Both keep the same v3 JSON document under one key and offer the same three
// primitives: get -> {doc, rev}, compare-and-set on rev (no lost updates
// between concurrent POSTs), and a per-key hit counter for the rate limit
// shared by all function instances. Keys carry an environment prefix, so
// previews never touch the production table.
const KEY_PREFIX = process.env.VERCEL_ENV === "preview" ? "wtf:preview:" : "wtf:";
const DOC_KEY = KEY_PREFIX + "board";

async function callJson(url, headers, body, what) {
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      cache: "no-store",
    });
  } catch (e) {
    throw new StorageError(what + ": " + (e && e.message));
  }
  let data;
  try { data = await res.json(); } catch { data = undefined; }
  if (!res.ok || data === undefined) throw new StorageError(what + ": HTTP " + res.status);
  return data;
}

// Postgres (Supabase): schema "wtf", reachable only through the RPC
// functions wtf_get / wtf_cas / wtf_hit, which check WTF_PG_SECRET.
// WTF_PG_URL = project URL, WTF_PG_KEY = publishable (anon) key.
const PG_URL = (process.env.WTF_PG_URL || "").replace(/\/+$/, "");
const PG_KEY = process.env.WTF_PG_KEY || "";
const PG_SECRET = process.env.WTF_PG_SECRET || "";
const pgStore = PG_URL && PG_KEY && PG_SECRET && {
  name: "postgres",
  rpc(fn, args) {
    return callJson(PG_URL + "/rest/v1/rpc/" + fn,
      { apikey: PG_KEY, Authorization: "Bearer " + PG_KEY },
      { p_secret: PG_SECRET, ...args }, "postgres");
  },
  async get(key) {
    const r = await this.rpc("wtf_get", { p_key: key });
    return { doc: r && r.doc, rev: Number(r && r.rev) || 0 };
  },
  async cas(key, rev, doc) {
    return Number(await this.rpc("wtf_cas", { p_key: key, p_rev: rev, p_doc: doc })) !== -1;
  },
  async hit(key, ttlSec) {
    return Number(await this.rpc("wtf_hit", { p_key: key, p_ttl: ttlSec })) || 0;
  },
};

// Upstash Redis REST: Vercel Marketplace (KV_REST_API_*) or Upstash console
// (UPSTASH_REDIS_REST_*) variables.
const REDIS_URL = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
const CAS_SCRIPT =
  "local v = redis.call('GET', KEYS[2]) or '0' " +
  "if v ~= ARGV[1] then return -1 end " +
  "redis.call('SET', KEYS[1], ARGV[2]) " +
  "return redis.call('INCR', KEYS[2])";
const redisStore = REDIS_URL && REDIS_TOKEN && {
  name: "redis",
  async cmd(path, body) {
    const d = await callJson(REDIS_URL + path, { Authorization: "Bearer " + REDIS_TOKEN }, body, "redis");
    if (d && d.error) throw new StorageError("redis: " + d.error);
    return d;
  },
  async get(key) {
    const { result } = await this.cmd("", ["MGET", key, key + ":rev"]);
    return { doc: result[0], rev: Number(result[1]) || 0 };
  },
  async cas(key, rev, doc) {
    const { result } = await this.cmd("", ["EVAL", CAS_SCRIPT, "2", key, key + ":rev", String(rev), doc]);
    return Number(result) !== -1;
  },
  async hit(key, ttlSec) {
    const out = await this.cmd("/pipeline", [["INCR", key], ["EXPIRE", key, String(ttlSec)]]);
    if (!Array.isArray(out) || out.some((x) => x && x.error)) throw new StorageError("redis: pipeline failed");
    return Number(out[0].result) || 0;
  },
};

const store = pgStore || redisStore || null; // null: the Blob file below
const storageName = () => (store ? store.name : "blob");

async function storeRead() {
  const { doc, rev } = await store.get(DOC_KEY);
  if (doc == null) return { board: await seedFromBlob(), rev: 0 };
  let data;
  try { data = JSON.parse(doc); } catch { throw new StorageError("board is not valid JSON"); }
  return { board: normalize(data), rev };
}

// First run on a shared store: start from the Blob table, if a Blob store is
// still connected, so switching backends loses nothing. Nothing is written
// until the first real change, which then persists the copy.
async function seedFromBlob() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return emptyBoard();
  return blobRead();
}

// ---------- storage facade ----------
async function readBoard() {
  return store ? (await storeRead()).board : blobRead();
}

// Read-modify-write. fn(board) mutates the board and returns true when it
// changed it. Shared store: retried on a concurrent write; Blob: last write wins.
async function mutateBoard(fn) {
  if (!store) {
    const board = await blobRead();
    if (fn(board)) await blobWrite(board);
    return board;
  }
  let roundTrip = 25;
  for (let attempt = 0; attempt < 15; attempt++) {
    // Lost a race: back off with jitter, scaled to how long one read+write
    // takes, so concurrent writers spread out instead of colliding again.
    if (attempt) await new Promise((r) => setTimeout(r, Math.random() * roundTrip * Math.min(attempt, 8)));
    const t0 = Date.now();
    const { board, rev } = await storeRead();
    if (!fn(board)) return board;
    if (await store.cas(DOC_KEY, rev, JSON.stringify(board))) return board;
    roundTrip = Math.min(1000, Math.max(25, Date.now() - t0));
  }
  throw new StorageError("storage: too much contention");
}

// "scores" keeps its old shape {nick, cpm, platform, date} (+ acc) so cached
// older pages still render the table — it now holds the sprint top only.
function publicView(board) {
  const scores = board.sprint
    .slice()
    .sort(byCpm)
    .slice(0, 50)
    .map((e) => ({ nick: e.nick, cpm: e.cpm, platform: e.platform, date: e.date, acc: e.acc }));
  const pairs = Object.values(board.pairs.wins)
    .filter((w) => w && w.nick && w.wins > 0)
    .sort((a, b) => b.wins - a.wins)
    .slice(0, 20)
    .map((w) => ({ nick: w.nick, wins: w.wins }));
  return {
    scores,
    stats: {
      players: board.sprintPlayers,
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

// A nickname belongs to the device whose row holds it (case-insensitive).
const nickOwner = (board, nick) => board.sprint.find((e) => sameNick(e.nick, nick));

// One best result per device. A worse result still renames the device's row.
function applySprint(board, tokenHash, nick, result) {
  const mine = board.sprint.find((e) => e.tokenHash === tokenHash);
  let changed = false;
  // sprintPlayers counts each device once, even after its row was trimmed out
  // of the top MAX_ENTRIES: the short ids of counted devices are remembered.
  const sid = seenId(tokenHash);
  if (!mine && !board.sprintSeen.includes(sid)) {
    board.sprintSeen.push(sid);
    if (board.sprintSeen.length > MAX_SEEN_DEVICES) board.sprintSeen.splice(0, board.sprintSeen.length - MAX_SEEN_DEVICES);
    board.sprintPlayers += 1;
    changed = true;
  }
  if (mine) {
    if (mine.nick !== nick) { mine.nick = nick; changed = true; }
    if (result.cpm > mine.cpm) {
      Object.assign(mine, result, { date: new Date().toISOString() });
      changed = true;
    }
  } else {
    board.sprint.push({ tokenHash, nick, ...result, date: new Date().toISOString() });
    changed = true;
  }
  if (changed) {
    board.sprint.sort(byCpm);
    board.sprint = board.sprint.slice(0, MAX_ENTRIES);
  }
  const i = board.sprint.findIndex((e) => e.tokenHash === tokenHash);
  return { changed, rank: i >= 0 ? i + 1 : null };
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

    const board = await mutateBoard((b) => applyPair(b, battleId, expected));
    return res.status(200).json(publicView(board));
  }

  // --- Sprint result: {type:"sprint", nick, token, phraseId, ms, keys, corr, platform} ---
  if (body.type === "sprint") {
    const nick = cleanNick(body.nick);
    const token = cleanToken(body.token);
    if (!nick || !token) return res.status(400).json({ error: "bad_identity" });
    const phraseId = cleanPhraseId(body.phraseId);
    if (!phraseId) return res.status(400).json({ error: "bad_phrase" });
    const len = phraseLen(phraseId);
    // Whole milliseconds first, so the stored ms and cpm always agree.
    const ms = typeof body.ms === "number" && Number.isFinite(body.ms) ? Math.round(body.ms) : NaN;
    if (!(ms > 0)) return res.status(400).json({ error: "bad_time" });
    const cpm = sprintCpm(len, ms);
    if (cpm < MIN_CPM || cpm > SPRINT_MAX_CPM) return res.status(400).json({ error: "bad_time" });
    // Every character of the phrase is at least one counted key press, and
    // every correction erased at least one more typed character:
    // keys >= len + corr.
    const keys = cleanInt(body.keys, len, len * MAX_KEYS_PER_CHAR);
    if (keys === null) return res.status(400).json({ error: "bad_keys" });
    const corr = cleanInt(body.corr, 0, keys - len);
    if (corr === null) return res.status(400).json({ error: "bad_keys" });
    const result = {
      cpm, ms, phraseId, keys, corr,
      acc: Math.round((100 * len) / keys), // share of key presses that stayed in the phrase
      platform: cleanPlatform(body.platform),
    };

    const tokenHash = hashToken(token);
    let taken = false;
    let rank = null;
    const board = await mutateBoard((b) => {
      // Nicknames are unique in the sprint table (pair battles are not checked).
      const owner = nickOwner(b, nick);
      taken = Boolean(owner && owner.tokenHash !== tokenHash);
      if (taken) return false;
      const r = applySprint(b, tokenHash, nick, result);
      rank = r.rank;
      return r.changed;
    });
    if (taken) return res.status(409).json({ error: "nick_taken" });
    return res.status(200).json({ ...publicView(board), rank, best: board.sprint[rank - 1]?.cpm ?? null });
  }

  // --- Legacy personal best from the chat {nick, token, cpm, platform} ---
  // Sent by older cached pages. Validated as before and answered with the
  // current table (so those pages keep working and stop retrying), but not
  // stored: free-text chat speeds are not comparable with the sprint, and a
  // read-only answer costs no Blob write.
  const nick = cleanNick(body.nick);
  const token = cleanToken(body.token);
  if (!nick || !token) return res.status(400).json({ error: "bad_identity" });
  const cpm = cleanCpm(body.cpm);
  if (cpm === null) return res.status(400).json({ error: "bad_cpm" });

  const board = await readBoard();
  return res.status(200).json(publicView(board));
}

// ---- Per-IP rate limit (in memory) ----
// The project's WAF is not configured, so POSTs are throttled here.
// State lives in the warm function instance: it does not stop a
// distributed flood, but it stops a single client hammering the API
// and burning the Blob operation quota. Limits leave room for a whole
// school class sharing one IP.
const RL_WINDOW_MS = 60 * 1000;
const RL_MAX_POSTS = 30;          // POSTs per IP per minute
const RL_MAX_KEYS = 5000;         // cap on tracked IPs
const rlHits = new Map();         // ip -> [timestamps]

function clientIp(req) {
  const h = (req && req.headers) || {};
  const real = h["x-real-ip"];
  if (typeof real === "string" && real) return real.trim();
  const fwd = h["x-forwarded-for"];
  if (typeof fwd === "string" && fwd) return fwd.split(",")[0].trim();
  return (req && req.socket && req.socket.remoteAddress) || "unknown";
}

// Returns seconds to wait, or 0 when the request is allowed.
function rateLimited(ip, now = Date.now()) {
  if (!ip || ip === "unknown") return 0; // Vercel always sends x-real-ip
  const from = now - RL_WINDOW_MS;
  const hits = (rlHits.get(ip) || []).filter((t) => t > from);
  if (hits.length >= RL_MAX_POSTS) {
    rlHits.set(ip, hits);
    return Math.max(1, Math.ceil((hits[0] + RL_WINDOW_MS - now) / 1000));
  }
  hits.push(now);
  rlHits.delete(ip);
  rlHits.set(ip, hits);
  if (rlHits.size > RL_MAX_KEYS) {
    for (const [k, v] of rlHits) {
      if (rlHits.size <= RL_MAX_KEYS * 0.8) break;
      if (!v.length || v[v.length - 1] <= from || rlHits.size > RL_MAX_KEYS) rlHits.delete(k);
    }
  }
  return 0;
}

// Shared limit across all function instances: one counter per IP per minute
// in the shared store (in memory only on the Blob fallback). Returns {wait, used}; wait = seconds to wait, 0 when allowed.
async function rateCheck(ip) {
  if (!ip || ip === "unknown") return { wait: 0, used: -1 };
  if (!store) {
    const wait = rateLimited(ip);
    return { wait, used: (rlHits.get(ip) || []).length };
  }
  const now = Date.now();
  const slot = Math.floor(now / RL_WINDOW_MS);
  const key = KEY_PREFIX + "rl:" + createHash("sha256").update(TOKEN_PEPPER + ":ip:" + ip).digest("hex").slice(0, 24) + ":" + slot;
  const used = await store.hit(key, Math.ceil((2 * RL_WINDOW_MS) / 1000));
  if (used > RL_MAX_POSTS) {
    return { wait: Math.max(1, Math.ceil(((slot + 1) * RL_WINDOW_MS - now) / 1000)), used };
  }
  return { wait: 0, used };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!store && !process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(503).json({ error: "storage_not_configured" });
  }
  try {
    if (req.method === "GET") {
      const board = await readBoard();
      res.setHeader("Cache-Control", GET_CACHE);
      return res.status(200).json(publicView(board));
    }
    if (req.method === "POST") {
      const ip = clientIp(req);
      const { wait, used } = await rateCheck(ip);
      res.setHeader("X-RateLimit-Limit", String(RL_MAX_POSTS));
      res.setHeader("X-RateLimit-Remaining", used < 0 ? "-1" : String(Math.max(0, RL_MAX_POSTS - used)));
      res.setHeader("X-Storage", storageName());
      if (wait) {
        res.setHeader("Retry-After", String(wait));
        return res.status(429).json({ error: "rate_limited" });
      }
      return await handlePost(req, res);
    }
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "method_not_allowed" });
  } catch (e) {
    console.error("[api/scores]", e);
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ error: "storage_unavailable" });
  }
}
