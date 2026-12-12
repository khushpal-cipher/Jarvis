// Routine mode's cover (docs/routine-mode.md): it fills the overlay and takes every click until they've done the
// routine, a pass lets them through, or its time is up. It ends by itself at `until`, even if the sidecar is gone,
// and the emergency exit (held for 3 seconds) always works: Jarvis must never lock anyone out of their computer.
// host.js routes {kind:'routine'} here and makes the overlay take clicks while it's up.
(() => {
  const HOLD_MS = 3000;
  let el = null, timer = null, tick = null, hold = null;
  const R = { send: () => {}, typing: () => {}, get active() { return !!el; } };

  const css = `
.rt { position: fixed; inset: 0; z-index: 2147483000; pointer-events: auto; display: grid; place-items: center;
  background: rgba(0, 0, 0, .96); color: #fff; font-family: Lora, Georgia, serif; }
.rt-box { width: min(560px, 86vw); text-align: center; }
.rt h1 { font-family: Poppins, system-ui, sans-serif; font-weight: 600; font-size: clamp(28px, 4vw, 44px); line-height: 1.15; margin: 0 0 12px; }
.rt p { margin: 0 0 8px; font-size: 18px; opacity: .85; }
.rt-time { font-family: Poppins, system-ui, sans-serif; font-size: 56px; font-variant-numeric: tabular-nums; margin: 20px 0 28px; }
.rt button { font: 600 16px Poppins, system-ui, sans-serif; border-radius: 10px; padding: 12px 22px; cursor: pointer; border: 1px solid #fff; background: transparent; color: #fff; }
.rt button:focus-visible, .rt input:focus-visible { outline: 3px solid #ff3b30; outline-offset: 2px; }
.rt .rt-done { background: #e10600; border-color: #e10600; color: #fff; }
.rt-row { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; }
.rt form { display: none; gap: 8px; margin-top: 16px; }
.rt form.on { display: flex; }
.rt input { flex: 1; font: 16px Lora, Georgia, serif; padding: 12px; border-radius: 10px; border: 1px solid #fff; background: #000; color: #fff; }
.rt-note { min-height: 1.4em; margin-top: 16px; color: #ff3b30; }
.rt-exit { position: fixed; right: 20px; bottom: 20px; font-size: 13px !important; padding: 8px 14px !important; opacity: .6;
  background: linear-gradient(to right, rgba(225, 6, 0, .7) var(--p, 0%), transparent var(--p, 0%)) !important; }`;

  const fmt = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

  function hide() {
    clearTimeout(timer); clearInterval(tick); stopHold();
    if (!el) return;
    el.remove(); el = null;
    R.typing(false);
  }
  function stopHold() { if (!hold) return; clearInterval(hold.t); hold.b.style.setProperty('--p', '0%'); hold = null; }

  function show(m) {
    hide();
    if (!document.getElementById('rt-css')) { const s = document.createElement('style'); s.id = 'rt-css'; s.textContent = css; document.head.appendChild(s); }
    el = document.createElement('div');
    el.className = 'rt';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'rt-task');
    el.innerHTML = `<div class="rt-box">
  <p>Time for your routine</p>
  <h1 id="rt-task"></h1>
  <div class="rt-time" aria-live="off"></div>
  <div class="rt-row"><button class="rt-done" type="button">I did it</button><button class="rt-need" type="button">I need the laptop</button></div>
  <form><label class="rt-sr" for="rt-why" style="position:absolute;left:-9999px">Why do you need it?</label><input id="rt-why" maxlength="300" placeholder="Why? Be honest." autocomplete="off"><button type="submit">Ask</button></form>
  <div class="rt-note" role="status"></div>
</div>
<button class="rt-exit" type="button" aria-label="Emergency exit: hold for 3 seconds">Hold 3 s: emergency exit</button>`;
    el.querySelector('#rt-task').textContent = m.task;
    const time = el.querySelector('.rt-time'), form = el.querySelector('form'), input = el.querySelector('input'), note = el.querySelector('.rt-note');
    const left = () => m.until - Date.now();
    const draw = () => { time.textContent = fmt(left()); };
    draw(); tick = setInterval(draw, 500);
    timer = setTimeout(hide, Math.max(0, left())); // its own end: never left up by a sidecar that's gone

    el.querySelector('.rt-done').onclick = () => { R.send({ type: 'routine', ev: 'done' }); hide(); };
    const need = el.querySelector('.rt-need');
    if (!(m.passes > 0)) { need.disabled = true; need.textContent = 'No passes left'; }
    need.onclick = () => { form.classList.add('on'); R.typing(true); setTimeout(() => input.focus(), 40); };
    form.onsubmit = (e) => {
      e.preventDefault();
      const reason = input.value.trim();
      if (!reason) return;
      R.send({ type: 'routine', ev: 'ask', reason });
      note.textContent = 'Jarvis is thinking about it…';
      input.value = ''; input.blur(); R.typing(false);
    };
    input.onkeydown = (e) => { if (e.key === 'Escape') { input.blur(); form.classList.remove('on'); R.typing(false); } };

    const exit = el.querySelector('.rt-exit');
    exit.onpointerdown = () => {
      stopHold();
      const t0 = performance.now();
      hold = { b: exit, t: setInterval(() => {
        const p = Math.min(1, (performance.now() - t0) / HOLD_MS);
        exit.style.setProperty('--p', `${Math.round(p * 100)}%`);
        if (p >= 1) { stopHold(); R.send({ type: 'routine', ev: 'override' }); hide(); }
      }, 50) };
    };
    exit.onpointerup = exit.onpointerleave = stopHold;
    document.body.appendChild(el);
  }

  R.handle = (m) => {
    if (m.on) show(m);
    else if (m.on === false) hide();
    else if (m.note != null && el) el.querySelector('.rt-note').textContent = m.note;
  };
  window.Jarvis = window.Jarvis ?? {};
  Jarvis.routine = R;
})();
