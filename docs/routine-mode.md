# Routine mode (design)

Jarvis stops you from drifting at the times that matter: at 10 pm it covers the screen and sends you to wash the
dishes and get ready for bed; at 7 am it sends you to exercise. If what you are doing is really important it lets you
through, and keeps reminding you until the routine is done.

## What a routine is

Kept in `~/Jarvis/Data/routines.json`, on this computer only (never synced), like `jobs.json`: blocking a laptop is a
per-computer thing, and a routine synced to a second computer would block that one too.

```json
{ "version": 1, "routines": [
  { "id": "r1a2b3c", "task": "Wash the dishes and get ready for bed",
    "at": "22:00", "repeat": "daily",
    "blockMin": 10, "windowMin": 60, "passes": 2,
    "next": 1765557000000, "state": null }
]}
```

- `at` + `repeat`: when it starts. `repeat` uses `parseRepeat` from `store.mjs` (`daily`, `weekdays`, `mon,wed,fri`).
- `blockMin`: how long the screen stays covered (default 10).
- `windowMin`: how long Jarvis keeps after you once the block ends (default 60). After that the routine gives up for
  the day, so a missed routine never nags you at 2 am.
- `passes`: how many "I need the laptop" passes you get per run (default 2). This stops you clicking through every night.
- `state`: the run in progress (below), `null` between runs.

You make one by talking to Jarvis ("every day at 10 pm, block me for 10 minutes to do the dishes and get ready for
bed"). That's a new tool, `add_routine`, next to `remember_commitment`. `list_routines` and `remove_routine` go with it.

## One run, step by step

```
 22:00 ─► BLOCK ──"done"──────────────────────────────► DONE (until tomorrow)
           │  │
           │  └─"I need it: <reason>"─► judge ─allow─► PASS (15 min) ─► BLOCK again
           │                              └─deny──► stays BLOCK
           └─ blockMin up ─► NAG (nudge every 5 min) ──"done"──► DONE
                               └─ windowMin up ─► MISSED (until tomorrow)
```

| State | What you see |
|---|---|
| `block` | A card covers every screen: the task, a countdown and two buttons: **Done**, **I need the laptop**. Clicks don't reach the apps below. |
| `pass` | The laptop is yours. When the pass ends you go back to `block`. |
| `nag` | No cover. The sidekick nudges you every 5 minutes (`[remind]`, in character, like focus mode). |
| `done` / `missed` | Nothing until the next run. `missed` is logged so the morning briefing can mention it. |

**Done** is on your honour. There's no proof and no camera. Saying "done" to Jarvis works as well as the button.

## "Is this really important?"

The check runs in two layers, cheap one first:

1. **Rules, with no model call.** Jarvis reads the window in front (`frontData()`, the same check focus mode uses). If
   it is a call or a screen share (`zoom.us`, `Microsoft Teams`, `meet.google.com`, `FaceTime`, `Slack` huddle,
   `Discord` voice), the block is **put off by 10 minutes** and checked again. It isn't skipped. Nobody gets cut off
   mid-meeting. The list is `CALL_APPS` in `routines.mjs`.
2. **The model reads your reason.** Pressing **I need the laptop** asks "Why?" (typed or spoken). The reason, the
   routine, the front window and how many passes are left go to the model. It calls `routine_pass` or `routine_deny` with
   one line, in character:
   - allow: real deadlines, outages, someone waiting on you, a meeting starting. You get a 15-minute pass.
   - deny: "just one more video", "checking something", vague reasons, or anything with a distraction in
     front (`focus.mjs` → `distraction()`). Jarvis says no, playfully, and the card stays.
   - With no passes left the answer is always deny, with no model call.

## The way out that always works

Jarvis must never lock you out of your own computer:

- **Emergency exit:** hold the button in the cover's corner for 3 seconds. It ends the run, is logged as `overridden`, and Jarvis
  teases you about it the next morning. It needs no model or network.
- The card ends **on its own** at `block.until`, timed in the page itself. If the sidecar crashes, the cover
  still goes away.
- Quit from the menu bar or tray always works.
- If the computer was asleep through 22:00 and wakes at 23:30 (past `windowMin`), the run counts as `missed`.
  No surprise block.

## Where the code goes

| File | Change |
|---|---|
| `sidecar/routines.mjs` (new) | Load and save `routines.json`. Add, list, remove. A pure `step(run, event, now)` → `{ run, effect }` for the state machine above, plus the call-app rule. No I/O in `step`, so it is easy to test. |
| `sidecar/test/routines.test.mjs` (new) | `step` through every arrow in the diagram, waking past the window, passes running out, call apps putting it off. |
| `sidecar/sidekick.mjs` | One timer that sleeps until the next routine or state change (like `scheduleReminders`). It sends `{ type: 'ui', msg: { kind: 'routine', … } }` to show or hide the card, `enqueue`s the nudges and the allow/deny prompt, and adds an `activeRoutine` line to the system prompt, like `focusLine()`. |
| `sidecar/tools.mjs` | `add_routine`, `list_routines`, `remove_routine`, `routine_done`, `routine_pass`, `routine_deny`. |
| `sidecar/activity.mjs` | Panel lines for the new tools. |
| `jarvis/host.js` | Routes `kind: 'routine'` (next to `kind: 'list'`). The block card: full-screen, `set_hot(true)` while it's up, the Esc-hold override, and its own end timer. |
| `src-tauri` | `routine` joins `starts_interaction`, so the cover opens on the screen with the cursor. Otherwise nothing: the overlay is already always on top, over fullscreen apps, and takes clicks when hot. On Linux the card reports itself as a hit rect (`set_hit_rects`). |
| `safety.mjs` | Nothing: routines don't touch files, commands, URLs or other apps. |

## Defaults to confirm

- 10 pm routine: 10-minute block, a 60-minute window, 2 passes a night, 15-minute passes.
- 7 am routine: same, with the task "Go exercise".
- Call apps put a block off by 10 minutes. They don't cancel it.
- Saying "done" isn't checked.

## Rebuilding on a fresh Mac

The installed app (`/Applications/Jarvis.app`) and the routines (`~/Jarvis/Data/routines.json`) don't need this
folder. To change the code again:

```sh
git clone git@github.com:khushpal-cipher/Jarvis.git && cd Jarvis
git config core.hooksPath .githooks
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y   # Rust, once
source ~/.cargo/env
cargo install tauri-cli --version "^2" --locked                         # once, for the release bundle
cd showcase/tauri/sidecar && npm ci && node test/routines.test.mjs
cd .. && ./build.sh dev      # quick debug build: ./src-tauri/target/debug/jarvis
./build.sh                   # release: src-tauri/target/release/bundle/macos/Jarvis.app → drag to Applications
```

Quit Jarvis before replacing it in Applications. Skip in-app updates: they install the stock Jarvis without routines.
