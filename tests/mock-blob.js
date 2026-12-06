// In-memory mock of the subset of @vercel/blob used by api/scores.js (put, list)
// plus a global fetch mock that serves the stored blob by URL.
export const state = {
  files: new Map(), // pathname -> { body, url }
  ops: { list: 0, put: 0, fetch: 0 },
  putDelayMs: 0,      // simulate slow writes to widen race windows
  listThrowsOnce: false,
  fetchFailOnce: false,
  lastPutOptions: null,
};

export function reset() {
  state.files.clear();
  state.ops = { list: 0, put: 0, fetch: 0 };
  state.putDelayMs = 0;
  state.listThrowsOnce = false;
  state.fetchFailOnce = false;
  state.lastPutOptions = null;
}

const BASE = "https://mockstore.public.blob.vercel-storage.com/";

export async function list({ prefix } = {}) {
  state.ops.list++;
  if (state.listThrowsOnce) {
    state.listThrowsOnce = false;
    throw new Error("BlobServiceNotAvailable (simulated)");
  }
  const blobs = [];
  for (const [pathname, f] of state.files) {
    if (!prefix || pathname.startsWith(prefix)) blobs.push({ pathname, url: f.url });
  }
  return { blobs };
}

export async function put(pathname, body, options) {
  state.ops.put++;
  state.lastPutOptions = options;
  if (state.putDelayMs) await new Promise((r) => setTimeout(r, state.putDelayMs));
  const url = BASE + pathname;
  state.files.set(pathname, { body: String(body), url });
  return { url, pathname };
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (!String(url).startsWith(BASE)) return realFetch(url, opts);
  state.ops.fetch++;
  if (state.fetchFailOnce) {
    state.fetchFailOnce = false;
    return { ok: false, status: 503, json: async () => ({}) };
  }
  for (const f of state.files.values()) {
    if (f.url === url) return { ok: true, status: 200, json: async () => JSON.parse(f.body) };
  }
  return { ok: false, status: 404, json: async () => ({}) };
};
