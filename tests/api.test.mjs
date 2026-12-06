// Test harness for api/scores.js: the P0 checks (adapted: the public table is
// now the sprint) + the sprint mode checks.
// Run: npm test (tests/run.mjs builds scores.under-test.js with the Blob mock).
import { state, reset } from "./mock-blob.js";
import { createHash } from "node:crypto";

process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_mock";
delete process.env.LB_TOKEN_PEPPER;
const { default: handler } = await import("./scores.under-test.js");
const { PHRASES, PHRASE_TEXT } = await import("./phrases.js");
const PEPPER = "who-types-faster:leaderboard:v1";
const H = (t) => createHash("sha256").update(PEPPER + ":" + t).digest("hex");

function mockRes() {
  const r = { statusCode: 200, headers: {}, body: undefined };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; return r; };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.end = (b) => { r.body = b; return r; };
  return r;
}
const JSON_CT = { "content-type": "application/json" };
async function call(method, body, headers = method === "POST" ? JSON_CT : {}, { throwingBody = false } = {}) {
  const req = { method, headers, query: {} };
  if (throwingBody) Object.defineProperty(req, "body", { get() { throw new SyntaxError("Invalid JSON"); } });
  else req.body = body;
  const res = mockRes();
  try { await handler(req, res); }
  catch (e) { res.statusCode = 500; res.body = { thrown: e.message }; }
  return res;
}
const tok = (s) => (s + "_".repeat(20)).slice(0, 20);
// A valid sprint body that the server turns into exactly `cpm` (phrase en01).
const PID = "en01", PLEN = [...PHRASE_TEXT[PID]].length;
const msFor = (cpm, len = PLEN) => ((len - 1) * 60000) / cpm;
const S = (nick, token, cpm, platform, extra = {}) =>
  ({ type: "sprint", nick, token, phraseId: PID, ms: msFor(Number(cpm)), keys: PLEN, corr: 0, platform, ...extra });
const L = (nick, token, cpm, platform) => ({ nick, token, cpm, platform }); // legacy chat record
const raw = () => state.files.get("leaderboard.json")?.body;
const board = () => JSON.parse(raw() || "null");
const seed = (obj) => state.files.set("leaderboard.json", {
  body: typeof obj === "string" ? obj : JSON.stringify(obj),
  url: "https://mockstore.public.blob.vercel-storage.com/leaderboard.json" });

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  PASS  " + name); }
  else { fail++; console.log("  FAIL  " + name + (detail !== undefined ? "  — " + detail : "")); }
}
async function t(title, fn) { reset(); console.log("\n# " + title); await fn(); }
const origErr = console.error; console.error = () => {}; // silence handler logs

// ---------------- P0.1 storage failures ----------------
await t("P0.1 сбой чтения -> 503, данные не затираются", async () => {
  await call("POST", S("Alice", tok("alice"), 300, "Mac"));
  const before = raw();
  state.listThrowsOnce = true;
  let r = await call("POST", S("Bob", tok("bob"), 200, ""));
  check("list throws -> POST 503 storage_unavailable", r.statusCode === 503 && r.body.error === "storage_unavailable", JSON.stringify(r.body));
  check("list throws -> no put, blob intact", raw() === before && state.ops.put === 1);
  check("error response is no-store", r.headers["cache-control"] === "no-store");
  state.fetchFailOnce = true;
  r = await call("GET");
  check("fetch !ok -> GET 503", r.statusCode === 503 && r.body.error === "storage_unavailable");
  check("GET error is no-store", r.headers["cache-control"] === "no-store");
  state.fetchFailOnce = true;
  r = await call("POST", S("Bob", tok("bob"), 200, ""));
  check("fetch !ok -> POST 503, no put", r.statusCode === 503 && raw() === before);
  seed("{not json");
  r = await call("POST", S("Bob", tok("bob"), 200, ""));
  check("corrupt JSON -> 503, blob not overwritten", r.statusCode === 503 && raw() === "{not json");
  r = await call("GET");
  check("corrupt JSON -> GET 503", r.statusCode === 503);
});
await t("P0.1 первый запуск (блоба нет) -> пустая доска", async () => {
  const r = await call("GET");
  check("GET 200 empty board", r.statusCode === 200 && r.body.scores.length === 0 &&
    r.body.stats.players === 0 && r.body.stats.battles === 0 && r.body.stats.pairLeader === null && r.body.pairs.length === 0,
    JSON.stringify(r.body));
  const p = await call("POST", S("First", tok("first"), 100, ""));
  check("first POST creates blob", p.statusCode === 200 && board().sprint.length === 1);
});
await t("Конфиг: без BLOB_READ_WRITE_TOKEN -> 503 storage_not_configured", async () => {
  const saved = process.env.BLOB_READ_WRITE_TOKEN; delete process.env.BLOB_READ_WRITE_TOKEN;
  const r = await call("GET");
  process.env.BLOB_READ_WRITE_TOKEN = saved;
  check("503 storage_not_configured", r.statusCode === 503 && r.body.error === "storage_not_configured");
});

// ---------------- P0.2 content type / body ----------------
await t("P0.2 Content-Type и битое тело", async () => {
  let r = await call("POST", S("A", tok("a"), 100), { "content-type": "text/plain" });
  check("text/plain -> 415", r.statusCode === 415 && r.body.error === "unsupported_media_type");
  r = await call("POST", S("A", tok("a"), 100), {});
  check("no content-type -> 415", r.statusCode === 415);
  r = await call("POST", "nick=A", { "content-type": "application/x-www-form-urlencoded" });
  check("form-urlencoded -> 415", r.statusCode === 415);
  r = await call("POST", S("A", tok("a"), 100, ""), { "content-type": "Application/JSON; charset=utf-8" });
  check("application/json; charset=utf-8 accepted", r.statusCode === 200, JSON.stringify(r.body));
  reset();
  r = await call("POST", undefined, JSON_CT, { throwingBody: true });
  check("req.body getter throws (Vercel bad JSON) -> 400", r.statusCode === 400 && r.body.error === "bad_json", JSON.stringify(r.body));
  r = await call("POST", "{broken");
  check("string body with bad JSON -> 400", r.statusCode === 400);
  r = await call("POST", JSON.stringify(S("S", tok("s"), 50, "")));
  check("string body with valid JSON accepted", r.statusCode === 200);
  r = await call("POST", [1, 2]);
  check("array body -> 400", r.statusCode === 400);
  r = await call("POST", null);
  check("null body -> 400", r.statusCode === 400);
  r = await call("PUT", {});
  check("PUT -> 405 with Allow", r.statusCode === 405 && r.headers["allow"] === "GET, POST");
});

// ---------------- P0.3 no-op writes ----------------
await t("P0.3 не вызывать put без изменений", async () => {
  await call("POST", S("Alice", tok("alice"), 300, "Mac"));
  const n = state.ops.put;
  await call("POST", S("Alice", tok("alice"), 300, "Mac"));
  check("same result -> no put", state.ops.put === n);
  const r = await call("POST", S("Alice", tok("alice"), 250, "Mac"));
  check("lower result -> no put, still 200", state.ops.put === n && r.statusCode === 200);
  await call("POST", { type: "pair", battleId: "battle-0001", token: tok("h"), hostNick: "Alice", guestNick: "Bob", hostMax: 300, guestMax: 200, winnerNick: "Alice" });
  const m = state.ops.put;
  check("new battle -> put", m === n + 1);
  const r2 = await call("POST", { type: "pair", battleId: "battle-0001", token: tok("h"), hostNick: "Alice", guestNick: "Bob", hostMax: 300, guestMax: 200, winnerNick: "Alice" });
  check("duplicate battleId -> no put, 200, counted once", state.ops.put === m && r2.statusCode === 200 && r2.body.stats.battles === 1 && r2.body.pairs[0].wins === 1);
  await call("GET");
  check("GET never puts", state.ops.put === m);
  // migration alone must not trigger a write
  seed({ v: 3, sprint: [{ tokenHash: H(tok("old")), nick: "Old", cpm: 100, platform: "", date: "2025-01-01" }],
         scores: [{ token: tok("legacy"), nick: "Legacy", cpm: 100, platform: "", date: "2025-01-01" }] });
  const k = state.ops.put;
  await call("POST", S("Old", tok("old"), 90, ""));
  check("migration-only read (no real change) -> no put", state.ops.put === k);
});

// ---------------- P0.4 prototype pollution / case ----------------
await t("P0.4 prototype pollution и регистр ников", async () => {
  for (const [i, nick] of ["__proto__", "constructor", "toString", "hasOwnProperty"].entries()) {
    const r = await call("POST", { type: "pair", battleId: "proto-000" + i, token: tok("h"), hostNick: nick, guestNick: "Victim", hostMax: 500, guestMax: 100, winnerNick: nick });
    check(`winner "${nick}" stored as own key`, r.statusCode === 200 && board().pairs.wins["n:" + nick.toLowerCase()]?.wins === 1, JSON.stringify(r.body));
  }
  const g = await call("GET");
  check("all 4 visible in pairs, wins=1 each", g.body.pairs.length === 4 && g.body.pairs.every((p) => p.wins === 1), JSON.stringify(g.body.pairs));
  check("Object.prototype not polluted", ({}).wins === undefined && typeof ({}).toString === "function");
  check("all stored win keys prefixed n:", Object.keys(board().pairs.wins).every((k) => k.startsWith("n:")));
  let r = await call("POST", { type: "pair", battleId: "selfplay-0001", token: tok("x"), hostNick: "Bob", guestNick: "bob", hostMax: 500, guestMax: 100, winnerNick: "Bob" });
  check("Bob vs bob -> 400 bad_battle", r.statusCode === 400 && r.body.error === "bad_battle");
  r = await call("POST", { type: "pair", battleId: "selfplay-0002", token: tok("x"), hostNick: "Ｂｏｂ", guestNick: "bob", hostMax: 500, guestMax: 100, winnerNick: "Ｂｏｂ" });
  check("fullwidth Ｂｏｂ vs bob -> 400 (NFKC)", r.statusCode === 400 && r.body.error === "bad_battle");
  r = await call("POST", { type: "pair", battleId: "selfplay-0003", token: tok("x"), hostNick: "Bob​", guestNick: "Bob", hostMax: 500, guestMax: 100, winnerNick: "Bob" });
  check("Bob+ZWSP vs Bob -> 400", r.statusCode === 400 && r.body.error === "bad_battle");
  // legacy wins with bare keys and a polluting key in stored JSON
  reset();
  seed('{"scores":[],"pairs":{"battles":3,"wins":{"bob":{"nick":"Bob","wins":2},"__proto__":{"nick":"__proto__","wins":1},"n:eve":{"nick":"Eve","wins":1}},"seen":["a-old-0001"]}}');
  r = await call("POST", { type: "pair", battleId: "new-battle-01", token: tok("h"), hostNick: "bob", guestNick: "Zed", hostMax: 400, guestMax: 100, winnerNick: "bob" });
  const b = board();
  check("legacy 'bob' migrated to 'n:bob' and incremented (case-insensitive)", b.pairs.wins["n:bob"]?.wins === 3 && !("bob" in b.pairs.wins), JSON.stringify(b.pairs.wins));
  check("stored own '__proto__' key migrated to 'n:__proto__'", b.pairs.wins["n:__proto__"]?.wins === 1);
  check("already-prefixed key kept", b.pairs.wins["n:eve"]?.wins === 1);
  check("battles 3 -> 4", b.pairs.battles === 4);
});

// ---------------- P0.5 nick normalization ----------------
await t("P0.5 нормализация ников", async () => {
  const sub = async (nick, i) => (await call("POST", S(nick, tok("n" + i), 100 + i, "")));
  let r = await sub("O'Brien", 1);
  check("apostrophe kept: O'Brien", r.body.scores.some((s) => s.nick === "O'Brien"));
  r = await sub("<b>x</b>&\"`\\", 2);
  check("< > & \" ` \\ stripped", r.body.scores.some((s) => s.nick === "bx/b"), JSON.stringify(r.body.scores.map((s) => s.nick)));
  r = await sub("‮evilRTL‍⁦x\u0007", 3);
  check("bidi / zero-width / control removed", r.body.scores.some((s) => s.nick === "evilRTLx"));
  r = await sub("ｆｕｌｌ　ｗｉｄｔｈ", 4);
  check("NFKC: fullwidth -> ascii, ideographic space -> space", r.body.scores.some((s) => s.nick === "full width"));
  r = await sub("​​​", 5);
  check("only invisible chars -> 400 bad_identity", r.statusCode === 400 && r.body.error === "bad_identity");
  r = await sub("Ünïcødé Тест 名前", 6);
  check("unicode letters kept", r.body.scores.some((s) => s.nick === "Ünïcødé Тест 名前"));
  r = await sub("😀".repeat(30), 7);
  const e = r.body.scores.find((s) => s.nick.startsWith("😀"));
  check("cut by code points (20 emoji, no broken surrogate)", e && [...e.nick].length === 20 && e.nick.length === 40);
  r = await call("POST", S("Plat", tok("plat"), 99, "Win‮<script>dows"));
  check("platform cleaned too", r.body.scores.find((s) => s.nick === "Plat").platform === "Winscriptdows");
});

// ---------------- P0.6 players counter ----------------
await t("P0.6 счётчик players не зависит от обрезки до 200", async () => {
  for (let i = 0; i < 205; i++) await call("POST", S("P" + i, tok("p" + i), 1000 - i, ""));
  let g = await call("GET");
  check("sprint trimmed to 200, players = 205", board().sprint.length === 200 && g.body.stats.players === 205, `${board().sprint.length} / ${g.body.stats.players}`);
  await call("POST", S("P0", tok("p0"), 1000, ""));
  g = await call("GET");
  check("resubmit from known device does not bump players", g.body.stats.players === 205);
  await call("POST", S("Slow", tok("slow"), 10, "")); // trimmed immediately
  g = await call("GET");
  check("new device trimmed out still counted (206)", g.body.stats.players === 206 && !g.body.scores.some((s) => s.nick === "Slow"));
  reset();
  const two = [{ tokenHash: H(tok("a")), nick: "A", cpm: 100 }, { tokenHash: H(tok("b")), nick: "B", cpm: 90 }];
  seed({ v: 3, sprint: two, sprintPlayers: 10, pairs: { battles: 0, wins: {}, seen: [] } });
  g = await call("GET");
  check("migration: stored sprintPlayers 10 > 2 entries -> 10", g.body.stats.players === 10);
  seed({ v: 3, sprint: two, sprintPlayers: 1 });
  g = await call("GET");
  check("migration: max(1, sprint.length=2) -> 2", g.body.stats.players === 2);
});

// ---------------- P0.7 token hashing ----------------
await t("P0.7 хэширование токенов", async () => {
  await call("POST", S("Champ", tok("secret"), 900, "Mac"));
  let b = board();
  check("stored tokenHash = sha256(pepper:token)", b.sprint[0].tokenHash === H(tok("secret")));
  check("raw token absent from blob", !raw().includes(tok("secret")) && !("token" in b.sprint[0]));
  const g = await call("GET");
  check("GET exposes neither token nor hash", !JSON.stringify(g.body).includes(tok("secret")) && !JSON.stringify(g.body).includes(H(tok("secret"))) &&
    Object.keys(g.body.scores[0]).sort().join() === "acc,cpm,date,nick,platform");
  // legacy token entries
  reset();
  seed({ scores: [{ token: tok("legacy"), nick: "Legacy", cpm: 500, platform: "Linux", date: "2025-05-05T00:00:00.000Z" },
                  { token: tok("other"), nick: "Other", cpm: 400, platform: "", date: "2025-05-05T00:00:00.000Z" }],
         pairs: { battles: 0, wins: {}, seen: [] } });
  await call("POST", S("Legacy2", tok("legacy"), 600, "Linux"));
  b = board();
  check("legacy chat entries kept (not touched by a sprint)", b.scores.length === 2 && b.scores.find((s) => s.nick === "Legacy")?.cpm === 500);
  check("sprint row created next to them", b.sprint.length === 1 && b.sprint[0].nick === "Legacy2" && b.sprint[0].cpm === 600);
  check("all legacy entries migrated token -> tokenHash", b.scores.every((s) => !("token" in s) && /^[0-9a-f]{64}$/.test(s.tokenHash)) && b.scores[0].tokenHash === H(tok("legacy")));
  check("no raw token left in blob", !raw().includes(tok("legacy")) && !raw().includes(tok("other")));
  check("format version v:3 written", b.v === 3);
});

// ---------------- P0.8 cache headers ----------------
await t("P0.8 Cache-Control", async () => {
  let r = await call("GET");
  check("GET -> public, s-maxage=15, stale-while-revalidate=60", r.headers["cache-control"] === "public, s-maxage=15, stale-while-revalidate=60");
  r = await call("POST", S("A", tok("a"), 100, ""));
  check("POST 200 -> no-store", r.headers["cache-control"] === "no-store");
  r = await call("POST", S("", tok("a"), 100));
  check("POST 400 -> no-store", r.headers["cache-control"] === "no-store");
});

// ---------------- Regression: main scenario ----------------
await t("Регрессия основного сценария", async () => {
  let r = await call("POST", S("Alice", tok("alice"), 300, "Mac"));
  check("record created", r.statusCode === 200 && r.body.scores[0].nick === "Alice" && r.body.scores[0].cpm === 300 && r.body.stats.players === 1);
  check("response shape", Array.isArray(r.body.scores) && Array.isArray(r.body.pairs) && "pairLeader" in r.body.stats &&
    Object.keys(r.body.stats).sort().join() === "battles,pairLeader,players");
  const d1 = r.body.scores[0].date;
  await new Promise((x) => setTimeout(x, 5));
  r = await call("POST", S("Alice", tok("alice"), 350, "Windows"));
  check("record improved (cpm, platform, date)", r.body.scores[0].cpm === 350 && r.body.scores[0].platform === "Windows" && r.body.scores[0].date !== d1);
  r = await call("POST", S("Alicia", tok("alice"), 100, "Linux"));
  check("rename with same token keeps best, one row", r.body.scores.length === 1 && r.body.scores[0].nick === "Alicia" && r.body.scores[0].cpm === 350 && r.body.scores[0].platform === "Windows");
  await call("POST", S("Bob", tok("bob"), 400, ""));
  r = await call("GET");
  check("ordering by cpm desc", r.body.scores.map((s) => s.nick).join() === "Bob,Alicia" && r.body.stats.players === 2);
  r = await call("POST", { type: "pair", battleId: "battle-aaaa1", token: tok("alice"), hostNick: "Alicia", guestNick: "Bob", hostMax: 320, guestMax: 410, winnerNick: "Bob" });
  check("pair battle: guest wins", r.statusCode === 200 && r.body.stats.battles === 1 && r.body.stats.pairLeader?.nick === "Bob" && r.body.stats.pairLeader.wins === 1);
  r = await call("POST", { type: "pair", battleId: "battle-aaaa1", token: tok("alice"), hostNick: "Alicia", guestNick: "Bob", hostMax: 320, guestMax: 410, winnerNick: "Bob" });
  check("duplicate battleId ignored", r.body.stats.battles === 1 && r.body.pairs[0].wins === 1);
  r = await call("POST", { type: "pair", battleId: "battle-tie01", token: tok("alice"), hostNick: "Alicia", guestNick: "Bob", hostMax: 300, guestMax: 300, winnerNick: null });
  check("tie counted as battle, no win", r.statusCode === 200 && r.body.stats.battles === 2 && r.body.pairs.length === 1 && r.body.pairs[0].wins === 1);
  r = await call("POST", { type: "pair", battleId: "battle-tie02", token: tok("alice"), hostNick: "Alicia", guestNick: "Bob", hostMax: 300, guestMax: 300, winnerNick: "Bob" });
  check("tie with a winner -> 400 bad_winner", r.statusCode === 400 && r.body.error === "bad_winner");
  r = await call("POST", { type: "pair", battleId: "battle-bad01", token: tok("alice"), hostNick: "Alicia", guestNick: "Bob", hostMax: 500, guestMax: 300, winnerNick: "Bob" });
  check("wrong winner -> 400 bad_winner", r.statusCode === 400 && r.body.error === "bad_winner");
  r = await call("POST", { type: "pair", battleId: "battle-case1", token: tok("alice"), hostNick: "Alicia", guestNick: "Bob", hostMax: 500, guestMax: 300, winnerNick: "alicia" });
  check("winner case-insensitive, stored under canonical host nick", r.statusCode === 200 && r.body.pairs.find((p) => p.nick === "Alicia")?.wins === 1);
  r = await call("POST", { type: "pair", battleId: "short", token: tok("a"), hostNick: "A", guestNick: "B", hostMax: 100, guestMax: 50, winnerNick: "A" });
  check("bad battleId -> 400 bad_battle", r.statusCode === 400 && r.body.error === "bad_battle");
  r = await call("POST", { type: "pair", battleId: "battle-cpm01", token: tok("a"), hostNick: "A", guestNick: "B", hostMax: 5000, guestMax: 50, winnerNick: "A" });
  check("pair cpm out of range -> 400 bad_cpm", r.statusCode === 400 && r.body.error === "bad_cpm");
  r = await call("POST", S("X", "short", 100));
  check("bad token -> 400 bad_identity", r.statusCode === 400 && r.body.error === "bad_identity");
  r = await call("POST", S("X", tok("x"), 1501));
  check("sprint cpm > 1500 -> 400 bad_time", r.statusCode === 400 && r.body.error === "bad_time");
  r = await call("POST", S("X", tok("x"), 100, "", { ms: "abc" }));
  check("sprint ms NaN -> 400 bad_time", r.statusCode === 400 && r.body.error === "bad_time");
  r = await call("POST", L("X", "short", 100));
  check("legacy: bad token -> 400 bad_identity", r.statusCode === 400 && r.body.error === "bad_identity");
  r = await call("POST", L("X", tok("x"), 1501));
  check("legacy: cpm > 1500 -> 400 bad_cpm", r.statusCode === 400 && r.body.error === "bad_cpm");
  r = await call("POST", L("X", tok("x"), "abc"));
  check("legacy: cpm NaN -> 400 bad_cpm", r.statusCode === 400 && r.body.error === "bad_cpm");
  check("put options unchanged (public, no random suffix)", state.lastPutOptions.access === "public" && state.lastPutOptions.addRandomSuffix === false);
});

// ---------------- Migration of legacy formats ----------------
await t("Миграция: bare array", async () => {
  seed([{ token: tok("a"), nick: "A", cpm: 300, platform: "Mac", date: "2025-01-01T00:00:00.000Z" },
        { token: tok("b"), nick: "B", cpm: 200, platform: "", date: "2025-01-02T00:00:00.000Z" },
        null, { nick: 5, cpm: "x" }]);
  let g = await call("GET");
  check("GET reads legacy array: chat records are not public, sprint table empty", g.statusCode === 200 && g.body.scores.length === 0 && g.body.stats.players === 0 && g.body.stats.battles === 0, JSON.stringify(g.body));
  await call("POST", S("C", tok("c"), 250, ""));
  const b = board();
  check("written as v3 object: legacy kept (hashed), sprint added", !Array.isArray(b) && b.v === 3 && b.players === 2 && b.scores.length === 2 &&
    b.scores.every((s) => s.tokenHash && !("token" in s)) && b.sprint.length === 1 && b.sprintPlayers === 1 && b.pairs.battles === 0, JSON.stringify(b));
  await call("POST", S("A", tok("a"), 310, "Mac"));
  g = await call("GET");
  check("legacy device plays the sprint: one sprint row each, legacy untouched", g.body.scores.length === 2 && g.body.scores[0].nick === "A" && g.body.scores[0].cpm === 310 &&
    board().scores.find((s) => s.nick === "A").cpm === 300);
});
await t("Миграция: объект с token и wins по нику", async () => {
  seed({ scores: [{ token: tok("a"), nick: "Ann", cpm: 300, platform: "Mac", date: "2025-01-01T00:00:00.000Z" }],
         pairs: { battles: 5, wins: { ann: { nick: "Ann", wins: 3 }, zed: { nick: "Zed", wins: 1 } }, seen: ["old-battle-1"] } });
  let g = await call("GET");
  check("GET: pairs and stats from legacy object", g.body.stats.battles === 5 && g.body.stats.pairLeader?.nick === "Ann" && g.body.stats.pairLeader.wins === 3 && g.body.pairs.length === 2);
  let r = await call("POST", { type: "pair", battleId: "old-battle-1", token: tok("a"), hostNick: "Ann", guestNick: "Zed", hostMax: 300, guestMax: 100, winnerNick: "Ann" });
  check("legacy seen ids still deduplicated (no put)", r.body.stats.battles === 5 && state.ops.put === 0);
  r = await call("POST", { type: "pair", battleId: "new-battle-2", token: tok("a"), hostNick: "ANN", guestNick: "Zed", hostMax: 300, guestMax: 100, winnerNick: "ANN" });
  const b = board();
  check("wins re-keyed and merged case-insensitively", b.pairs.wins["n:ann"]?.wins === 4 && b.pairs.wins["n:zed"]?.wins === 1 && Object.keys(b.pairs.wins).length === 2, JSON.stringify(b.pairs.wins));
  check("tokens hashed after first write", b.scores[0].tokenHash === H(tok("a")) && !("token" in b.scores[0]));
  check("players initialised (legacy counter kept)", b.players === 1 && b.sprintPlayers === 0);
});

// ======================= SPRINT MODE =======================
await t("SPRINT валидный результат: скорость считает сервер", async () => {
  const text = PHRASE_TEXT.en05, len = [...text].length;
  const r = await call("POST", { type: "sprint", nick: "Neo", token: tok("neo"), phraseId: "en05", ms: 12345.6, keys: len + 4, corr: 2, cpm: 1400, platform: "Mac" });
  const want = Math.round((len - 1) / (12346 / 60000));   // ms rounded first
  check("200 + server cpm from phrase length (client cpm ignored)", r.statusCode === 200 && r.body.scores[0].cpm === want && want !== 1400, JSON.stringify(r.body.scores[0]));
  check("acc = round(100*len/keys) in public row", r.body.scores[0].acc === Math.round(100 * len / (len + 4)));
  check("rank 1 and best returned", r.body.rank === 1 && r.body.best === want);
  check("players = 1 sprint device", r.body.stats.players === 1);
  const e = board().sprint[0];
  check("stored: hash, phraseId, rounded ms, keys, corr, platform, date", e.tokenHash === H(tok("neo")) && e.phraseId === "en05" && e.ms === 12346 &&
    e.keys === len + 4 && e.corr === 2 && e.platform === "Mac" && typeof e.date === "string", JSON.stringify(e));
  check("public row exposes only nick,cpm,platform,date,acc", Object.keys(r.body.scores[0]).sort().join() === "acc,cpm,date,nick,platform" &&
    !JSON.stringify(r.body).includes(H(tok("neo"))) && !JSON.stringify(r.body).includes("en05"));
  for (const id of ["uk07", "ru19"]) {
    const l = [...PHRASE_TEXT[id]].length;
    const q = await call("POST", { type: "sprint", nick: "L" + id, token: tok(id), phraseId: id, ms: 20000, keys: l, corr: 0, platform: "" });
    check(`${id}: cpm by its own length (${l})`, q.statusCode === 200 && q.body.scores.find((x) => x.nick === "L" + id)?.cpm === Math.round((l - 1) / (20000 / 60000)) &&
      q.body.scores.find((x) => x.nick === "L" + id).acc === 100);
  }
});
await t("SPRINT улучшение, ухудшение, переименование", async () => {
  await call("POST", S("Ann", tok("ann"), 300, "Mac"));
  let n = state.ops.put;
  let r = await call("POST", S("Ann", tok("ann"), 250, "Mac"));
  check("slower -> 200, no put, rank + best=300", r.statusCode === 200 && state.ops.put === n && r.body.rank === 1 && r.body.best === 300);
  r = await call("POST", S("Ann", tok("ann"), 300, "Mac"));
  check("equal -> no put", state.ops.put === n);
  const d1 = board().sprint[0].date;
  await new Promise((x) => setTimeout(x, 5));
  r = await call("POST", { ...S("Ann", tok("ann"), 420, "Windows"), phraseId: "en01", keys: PLEN + 2, corr: 1 });
  const e = board().sprint[0];
  check("faster -> put, cpm/ms/keys/corr/platform/date replaced", state.ops.put === n + 1 && e.cpm === 420 && e.keys === PLEN + 2 && e.corr === 1 &&
    e.platform === "Windows" && e.date !== d1 && r.body.best === 420, JSON.stringify(e));
  n = state.ops.put;
  r = await call("POST", S("Anna", tok("ann"), 100, "Linux"));
  check("rename with a worse result -> one row, new nick, best kept", state.ops.put === n + 1 && r.body.scores.length === 1 &&
    r.body.scores[0].nick === "Anna" && r.body.scores[0].cpm === 420 && r.body.scores[0].platform === "Windows");
  await call("POST", S("Bob", tok("bob"), 500, ""));
  r = await call("POST", S("Anna", tok("ann"), 100, ""));
  check("rank follows the table (Bob 500 above Anna 420)", r.body.rank === 2 && r.body.scores.map((x) => x.nick).join() === "Bob,Anna" && r.body.stats.players === 2);
  await call("POST", S("Cid", tok("cid"), 420, ""));
  r = await call("GET");
  check("tie: earlier result ranks higher", r.body.scores.map((x) => x.nick).join() === "Bob,Anna,Cid");
});
await t("SPRINT неверный phraseId", async () => {
  for (const id of ["xx99", "en99", "__proto__", "constructor", "toString", "", 5, null, undefined, ["en01"]]) {
    const r = await call("POST", { ...S("Eve", tok("eve"), 300, ""), phraseId: id });
    check(`phraseId ${JSON.stringify(id)} -> 400 bad_phrase`, r.statusCode === 400 && r.body.error === "bad_phrase", JSON.stringify(r.body));
  }
  check("rejected before any storage access", state.ops.list === 0 && state.ops.put === 0);
});
await t("SPRINT время вне диапазона", async () => {
  const cases = [["cpm 1501", msFor(1501)], ["cpm 9", msFor(9)], ["ms 0", 0], ["ms -5000", -5000], ["ms null", null],
                 ["ms string", "5000"], ["ms missing", undefined], ["ms 1", 1]];
  for (const [name, ms] of cases) {
    const r = await call("POST", { ...S("Eve", tok("eve"), 300, ""), ms });
    check(`${name} -> 400 bad_time`, r.statusCode === 400 && r.body.error === "bad_time", JSON.stringify(r.body));
  }
  let r = await call("POST", { ...S("Edge", tok("edge1"), 300, ""), ms: msFor(1200) });
  check("cpm exactly 1200 (SPRINT_MAX_CPM) accepted", r.statusCode === 200 && r.body.scores[0].cpm === 1200);
  r = await call("POST", { ...S("Edge2", tok("edge2"), 300, ""), ms: msFor(1201) });
  check("cpm 1201 -> 400 bad_time", r.statusCode === 400 && r.body.error === "bad_time");
  r = await call("POST", { ...S("Edge3", tok("edge3"), 300, ""), ms: msFor(1500) });
  check("cpm 1500 (old cap) -> 400 bad_time", r.statusCode === 400 && r.body.error === "bad_time");
  r = await call("POST", { ...S("Slow", tok("edge2"), 300, ""), ms: msFor(10) });
  check("cpm exactly 10 accepted", r.statusCode === 200 && r.body.scores.some((x) => x.nick === "Slow" && x.cpm === 10));
});
await t("SPRINT keys / corr", async () => {
  const bad = [["keys = len-1", { keys: PLEN - 1 }], ["keys 0", { keys: 0 }], ["keys missing", { keys: undefined }], ["keys string", { keys: String(PLEN) }],
               ["keys float", { keys: PLEN + 0.5 }], ["keys > 20*len", { keys: PLEN * 20 + 1 }], ["corr -1", { corr: -1 }],
               ["corr float", { corr: 1.5 }], ["corr > keys", { keys: PLEN, corr: PLEN + 1 }], ["corr missing", { corr: undefined }]];
  for (const [name, extra] of bad) {
    const r = await call("POST", { ...S("Kay", tok("kay"), 300, ""), ...extra });
    check(`${name} -> 400 bad_keys`, r.statusCode === 400 && r.body.error === "bad_keys", JSON.stringify(r.body));
  }
  check("nothing stored", state.ops.put === 0);
  const r = await call("POST", { ...S("Kay", tok("kay"), 300, ""), keys: PLEN + 6, corr: 3 });
  check("keys = len+6, corr 3 -> 200, acc " + Math.round(100 * PLEN / (PLEN + 6)), r.statusCode === 200 && r.body.scores[0].acc === Math.round(100 * PLEN / (PLEN + 6)));
  const r2 = await call("POST", { ...S("Bad", "short", 300, "") });
  check("bad token -> 400 bad_identity", r2.statusCode === 400 && r2.body.error === "bad_identity");
  const r3 = await call("POST", { ...S("​", tok("inv"), 300, "") });
  check("invisible nick -> 400 bad_identity", r3.statusCode === 400 && r3.body.error === "bad_identity");
});
await t("LEGACY POST из чата: 200, в топ не попадает, не пишет", async () => {
  let r = await call("POST", L("Old", tok("old"), 900, "Mac"));
  check("empty store: 200 + empty table, nothing created", r.statusCode === 200 && r.body.scores.length === 0 && state.ops.put === 0 && raw() === undefined, JSON.stringify(r.body));
  await call("POST", S("Neo", tok("neo"), 300, ""));
  const before = raw(), n = state.ops.put;
  r = await call("POST", L("Old", tok("old"), 900, "Mac"));
  check("200 with the current sprint table", r.statusCode === 200 && r.body.scores.length === 1 && r.body.scores[0].nick === "Neo" && r.body.stats.players === 1);
  check("no put, blob byte-identical", state.ops.put === n && raw() === before);
  r = await call("POST", L("Neo", tok("neo"), 1400, "Mac"));
  check("legacy record from a sprint device does not change its sprint row", r.body.scores[0].cpm === 300 && raw() === before);
  r = await call("POST", { type: "unknown", nick: "Zed", token: tok("zed"), cpm: 500 });
  check("unknown type is treated as legacy (200, no write)", r.statusCode === 200 && raw() === before);
});
await t("Миграция реального v2-блоба", async () => {
  const v2 = { v: 2,
    scores: [{ tokenHash: H(tok("a")), nick: "ChatKing", cpm: 1100, platform: "Mac", date: "2026-12-01T10:00:00.000Z" },
             { tokenHash: H(tok("b")), nick: "ChatTwo", cpm: 700, platform: "", date: "2026-12-02T10:00:00.000Z" }],
    players: 57,
    pairs: { battles: 12, wins: { "n:neo": { nick: "Neo", wins: 7 } }, seen: ["room-aaaa-1", "room-aaaa-2"] } };
  seed(v2);
  let g = await call("GET");
  check("GET: chat records hidden, sprint empty, players 0", g.statusCode === 200 && g.body.scores.length === 0 && g.body.stats.players === 0);
  check("GET: pair stats preserved", g.body.stats.battles === 12 && g.body.stats.pairLeader?.nick === "Neo" && g.body.pairs[0].wins === 7);
  check("GET does not write", state.ops.put === 0);
  await call("POST", S("Racer", tok("a"), 640, "iPhone"));
  const b = board();
  check("first sprint write -> v3 with legacy scores/players/pairs intact", b.v === 3 && JSON.stringify(b.scores) === JSON.stringify(v2.scores) &&
    b.players === 57 && b.pairs.battles === 12 && b.pairs.wins["n:neo"].wins === 7 && JSON.stringify(b.pairs.seen) === JSON.stringify(v2.pairs.seen), JSON.stringify(b));
  check("sprint list + counter added", b.sprint.length === 1 && b.sprint[0].nick === "Racer" && b.sprintPlayers === 1);
  g = await call("GET");
  check("public table = sprint only", g.body.scores.map((x) => x.nick).join() === "Racer" && g.body.stats.players === 1);
  seed({ v: 3, sprint: [null, { nick: "NoHash", cpm: 5 }, { tokenHash: "h", nick: "Ok", cpm: "300", acc: "97" }, { tokenHash: "h2", nick: 7, cpm: 1 }], sprintPlayers: "x" });
  g = await call("GET");
  check("malformed sprint rows dropped, numbers coerced", g.statusCode === 200 && g.body.scores.length === 1 && g.body.scores[0].cpm === 300 && g.body.scores[0].acc === 97 && g.body.stats.players === 1, JSON.stringify(g.body));
});
await t("Пары без регресса рядом со спринтом", async () => {
  await call("POST", S("Alice", tok("alice"), 300, ""));
  const sprintBefore = JSON.stringify(board().sprint);
  let r = await call("POST", { type: "pair", battleId: "battle-sp-01", token: tok("alice"), hostNick: "Alice", guestNick: "Bob", hostMax: 300, guestMax: 200, winnerNick: "Alice" });
  check("pair counted, leader Alice", r.statusCode === 200 && r.body.stats.battles === 1 && r.body.stats.pairLeader?.nick === "Alice");
  check("sprint list untouched by a pair report", JSON.stringify(board().sprint) === sprintBefore);
  r = await call("POST", { type: "pair", battleId: "battle-sp-01", token: tok("alice"), hostNick: "Alice", guestNick: "Bob", hostMax: 300, guestMax: 200, winnerNick: "Alice" });
  check("duplicate pair ignored", r.body.stats.battles === 1);
  await call("POST", S("Bob", tok("bob"), 350, ""));
  check("sprint does not touch pairs", board().pairs.battles === 1 && board().pairs.wins["n:alice"].wins === 1);
  r = await call("POST", { type: "pair", battleId: "battle-sp-02", token: tok("a"), hostNick: "A", guestNick: "B", hostMax: 100, guestMax: 50, winnerNick: "B" });
  check("pair wrong winner still 400", r.statusCode === 400 && r.body.error === "bad_winner");
});
await t("SPRINT лимит 200 и топ-50 в ответе", async () => {
  for (let i = 0; i < 203; i++) await call("POST", S("R" + i, tok("r" + i), 1200 - i, ""));
  const g = await call("GET");
  check("blob keeps 200, public 50, players 203", board().sprint.length === 200 && g.body.scores.length === 50 && g.body.stats.players === 203);
  const r = await call("POST", S("Tail", tok("tail"), 11, ""));
  check("trimmed new device: rank null, still counted", r.statusCode === 200 && r.body.rank === null && r.body.stats.players === 204);
  check("phrase list sizes 30-40 per language", ["en", "uk", "ru"].every((l) => { const n = Object.keys(PHRASES[l]).length; return n >= 30 && n <= 40; }));
});

// ======================= QA round 2 =======================
await t("QA2 keys >= len + corr", async () => {
  let r = await call("POST", S("K1", tok("k1"), 300, "", { keys: PLEN + 3, corr: 3 }));
  check("keys = len+3, corr 3 -> 200", r.statusCode === 200);
  r = await call("POST", S("K2", tok("k2"), 300, "", { keys: PLEN + 3, corr: 4 }));
  check("keys = len+3, corr 4 -> 400 bad_keys", r.statusCode === 400 && r.body.error === "bad_keys");
  r = await call("POST", S("K3", tok("k3"), 300, "", { keys: PLEN, corr: 1 }));
  check("keys = len, corr 1 -> 400 bad_keys", r.statusCode === 400 && r.body.error === "bad_keys");
});
await t("QA2 уникальные ники (409 nick_taken)", async () => {
  await call("POST", S("Zed", tok("zed1"), 300, ""));
  let n = state.ops.put;
  let r = await call("POST", S("zed", tok("zed2"), 500, ""));
  check("same nick other case, other device -> 409 nick_taken, no write", r.statusCode === 409 && r.body.error === "nick_taken" && state.ops.put === n);
  r = await call("POST", S("Ｚｅｄ", tok("zed3"), 500, ""));
  check("fullwidth (NFKC) Zed -> 409", r.statusCode === 409);
  r = await call("POST", S(" ZED ", tok("zed4"), 500, ""));
  check("spaces + caps -> 409", r.statusCode === 409);
  r = await call("POST", S("Zed2", tok("zed2"), 500, ""));
  check("other device with a free nick -> 200", r.statusCode === 200 && r.body.rank === 1);
  r = await call("POST", S("ZED", tok("zed1"), 200, ""));
  check("own device: case change of its own nick -> 200 renamed", r.statusCode === 200 && board().sprint.find((e) => e.tokenHash === H(tok("zed1"))).nick === "ZED");
  r = await call("POST", S("Free", tok("zed1"), 200, ""));
  check("own device renames to a free nick -> 200", r.statusCode === 200 && board().sprint.find((e) => e.tokenHash === H(tok("zed1"))).nick === "Free");
  r = await call("POST", S("Zed2", tok("zed1"), 200, ""));
  check("own device renames to a taken nick -> 409, row keeps old nick", r.statusCode === 409 && board().sprint.find((e) => e.tokenHash === H(tok("zed1"))).nick === "Free");
  r = await call("POST", S("zed", tok("zed9"), 200, ""));
  check("nick released by the rename is free again", r.statusCode === 200);
  r = await call("POST", { type: "pair", battleId: "battle-nick-1", token: tok("other"), hostNick: "Zed2", guestNick: "Free", hostMax: 300, guestMax: 200, winnerNick: "Zed2" });
  check("pair battle with taken nicks from another token -> 200 (not checked)", r.statusCode === 200 && r.body.stats.battles === 1);
});
await t("QA2 только строки в nick/token", async () => {
  for (const [name, o] of [["nick {}", { nick: {} }], ["nick ['Zed']", { nick: ["Zed"] }], ["nick 123", { nick: 123 }], ["token [tok]", { token: [tok("arr")] }], ["token 1e20", { token: 1e20 }]]) {
    const r = await call("POST", { ...S("Ok", tok("okk"), 300, ""), ...o });
    check(name + " -> 400 bad_identity", r.statusCode === 400 && r.body.error === "bad_identity", JSON.stringify(r.body));
  }
  const r = await call("POST", { ...S("Ok", tok("okk"), 300, ""), platform: { a: 1 } });
  check("platform object -> stored as empty string", r.statusCode === 200 && board().sprint[0].platform === "");
});
await t("QA2 ms округляется до cpm", async () => {
  let bad = 0;
  for (let i = 0; i < 180; i++) {
    const ms = 4000 + Math.random() * 30000;
    const r = await call("POST", S("M" + i, tok("m" + i), 300, "", { ms }));
    const e = board().sprint.find((x) => x.tokenHash === H(tok("m" + i)));
    if (r.statusCode !== 200 || !e || !Number.isInteger(e.ms) || e.cpm !== Math.round((PLEN - 1) / (e.ms / 60000))) bad++;
  }
  check("stored ms is integer and stored cpm = f(stored ms) (180 random ms)", bad === 0, bad);
});
await t("QA2 sprintPlayers не пересчитывает обрезанные устройства", async () => {
  for (let i = 0; i < 200; i++) await call("POST", S("T" + i, tok("t" + i), 1000 - i, ""));
  await call("POST", S("Late", tok("late"), 20, ""));
  const p1 = board().sprintPlayers;
  await call("POST", S("Late", tok("late"), 21, ""));
  await call("POST", S("Late", tok("late"), 22, ""));
  check("device trimmed out of the top 200 counted once (201 -> 201)", p1 === 201 && board().sprintPlayers === 201, p1 + " -> " + board().sprintPlayers);
  check("sprintSeen holds 12-hex ids, one per device", board().sprintSeen.length === 201 && board().sprintSeen.every((x) => /^[0-9a-f]{12}$/.test(x)));
  await call("POST", S("Late", tok("late"), 23, ""));
  check("repeat from a trimmed device: no growth", board().sprintPlayers === 201);
  seed({ v: 3, sprint: [{ tokenHash: H(tok("q1")), nick: "Q1", cpm: 300 }], sprintPlayers: 7 });
  await call("POST", S("Q1", tok("q1"), 310, ""));
  check("old blob without sprintSeen: seeded from the table, counter kept", board().sprintPlayers === 7 && board().sprintSeen.length === 1);
  await call("POST", S("Q2", tok("q2"), 310, ""));
  check("new device after migration -> +1", board().sprintPlayers === 8);
});
await t("QA2 forward-compat: неизвестные поля блоба сохраняются", async () => {
  seed({ v: 4, sprint: [], sprintPlayers: 0, scores: [], players: 0, pairs: { battles: 0, wins: {}, seen: [] },
         futureField: { a: [1, 2] }, ladder: [{ x: 1 }] });
  await call("POST", S("Fut", tok("fut"), 300, ""));
  const b = board();
  check("unknown top-level fields kept as is", JSON.stringify(b.futureField) === '{"a":[1,2]}' && JSON.stringify(b.ladder) === '[{"x":1}]', JSON.stringify(b));
  check("newer v not downgraded", b.v === 4);
  seed('{"v":3,"__proto__":{"polluted":1},"sprint":[]}');
  await call("POST", S("Fut", tok("fut"), 300, ""));
  check("__proto__ in blob: not copied, no pollution", ({}).polluted === undefined && !Object.prototype.hasOwnProperty.call(board(), "__proto__"));
});
await t("QA2 api/phrases: GET/HEAD 200, остальное 405 + Allow", async () => {
  const { default: ph } = await import("./phrases.js");
  for (const m of ["GET", "HEAD"]) { const res = mockRes(); ph({ method: m, headers: {} }, res); check(m + " -> 200", res.statusCode === 200 && res.body && res.body.phrases); }
  for (const m of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) { const res = mockRes(); ph({ method: m, headers: {} }, res); check(m + " -> 405 Allow: GET, HEAD", res.statusCode === 405 && res.headers.allow === "GET, HEAD"); }
});

console.error = origErr;
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
