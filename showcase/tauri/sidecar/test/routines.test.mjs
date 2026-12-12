// Routine mode: adding, every arrow of the state machine (docs/routine-mode.md), waking past the window, passes
// running out, a call putting it off, and that it's saved. Runs against a throwaway HOME. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-routines-test-'));
process.env.HOME = TMP; process.env.USERPROFILE = TMP; delete process.env.JARVIS_DATA_DIR;
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
const R = await import('../routines.mjs');
const { DIR, flushWrites } = await import('../store.mjs');
assert.ok(DIR.startsWith(TMP), 'routines must live under the test HOME');

const at = (y, mo, d, h = 9, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const MIN = 6e4;
const now = at(2026, 12, 12, 18); // a Saturday, 6 pm

// Validation says how to fix it.
await assert.rejects(R.addRoutine({ task: 'x', at: '10pm' }, now), /24-hour HH:mm/);
await assert.rejects(R.addRoutine({ task: 'x', at: '24:00' }, now), /24-hour HH:mm/);
await assert.rejects(R.addRoutine({ task: '', at: '22:00' }, now), /needs a task/);
await assert.rejects(R.addRoutine({ task: 'x', at: '22:00', repeat: 'every 2 hours' }, now), /by the day/);
await assert.rejects(R.addRoutine({ task: 'x', at: '22:00', repeat: 'whenever' }, now), /Couldn't read the repeat/);

// Tonight's 22:00 is still ahead; this morning's 07:00 has gone, so tomorrow's; weekdays from a Saturday is Monday.
const bed = await R.addRoutine({ task: 'Dishes and bed', at: '22:00' }, now);
assert.equal(bed.next, at(2026, 12, 12, 22));
assert.deepEqual([bed.blockMin, bed.windowMin, bed.passes], [10, 60, 2], 'the defaults');
const gym = await R.addRoutine({ task: 'Go exercise', at: '7:00', blockMin: 999, passes: -3 }, now);
assert.equal(gym.at, '07:00');
assert.equal(gym.next, at(2026, 12, 13, 7));
assert.deepEqual([gym.blockMin, gym.passes], [60, 0], 'clamped');
const wk = await R.addRoutine({ task: 'Standup prep', at: '08:30', repeat: 'weekdays' }, now);
assert.equal(wk.next, at(2026, 12, 14, 8, 30));
assert.equal(R.nextRoutineWake(), at(2026, 12, 12, 22));
await R.removeRoutine(gym.id); await R.removeRoutine(wk.id);

// The state machine, on plain objects.
const fresh = () => ({ ...bed, state: null, last: null });
const t0 = at(2026, 12, 12, 22);
{ // block → done
  const r = fresh();
  assert.equal(R.step(r, 'tick', t0 - 1), null, 'not yet');
  assert.equal(R.step(r, 'tick', t0), 'block');
  assert.deepEqual([r.state.phase, r.state.until, r.state.ends], ['block', t0 + 10 * MIN, t0 + 70 * MIN]);
  assert.equal(r.next, at(2026, 12, 13, 22), 'tomorrow is already set');
  assert.equal(R.step(r, 'tick', t0 + MIN), null, 'still blocking');
  assert.equal(R.step(r, 'done', t0 + 2 * MIN), 'done');
  assert.deepEqual([r.state, r.last.result], [null, 'done']);
  assert.equal(R.step(r, 'done', t0 + 3 * MIN), null, 'nothing running');
}
{ // block → nag every 5 min → missed at the end of the window
  const r = fresh(); R.step(r, 'tick', t0);
  assert.equal(R.step(r, 'tick', t0 + 10 * MIN), 'unblock');
  assert.equal(R.step(r, 'tick', t0 + 12 * MIN), null);
  assert.equal(R.step(r, 'tick', t0 + 15 * MIN), 'nag');
  assert.equal(R.step(r, 'tick', t0 + 16 * MIN), null);
  assert.equal(R.step(r, 'tick', t0 + 20 * MIN), 'nag');
  assert.equal(R.step(r, 'pass', t0 + 21 * MIN), null, 'a pass only matters while blocked');
  assert.equal(R.step(r, 'tick', t0 + 70 * MIN), 'missed');
  assert.equal(r.last.result, 'missed');
}
{ // pass → blocked again → passes run out → override
  const r = fresh(); R.step(r, 'tick', t0);
  assert.equal(R.step(r, 'pass', t0 + MIN), 'pass');
  assert.deepEqual([r.state.phase, r.state.passes, r.state.until], ['pass', 1, t0 + 16 * MIN]);
  assert.equal(R.step(r, 'tick', t0 + 16 * MIN), 'block', 'the pass is over');
  assert.equal(r.state.until, t0 + 26 * MIN);
  assert.equal(R.step(r, 'pass', t0 + 17 * MIN), 'pass');
  assert.equal(R.step(r, 'tick', t0 + 32 * MIN), 'block');
  assert.equal(R.step(r, 'pass', t0 + 33 * MIN), 'no-passes');
  assert.equal(r.state.phase, 'block', 'no pass left: still blocked');
  assert.equal(R.step(r, 'override', t0 + 34 * MIN), 'overridden');
  assert.equal(r.state, null);
}
{ // a call in front puts it off without using a pass
  const r = fresh(); R.step(r, 'tick', t0);
  assert.equal(R.step(r, 'call', t0 + MIN), 'postponed');
  assert.deepEqual([r.state.phase, r.state.passes, r.state.until], ['pass', 2, t0 + 11 * MIN]);
  assert.equal(R.step(r, 'call', t0 + 2 * MIN), null, 'already off');
}
{ // a pass never runs past the end of the window
  const r = { ...fresh(), windowMin: 0 }; R.step(r, 'tick', t0);
  R.step(r, 'pass', t0 + 5 * MIN);
  assert.equal(r.state.until, t0 + 10 * MIN);
  assert.equal(R.step(r, 'tick', t0 + 10 * MIN), 'missed');
}
{ // woke at 22:30: a shorter block, same end; woke at 23:30: missed, no surprise block; asleep for days: one run
  const r = fresh();
  assert.equal(R.step(r, 'tick', t0 + 30 * MIN), 'block');
  assert.equal(r.state.until, t0 + 40 * MIN);
  const late = fresh();
  assert.equal(R.step(late, 'tick', t0 + 90 * MIN), 'missed');
  assert.equal(late.state, null);
  assert.equal(late.next, at(2026, 12, 13, 22));
  const away = fresh();
  assert.equal(R.step(away, 'tick', at(2026, 12, 15, 22, 5)), 'block', "tonight's, not a stack of old ones");
  assert.deepEqual([away.state.due, away.state.until], [at(2026, 12, 15, 22), at(2026, 12, 15, 22, 15)]);
  assert.equal(away.next, at(2026, 12, 16, 22));
}

// Through the store: tick, event, saved to disk, read back.
assert.deepEqual(await R.tickRoutines(t0 - 1), []);
const [{ effect }] = await R.tickRoutines(t0);
assert.equal(effect, 'block');
assert.equal(R.activeRoutine().id, bed.id);
assert.equal(R.nextRoutineWake(), t0 + 10 * MIN);
assert.equal((await R.routineEvent('pass', t0 + MIN)).effect, 'pass');
assert.equal((await R.routineEvent('done', t0 + 2 * MIN)).effect, 'done');
assert.equal(R.activeRoutine(), null);
assert.equal(await R.routineEvent('done', t0 + 3 * MIN), null);
await flushWrites();
const disk = JSON.parse(fs.readFileSync(path.join(DIR, 'routines.json'), 'utf8'));
assert.deepEqual(disk.routines.map((r) => [r.id, r.last.result, r.next]), [[bed.id, 'done', at(2026, 12, 13, 22)]]);
assert.match(R.routinesText((t) => new Date(t).toISOString()), /Dishes and bed at 22:00 daily .*last time done/);

// Calls: by app, by address in a browser, and not for an ordinary page.
assert.ok(R.inCall({ app: 'zoom.us', title: 'Zoom Meeting' }));
assert.ok(R.inCall({ app: 'Google Chrome', title: 'Standup', url: 'https://meet.google.com/abc-defg-hij' }));
assert.ok(R.inCall({ app: 'Microsoft Teams', title: 'Chat' }));
assert.ok(!R.inCall({ app: 'Google Chrome', title: 'YouTube', url: 'https://www.youtube.com/' }));
assert.ok(!R.inCall(null));

console.log('routines tests passed');
