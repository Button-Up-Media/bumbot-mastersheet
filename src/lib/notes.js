// Per-video notes: short free-text notes anyone on the team can leave next to a
// reel on the board ("client wants this one first", "waiting on the music").
// One note per reel, keyed by its ClickUp task id; anyone can add, edit or clear
// it, and the board shows who touched it last and when.
//
// Notes live ONLY in KV (Vercel KV in prod, in-memory in dev), one hash field per
// task id, so two people saving notes on different reels never clobber each
// other. They are NEVER written to ClickUp — the board's read-only ClickUp
// guarantee is untouched.
import { getStore } from './store.js';

const KEY = 'notes:v1';
export const NOTE_MAX = 500;
export const AUTHOR_MAX = 40;
const TASK_ID_RE = /^[A-Za-z0-9_-]{4,40}$/;

const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 30; // note saves per visitor per minute

// Trim to `max` characters without splitting an emoji / surrogate pair.
const clip = (s, max) => Array.from(s).slice(0, max).join('');

export function cleanText(raw) {
  const t = String(raw ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '') // control chars (keeps \n and \t)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return clip(t, NOTE_MAX).trim();
}

export function cleanAuthor(raw) {
  const t = String(raw ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clip(t, AUTHOR_MAX).trim();
}

export const validTaskId = (id) => typeof id === 'string' && TASK_ID_RE.test(id);

// KV may hand a field back as the JSON string we stored or already parsed.
function parse(v) {
  let n = v;
  if (typeof v === 'string') {
    try {
      n = JSON.parse(v);
    } catch {
      return null;
    }
  }
  if (!n || typeof n !== 'object' || typeof n.text !== 'string' || !n.text) return null;
  return { text: n.text, author: typeof n.author === 'string' ? n.author : '', updatedAt: Number(n.updatedAt) || 0 };
}

export async function loadNotes() {
  const store = await getStore();
  const raw = await store.hgetall(KEY);
  const out = {};
  for (const [id, v] of Object.entries(raw || {})) {
    const n = parse(v);
    if (n && validTaskId(id)) out[id] = n;
  }
  return out;
}

// Save (or, with empty text, clear) one reel's note. Returns the stored note, or
// null when cleared.
export async function saveNote(taskId, rawText, rawAuthor) {
  const store = await getStore();
  const text = cleanText(rawText);
  if (!text) {
    await store.hdel(KEY, taskId);
    return null;
  }
  const note = { text, author: cleanAuthor(rawAuthor), updatedAt: Date.now() };
  await store.hset(KEY, taskId, JSON.stringify(note));
  return note;
}

// Fixed one-minute window per visitor. True when this save is allowed.
export async function allowSave(visitor) {
  const store = await getStore();
  const win = Math.floor(Date.now() / RATE_WINDOW_MS);
  const n = await store.incrPx(`notes:rl:${visitor}:${win}`, RATE_WINDOW_MS * 2);
  return n <= RATE_MAX;
}
