// Global leaderboard + pair-battle stats API (Vercel serverless function).
// Storage: Vercel Blob, one JSON file "leaderboard.json" shaped as
//   { scores: [{token, nick, cpm, platform, date}],
//     pairs:  { battles: <count>, wins: { <nickKey>: {nick, wins} },
//               seen: [<battleId>, ...] } }
// The legacy shape (a bare array of scores) is migrated on read.
// Requires a Blob store connected to the project (BLOB_READ_WRITE_TOKEN).
// Login is intentionally minimal: nickname + random device token kept in
// the browser. No email, no password, no personal data.
import { put, list } from "@vercel/blob";

const BLOB_NAME = "leaderboard.json";
const MAX_ENTRIES = 200;
const MAX_SEEN = 500; // remembered battle ids, for duplicate protection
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
function cleanBattleId(raw) {
  const t = String(raw || "");
  return /^[A-Za-z0-9_-]{8,64}$/.test(t) ? t : null;
}
function nickKey(nick) {
  return nick.toLowerCase();
}

function emptyBoard() {
  return { scores: [], pairs: { battles: 0, wins: {}, seen: [] } };
}

async function readBoard() {
  try {
    const { blobs } = await list({ prefix: BLOB_NAME });
    const hit = blobs.find((b) => b.pathname === BLOB_NAME);
    if (!hit) return emptyBoard();
    const res = await fetch(hit.url, { cache: "no-store" });
    if (!res.ok) return emptyBoard();
    const data = await res.json();
    if (Array.isArray(data)) {
      // Legacy shape: bare scores array.
      const board = emptyBoard();
      board.scores = data;
      return board;
    }
    const board = emptyBoard();
    if (data && Array.isArray(data.scores)) board.scores = data.scores;
    if (data && data.pairs && typeof data.pairs === "object") {
      board.pairs.battles = Math.max(0, Math.round(Number(data.pairs.battles) || 0));
      if (data.pairs.wins && typeof data.pairs.wins === "object") board.pairs.wins = data.pairs.wins;
      if (Array.isArray(data.pairs.seen)) board.pairs.seen = data.pairs.seen.slice(-MAX_SEEN);
    }
    return board;
  } catch {
    return emptyBoard();
  }
}

async function writeBoard(board) {
  await put(BLOB_NAME, JSON.stringify(board), {
    access: "public",
    addRandomSuffix: false,
    allowOverwrite: true,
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
      players: board.scores.length,
      battles: board.pairs.battles,
      pairLeader: pairs.length ? pairs[0] : null,
    },
    pairs,
  };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(503).json({ error: "storage_not_configured" });
  }

  if (req.method === "GET") {
    const board = await readBoard();
    return res.status(200).json(publicView(board));
  }

  if (req.method === "POST") {
    let body = req.body;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch { body = {}; }
    }
    body = body || {};

    // --- Pair-battle result report (sent once by the room host) ---
    if (body.type === "pair") {
      const battleId = cleanBattleId(body.battleId);
      const token = cleanToken(body.token);
      const hostNick = cleanNick(body.hostNick);
      const guestNick = cleanNick(body.guestNick);
      const hostMax = Math.round(Number(body.hostMax));
      const guestMax = Math.round(Number(body.guestMax));
      const winnerNick = body.winnerNick == null ? null : cleanNick(body.winnerNick);
      if (!battleId || !token || !hostNick || !guestNick || hostNick === guestNick) {
        return res.status(400).json({ error: "bad_battle" });
      }
      for (const m of [hostMax, guestMax]) {
        if (!Number.isFinite(m) || m < MIN_CPM || m > MAX_CPM) {
          return res.status(400).json({ error: "bad_cpm" });
        }
      }
      // Winner must match the reported maximums (null only on a tie).
      const expected = hostMax === guestMax ? null : hostMax > guestMax ? hostNick : guestNick;
      if (winnerNick !== expected) {
        return res.status(400).json({ error: "bad_winner" });
      }

      const board = await readBoard();
      if (!board.pairs.seen.includes(battleId)) {
        board.pairs.seen.push(battleId);
        board.pairs.seen = board.pairs.seen.slice(-MAX_SEEN);
        board.pairs.battles += 1;
        if (winnerNick) {
          const key = nickKey(winnerNick);
          const cur = board.pairs.wins[key] || { nick: winnerNick, wins: 0 };
          cur.nick = winnerNick;
          cur.wins += 1;
          board.pairs.wins[key] = cur;
        }
        await writeBoard(board);
      }
      return res.status(200).json(publicView(board));
    }

    // --- Personal-best score submit ---
    const nick = cleanNick(body.nick);
    const token = cleanToken(body.token);
    const platform = cleanPlatform(body.platform);
    const cpm = Math.round(Number(body.cpm));
    if (!nick || !token) return res.status(400).json({ error: "bad_identity" });
    if (!Number.isFinite(cpm) || cpm < MIN_CPM || cpm > MAX_CPM) {
      return res.status(400).json({ error: "bad_cpm" });
    }

    const board = await readBoard();
    const now = new Date().toISOString();
    const mine = board.scores.find((e) => e.token === token);
    if (mine) {
      mine.nick = nick;
      if (cpm > mine.cpm) {
        mine.cpm = cpm;
        mine.platform = platform;
        mine.date = now;
      }
    } else {
      board.scores.push({ token, nick, cpm, platform, date: now });
    }
    board.scores.sort((a, b) => b.cpm - a.cpm);
    board.scores = board.scores.slice(0, MAX_ENTRIES);
    await writeBoard(board);
    return res.status(200).json(publicView(board));
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "method_not_allowed" });
}
