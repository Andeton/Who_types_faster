// Test runner: npm test
//  1. builds tests/.tmp with api/scores.js whose @vercel/blob import is
//     replaced by the in-memory mock, plus the test files;
//  2. runs the Blob API suite and the in-memory rate-limit suite;
//  3. if redis-server is installed (or TEST_REDIS_PORT points to one), runs
//     the shared-store suite against real Redis through an Upstash-REST shim,
//     for production and preview key prefixes;
//  4. BACKEND=pg with WTF_PG_* set: the same suite against Postgres (preview
//     keys only; opt-in, never in CI).
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const tmp = join(here, ".tmp");
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp);
for (const f of readdirSync(here)) if (/\.m?js$/.test(f) && f !== "run.mjs") cpSync(join(here, f), join(tmp, f));
cpSync(join(root, "api/phrases.js"), join(tmp, "phrases.js"));
const src = readFileSync(join(root, "api/scores.js"), "utf8");
if (!src.includes('from "@vercel/blob"')) throw new Error("api/scores.js no longer imports @vercel/blob: update tests/run.mjs");
writeFileSync(join(tmp, "scores.under-test.js"), src.replace('from "@vercel/blob"', 'from "./mock-blob.js"'));
writeFileSync(join(tmp, "package.json"), '{"type":"module"}');

let failed = 0;
function run(label, file, args = [], env = {}) {
  console.log(`\n=== ${label} ===`);
  const r = spawnSync(process.execPath, [file, ...args], { cwd: tmp, stdio: "inherit", env: { ...process.env, ...env } });
  if (r.status !== 0) { failed++; console.log(`--- ${label}: FAILED (exit ${r.status})`); }
}
const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
const waitPort = async (port) => {
  for (let i = 0; i < 100; i++) {
    const up = await new Promise((ok) => { const c = net.connect(port, "127.0.0.1", () => { c.end(); ok(true); }); c.on("error", () => ok(false)); });
    if (up) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("port " + port + " did not open");
};

run("API on Blob (mock)", "api.test.mjs");
run("Rate limit, in-memory fallback", "ratelimit.test.mjs");

const children = [];
try {
  let redisPort = Number(process.env.TEST_REDIS_PORT) || 0;
  if (!redisPort && spawnSync("redis-server", ["--version"]).status === 0) {
    redisPort = await freePort();
    children.push(spawn("redis-server", ["--port", String(redisPort), "--save", "", "--appendonly", "no"], { stdio: "ignore" }));
  }
  if (redisPort) {
    await waitPort(redisPort);
    const httpPort = await freePort();
    children.push(spawn(process.execPath, [join(tmp, "redis-shim.mjs")], { env: { ...process.env, RPORT: String(redisPort), HPORT: String(httpPort) }, stdio: "ignore" }));
    await waitPort(httpPort);
    const env = { BACKEND: "redis", TEST_REDIS_REST: `http://127.0.0.1:${httpPort}/` };
    run("Shared store: Redis, production keys", "store.test.mjs", ["prod"], env);
    run("Shared store: Redis, preview keys", "store.test.mjs", ["preview"], env);
  } else {
    console.log("\n(redis-server not found: shared-store suite skipped)");
    if (process.env.CI) failed++;
  }
  if (process.env.BACKEND === "pg") run("Shared store: Postgres, preview keys", "store.test.mjs", ["preview"], { BACKEND: "pg" });
} finally {
  for (const c of children) c.kill();
}
console.log(failed ? `\n${failed} suite(s) FAILED` : "\nAll suites passed");
process.exit(failed ? 1 : 0);
