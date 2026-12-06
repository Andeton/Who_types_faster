import { state, reset, put } from "./mock-blob.js";
const BACKEND = process.env.BACKEND || "redis";
if (BACKEND === "redis") { process.env.KV_REST_API_URL = process.env.TEST_REDIS_REST; process.env.KV_REST_API_TOKEN = "test-token"; }
// BACKEND=pg uses WTF_PG_URL/WTF_PG_KEY/WTF_PG_SECRET from the environment
// and only the preview keys (wtf:preview:*), which must be empty beforehand.
process.env.BLOB_READ_WRITE_TOKEN = "mock";
const mode = process.argv[2] || "prod";
if (BACKEND === "pg" && mode !== "preview") { console.error("pg tests run only in preview mode"); process.exit(2); }
if (mode === "preview") process.env.VERCEL_ENV = "preview";
const { default: handler } = await import("./scores.under-test.js?a");
const { default: handler2 } = await import("./scores.under-test.js?b"); // 2nd "instance"
const { PHRASE_TEXT } = await import("./phrases.js");
const RR = async (...c) => (await (await fetch(process.env.TEST_REDIS_REST, { method: "POST", headers: { Authorization: "Bearer test-token" }, body: JSON.stringify(c) })).json()).result;
const pg = async (fn, a) => (await fetch(process.env.WTF_PG_URL + "/rest/v1/rpc/" + fn, { method: "POST", headers: { apikey: process.env.WTF_PG_KEY, "content-type": "application/json" }, body: JSON.stringify({ p_secret: process.env.WTF_PG_SECRET, ...a }) })).json();
const getDoc = async (k) => BACKEND === "redis" ? RR("GET", k) : (await pg("wtf_get", { p_key: k })).doc;
const getRev = async (k) => BACKEND === "redis" ? RR("GET", k + ":rev") : String((await pg("wtf_get", { p_key: k })).rev);
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m); };
function mres() { const r = { statusCode: 200, headers: {} }; r.setHeader = (k, v) => (r.headers[k.toLowerCase()] = v); r.status = (c) => ((r.statusCode = c), r); r.json = (b) => ((r.body = b), r); r.end = r.json; return r; }
let ipn = 0;
async function call(h, method, body, ip) { const res = mres(); await h({ method, headers: { "content-type": "application/json", "x-real-ip": ip || "10.0.0." + (++ipn % 250) }, body, query: {} }, res); return res; }
const PLEN = [...PHRASE_TEXT.en01].length, ms = (cpm) => ((PLEN - 1) * 60000) / cpm;
const S = (nick, token, cpm) => ({ type: "sprint", nick, token, phraseId: "en01", ms: ms(cpm), keys: PLEN, corr: 0, platform: "t" });
const tok = (s) => (s + "_".repeat(20)).slice(0, 20);
const P = mode === "preview" ? "wtf:preview:" : "wtf:";
if (BACKEND === "redis") await RR("FLUSHALL"); reset();

// seed from blob
await put(mode === "preview" ? "leaderboard-preview.json" : "leaderboard.json", JSON.stringify({ v: 3, sprint: [{ tokenHash: "f".repeat(64), nick: "Old", cpm: 300, ms: 1, phraseId: "en01", keys: 70, corr: 0, acc: 100, platform: "", date: "2026-01-01" }], sprintPlayers: 1, sprintSeen: ["ffffffffffff"] }), {});
let r = await call(handler, "GET");
ok(r.statusCode === 200 && r.body.scores.length === 1 && r.body.scores[0].nick === "Old", "GET seeds from blob");
ok((await getDoc(P + "board")) == null, "GET does not write");
r = await call(handler, "POST", S("Ann", tok("ann"), 400));
ok(r.statusCode === 200 && r.body.rank === 1 && r.headers["x-storage"] === (BACKEND === "redis" ? "redis" : "postgres"), "sprint POST on shared store, rank 1");
const doc = JSON.parse(await getDoc(P + "board"));
ok(doc.sprint.length === 2 && doc.sprint.some((e) => e.nick === "Old"), "store has seeded + new entry");
ok((await getRev(P + "board")) === "1", "rev=1");
const putsBefore = state.ops.put;

// concurrency: 30 parallel distinct players, through two instances
const jobs = [];
for (let i = 0; i < 30; i++) jobs.push(call(i % 2 ? handler : handler2, "POST", S("P" + i, tok("p" + i), 200 + i)));
const rs = await Promise.all(jobs);
ok(rs.every((x) => x.statusCode === 200), "30 concurrent POSTs all 200 (" + rs.map((x) => x.statusCode).filter((c) => c !== 200).join(",") + ")");
r = await call(handler, "GET");
ok(r.body.stats.players === 32, "no lost updates: players=" + r.body.stats.players);
ok(JSON.parse(await getDoc(P + "board")).sprint.length === 32, "32 entries stored");
ok(state.ops.put === putsBefore, "blob never written with a shared store");

// nick taken + improve
r = await call(handler, "POST", S("ann", tok("other"), 500));
ok(r.statusCode === 409 && r.body.error === "nick_taken", "409 nick_taken");
r = await call(handler, "POST", S("Ann", tok("ann"), 350));
ok(r.statusCode === 200 && r.body.best === 400, "slower result keeps best");
const rev1 = await getRev(P + "board");
r = await call(handler, "POST", S("Ann", tok("ann"), 350));
ok((await getRev(P + "board")) === rev1, "no-change POST does not write");

// pair dedupe
const pair = { type: "pair", battleId: "battle_" + "x".repeat(12), token: tok("h"), hostNick: "H", guestNick: "G", hostMax: 300, guestMax: 200, winnerNick: "H" };
await call(handler, "POST", pair); r = await call(handler2, "POST", pair);
ok(r.body.stats.battles === 1 && r.body.pairs[0].wins === 1, "pair counted once across instances");

// rate limit shared across instances
const ip = "203.0.113.9"; const codes = [];
for (let i = 0; i < 32; i++) codes.push((await call(i % 2 ? handler : handler2, "POST", { nick: "x", token: tok("rl"), cpm: 100 }, ip)).statusCode);
ok(codes.slice(0, 30).every((c) => c === 200) && codes[30] === 429 && codes[31] === 429, "31st POST from one IP -> 429 across instances: " + codes.slice(28).join(","));
r = await call(handler, "POST", { nick: "x", token: tok("rl"), cpm: 100 }, ip);
ok(+r.headers["retry-after"] >= 1 && r.headers["x-ratelimit-remaining"] === "0", "Retry-After + remaining 0");
if (BACKEND === "redis") {
ok((await RR("KEYS", "*rl*")).every((k) => k.startsWith(P + "rl:") && !k.includes("203.0")), "rl keys prefixed, IP hashed");
ok((await RR("TTL", (await RR("KEYS", "*rl*"))[0])) > 0, "rl keys expire");
}

// redis down -> 503, blob untouched
process.env.KV_REST_API_TOKEN = "bad"; process.env.WTF_PG_SECRET = "bad";
const { default: h3 } = await import("./scores.under-test.js?c");
r = await call(h3, "GET");
ok(r.statusCode === 503 && r.body.error === "storage_unavailable", "store auth fail -> 503");
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
