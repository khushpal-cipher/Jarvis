// Routine mode (docs/routine-mode.md): at a set time of day Jarvis covers the screen and sends them off to do
// something ("wash the dishes and get ready for bed"), lets them through only for a good reason, and nags until it's
// done. Kept in ~/Jarvis/Data/routines.json on this computer only (never synced): a routine blocks this laptop, not
// every computer they own. `step` is the whole state machine and does no I/O, so the tests drive it directly.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { distraction } from './focus.mjs';
import { DIR, nextOccurrence, parseRepeat, readJson, repeatLabel, writeJson } from './store.mjs';

const FILE = path.join(DIR, 'routines.json');
export const MAX_ROUTINES = 10;
export const NAG_MS = 5 * 6e4;      // a nudge this often once the cover is gone
export const PASS_MS = 15 * 6e4;    // "I need the laptop", allowed
export const CALL_MS = 10 * 6e4;    // a call in front puts the block off by this, without using a pass
export const LIMITS = { blockMin: [1, 60], windowMin: [0, 180], passes: [0, 5] };

// A call or a meeting in front ({ app, title, url }, as focus mode reads it): the block waits, nobody is cut off mid-call.
export const CALL_APPS = ['zoom.us', 'Zoom Meeting', 'Microsoft Teams', 'teams.microsoft.com', 'meet.google.com', 'FaceTime', 'Webex', 'whereby.com'];
export const inCall = (front) => !!distraction(front, CALL_APPS);

let data = null;
const load = () => {
  if (data) return data;
  const j = readJson(FILE, { backup: true });
  data = j?.version === 1 && Array.isArray(j.routines) ? j : { version: 1, routines: [] };
  return data;
};
const save = () => writeJson(FILE, load(), { backup: true });
const newId = () => { const taken = new Set(load().routines.map((r) => r.id)); for (;;) { const id = `r${randomBytes(3).toString('hex')}`; if (!taken.has(id)) return id; } };
const copy = (r) => (r ? { ...r, state: r.state ? { ...r.state } : null } : null);
const find = (id) => load().routines.find((r) => r.id === String(id));
const clamp = (v, [lo, hi], dflt) => (v == null || v === '' || !Number.isFinite(Number(v)) ? dflt : Math.min(hi, Math.max(lo, Math.round(Number(v)))));

/** 'HH:mm' (24-hour) and a repeat → the first time it comes round after `now`. Errors say how to write it. */
function firstTime(at, repeat, now) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(at ?? '').trim());
  if (!m || +m[1] > 23 || +m[2] > 59) throw new Error(`Couldn't read the time "${at}". Use 24-hour HH:mm, like 22:00 or 07:00.`);
  const r = parseRepeat(repeat ?? 'daily');
  if (!r) throw new Error(`Couldn't read the repeat "${repeat}". Use daily, weekdays, weekends or days like "mon,wed,fri".`);
  if (r.rule.ms || r.rule.months) throw new Error('A routine repeats by the day: daily, weekdays, weekends or days like "mon,wed,fri".');
  const d = new Date(now); d.setHours(+m[1], +m[2], 0, 0);
  const start = d.getTime();
  return { spec: r.spec, start, next: nextOccurrence(r.rule, start, now - 1) };
}

export async function addRoutine({ task, at, repeat = 'daily', blockMin, windowMin, passes } = {}, now = Date.now()) {
  task = String(task ?? '').trim().slice(0, 120);
  if (!task) throw new Error('A routine needs a task: what they should go and do.');
  if (load().routines.length >= MAX_ROUTINES) throw new Error(`There are already ${MAX_ROUTINES} routines, the most there can be. Remove one first.`);
  const t = firstTime(at, repeat, now);
  const r = { id: newId(), task, at: String(at).trim().padStart(5, '0'), repeat: t.spec, repeatFrom: t.start, next: t.next,
    blockMin: clamp(blockMin, LIMITS.blockMin, 10), windowMin: clamp(windowMin, LIMITS.windowMin, 60), passes: clamp(passes, LIMITS.passes, 2),
    state: null, last: null, createdAt: now };
  load().routines.push(r);
  await save();
  return copy(r);
}

export async function removeRoutine(id) {
  const all = load().routines, i = all.findIndex((r) => r.id === String(id));
  if (i < 0) return null;
  const [r] = all.splice(i, 1);
  await save();
  return r;
}

export const getRoutine = (id) => copy(find(id));
export const listRoutines = () => load().routines.map(copy).sort((a, b) => a.next - b.next);
/** The routine with a run going on (blocking, on a pass or nagging), or null. */
export const activeRoutine = () => copy(load().routines.find((r) => r.state));

/**
 * One event for one routine. Changes `r` in place and returns what should happen, or null for nothing:
 *   tick      → 'block' (cover the screen), 'unblock' (cover off, nagging starts), 'nag' (nudge), 'missed' (gave up)
 *   done      → 'done'           override → 'overridden'   (Esc held on the cover: always works)
 *   call      → 'postponed'      a call is in front while blocked: off for CALL_MS, no pass used
 *   pass      → 'pass', or 'no-passes' (nothing changes)   the model allowed their reason
 * A run ends at state.ends (its start time + blockMin + windowMin); after that it's missed, never a block at 2 am.
 */
export function step(r, ev, now) {
  const s = r.state, min = 6e4;
  const end = (result) => { r.state = null; r.last = { at: now, result }; return result; };
  if (ev === 'tick') {
    if (!s) {
      if (r.next > now) return null;
      // Asleep for days: tonight's run (the latest one that has come), not a stack of old ones.
      const rule = parseRepeat(r.repeat).rule;
      let due = r.next;
      for (let n; (n = nextOccurrence(rule, r.repeatFrom, due)) != null && n <= now;) due = n;
      r.next = nextOccurrence(rule, r.repeatFrom, now);
      const ends = due + (r.blockMin + r.windowMin) * min;
      if (now >= ends) return end('missed');
      r.state = { phase: 'block', due, until: Math.min(now + r.blockMin * min, ends), ends, passes: r.passes, nagAt: null };
      return 'block';
    }
    if (now >= s.ends) return end('missed');
    if (now < s.until && s.phase !== 'nag') return null;
    if (s.phase === 'block') { Object.assign(s, { phase: 'nag', nagAt: now + NAG_MS }); return 'unblock'; }
    if (s.phase === 'pass') { Object.assign(s, { phase: 'block', until: Math.min(now + r.blockMin * min, s.ends) }); return 'block'; }
    if (now >= s.nagAt) { s.nagAt = now + NAG_MS; return 'nag'; }
    return null;
  }
  if (!s) return null;
  if (ev === 'done') return end('done');
  if (ev === 'override') return end('overridden');
  if (s.phase !== 'block') return null; // a pass or a call only matters while the cover is up
  if (ev === 'call') { Object.assign(s, { phase: 'pass', until: Math.min(now + CALL_MS, s.ends) }); return 'postponed'; }
  if (ev === 'pass') {
    if (s.passes <= 0) return 'no-passes';
    Object.assign(s, { phase: 'pass', until: Math.min(now + PASS_MS, s.ends), passes: s.passes - 1 });
    return 'pass';
  }
  return null;
}

/** Every routine looks at the clock: → [{ routine, effect }] for the ones where something happens. */
export async function tickRoutines(now = Date.now()) {
  const out = [];
  for (const r of load().routines) { const effect = step(r, 'tick', now); if (effect) out.push({ routine: copy(r), effect }); }
  if (out.length) await save();
  return out;
}

/** done / override / call / pass for the routine with a run going on → { routine, effect }, or null with none. */
export async function routineEvent(ev, now = Date.now()) {
  const r = load().routines.find((x) => x.state);
  if (!r) return null;
  const effect = step(r, ev, now);
  if (effect) await save();
  return { routine: copy(r), effect };
}

/** When something next happens (ms), so the timer sleeps until then; null with no routines. */
export function nextRoutineWake() {
  const t = load().routines.map((r) => (!r.state ? r.next : r.state.phase === 'nag' ? Math.min(r.state.nagAt, r.state.ends) : r.state.until));
  return t.length ? Math.min(...t) : null;
}

/** One line per routine for the live state and list_routines. */
export function routinesText(fmtWhen, list = listRoutines()) {
  return list.map((r) => `- ${r.id}: ${r.task} at ${r.at} ${repeatLabel(r.repeat)} (block ${r.blockMin} min, then nag for ${r.windowMin} min, ${r.passes} pass${r.passes === 1 ? '' : 'es'})${r.state ? ` [running: ${r.state.phase}, ${r.state.passes} pass${r.state.passes === 1 ? '' : 'es'} left]` : ` next ${fmtWhen(r.next)}`}${r.last ? `, last time ${r.last.result}` : ''}`).join('\n');
}
