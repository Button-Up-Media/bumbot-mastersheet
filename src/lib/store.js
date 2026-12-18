// Shared key/value store: Vercel KV in production, an in-memory Map when KV isn't
// configured (local dev). One interface, two backends — KV's set() returns 'OK'
// (or null for a failed NX); the in-memory shim mirrors that, including NX + px
// TTL. Used by the board cache, the editor-capture log and the per-video notes.
//
// IMPORTANT: writing here is NOT a ClickUp write. The board's "every ClickUp call
// is a GET" guarantee is about api.clickup.com only and is unaffected by KV I/O.
const hasKV = !!(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN);

let storePromise;

function makeStore() {
  if (hasKV) {
    return import('@vercel/kv').then(({ kv }) => ({
      get: (k) => kv.get(k),
      set: (k, v, opts) => kv.set(k, v, opts),
      // Hash ops (one field per id) so concurrent writers to different fields
      // never overwrite each other — used by the per-video notes.
      hgetall: async (k) => (await kv.hgetall(k)) || {},
      hset: (k, field, v) => kv.hset(k, { [field]: v }),
      hdel: (k, field) => kv.hdel(k, field),
      // Counter that expires `px` ms after its first increment (rate limiting).
      incrPx: async (k, px) => {
        const n = await kv.incr(k);
        if (n === 1) await kv.pexpire(k, px);
        return n;
      },
    }));
  }
  const mem = new Map();
  const live = (e) => e && (!e.exp || e.exp >= Date.now());
  return Promise.resolve({
    get: async (k) => {
      const e = mem.get(k);
      if (!live(e)) {
        mem.delete(k);
        return null;
      }
      return e.val;
    },
    set: async (k, v, opts) => {
      if (opts?.nx && live(mem.get(k))) return null;
      mem.set(k, { val: v, exp: opts?.px ? Date.now() + opts.px : null });
      return 'OK';
    },
    hgetall: async (k) => {
      const e = mem.get(k);
      return live(e) && e.val instanceof Map ? Object.fromEntries(e.val) : {};
    },
    hset: async (k, field, v) => {
      const e = mem.get(k);
      const h = live(e) && e.val instanceof Map ? e.val : new Map();
      h.set(field, v);
      mem.set(k, { val: h, exp: null });
      return 1;
    },
    hdel: async (k, field) => {
      const e = mem.get(k);
      return live(e) && e.val instanceof Map && e.val.delete(field) ? 1 : 0;
    },
    incrPx: async (k, px) => {
      const e = mem.get(k);
      const n = (live(e) ? e.val : 0) + 1;
      mem.set(k, { val: n, exp: live(e) ? e.exp : Date.now() + px });
      return n;
    },
  });
}

export function getStore() {
  if (!storePromise) storePromise = makeStore();
  return storePromise;
}
