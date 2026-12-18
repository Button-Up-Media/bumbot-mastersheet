// Per-video notes. GET → every note on the board; POST { taskId, text, author }
// → save one (empty text clears it). Anyone with the board link can add notes,
// by design. Notes live in KV only — this route never calls ClickUp.
import { NextResponse } from 'next/server';
import { loadNotes, saveNote, allowSave, validTaskId } from '@/lib/notes.js';
import { peekBoard } from '@/lib/cache.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };
const MAX_BODY = 8 * 1024;

const fail = (error, status) => NextResponse.json({ error }, { status, headers: NO_STORE });

export async function GET() {
  try {
    return NextResponse.json({ notes: await loadNotes() }, { headers: NO_STORE });
  } catch (err) {
    return fail(String(err?.message || err), 500);
  }
}

export async function POST(req) {
  // Only the board itself posts notes: refuse cross-site form/fetch posts.
  const origin = req.headers.get('origin');
  if (origin) {
    let ok = false;
    try {
      ok = new URL(origin).host === (req.headers.get('x-forwarded-host') || req.headers.get('host'));
    } catch {
      ok = false;
    }
    if (!ok) return fail('Notes can only be saved from the board.', 403);
  }

  const raw = await req.text();
  if (raw.length > MAX_BODY) return fail('That note is too long.', 413);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail('Bad request.', 400);
  }
  const taskId = body?.taskId;
  if (!validTaskId(taskId)) return fail('Unknown video.', 400);

  try {
    // When a snapshot with reels exists, the note must belong to one of them.
    const board = await peekBoard();
    if (board?.videos?.length && !board.videos.some((v) => v.taskId === taskId)) {
      return fail('That video isn’t on the board.', 404);
    }

    const visitor = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';
    if (!(await allowSave(visitor))) return fail('Too many saves — wait a minute and try again.', 429);

    const note = await saveNote(taskId, body.text, body.author);
    return NextResponse.json({ taskId, note }, { headers: NO_STORE });
  } catch (err) {
    return fail('Couldn’t save the note — try again.', 500);
  }
}
