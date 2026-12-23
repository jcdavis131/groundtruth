// Keys, mouse, gamepad and touch, turned into the numbers `step` takes. read() is called once a frame and allocates nothing.

export const BUTTON = { run: 1, jump: 2, brake: 4, action: 8, camera: 16, fly: 32 };
const ONCE = { KeyE: BUTTON.action, KeyC: BUTTON.camera, KeyF: BUTTON.fly };
const HELD = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ShiftLeft", "ShiftRight", "Space", "KeyQ", "PageUp", "PageDown"]);
const MOUSE = 0.0022;
const FINGER = 0.0052;
const TURN = 1.9;
const STICK_PX = 56;

/** Drops the middle of a stick's travel and stretches the rest back to 0..1. */
export function deadzone(v, zone = 0.15) {
  const size = Math.abs(v);
  return size <= zone ? 0 : (Math.sign(v) * Math.min(1, (size - zone) / (1 - zone)));
}
const clamp = (v) => (v < -1 ? -1 : v > 1 ? 1 : v);

/**
 * `view` takes the mouse and look drags; `stick` and `buttons` are the touch controls.
 * onKey(name) is told of help, info, time and escape; onTouch() of the first finger; onLock(locked).
 */
export function createInput({ view, stick = null, knob = null, buttons = [], onKey = () => {}, onTouch = () => {}, onLock = () => {}, gamepads = () => navigator.getGamepads?.() ?? [] }) {
  const off = new AbortController();
  const listen = (target, type, fn, more) => target.addEventListener(type, fn, { signal: off.signal, ...more });
  const down = new Set();
  const out = { buttons: 0, ahead: 0, side: 0, yaw: 0, pitch: 0, up: 0 };
  let [edges, yaw, pitch] = [0, 0, 0];
  let [stickX, stickY, stickId] = [0, 0, null];
  let [touchHeld, touchUp, running] = [0, 0, false];
  const looks = new Map();
  let padBefore = 0;
  const state = { mode: 0, get locked() { return document.pointerLockElement === view; } };

  function letGo() {
    down.clear();
    looks.clear();
    [stickX, stickY, stickId, touchHeld, touchUp] = [0, 0, null, 0, 0];
    if (knob) knob.style.transform = "";
  }

  // A focused control keeps the keys it uses itself.
  const taken = (target, code) => {
    if (!(target instanceof Element)) return false;
    if (target.closest("input")) return /^(Arrow|Page|Home|End)/.test(code);
    return Boolean(target.closest("button, a, summary")) && (code === "Space" || code === "Enter");
  };
  listen(window, "keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || taken(event.target, event.code)) return;
    const named = { KeyH: "help", KeyI: "info", KeyT: "time", Escape: "escape" }[event.code];
    if (named) { if (!event.repeat) onKey(named); return; }
    if (ONCE[event.code]) { if (!event.repeat) edges |= ONCE[event.code]; return; }
    if (HELD.has(event.code)) { down.add(event.code); event.preventDefault(); }
  });
  listen(window, "keyup", (event) => down.delete(event.code));
  listen(window, "blur", letGo);

  const look = (dx, dy, scale) => { yaw += dx * scale; pitch -= dy * scale; };
  listen(view, "pointerdown", (event) => {
    if (event.pointerType === "touch") onTouch();
    if (event.button !== 0) return;
    looks.set(event.pointerId, { x: event.clientX, y: event.clientY, far: 0 });
    // A pointer that has already gone cannot be captured; the drag then ends at the edge.
    try { view.setPointerCapture(event.pointerId); } catch { /* gone */ }
  });
  listen(view, "pointermove", (event) => {
    const from = looks.get(event.pointerId);
    if (state.locked || !from) return;
    const [dx, dy] = [event.clientX - from.x, event.clientY - from.y];
    from.far += Math.abs(dx) + Math.abs(dy);
    [from.x, from.y] = [event.clientX, event.clientY];
    look(dx, dy, event.pointerType === "touch" ? FINGER : MOUSE * 1.6);
  });
  const lift = (event) => {
    const from = looks.get(event.pointerId);
    looks.delete(event.pointerId);
    // A click takes the mouse; a drag only looks. Where the browser refuses the lock, dragging still works.
    if (event.type === "pointerup" && event.pointerType === "mouse" && from && from.far < 5 && !state.locked) {
      try { view.requestPointerLock?.()?.catch?.(() => onLock(false)); } catch { onLock(false); }
    }
  };
  listen(view, "pointerup", lift);
  listen(view, "pointercancel", lift);
  listen(document, "mousemove", (event) => { if (state.locked) look(event.movementX, event.movementY, MOUSE); });
  listen(document, "pointerlockchange", () => { looks.clear(); onLock(state.locked); });
  listen(view, "contextmenu", (event) => event.preventDefault());

  if (stick) {
    const move = (event) => {
      const box = stick.getBoundingClientRect();
      const [dx, dy] = [event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2];
      const far = Math.hypot(dx, dy);
      const keep = far > STICK_PX ? STICK_PX / far : 1;
      [stickX, stickY] = [(dx * keep) / STICK_PX, (-dy * keep) / STICK_PX];
      if (knob) knob.style.transform = `translate(${(dx * keep).toFixed(1)}px, ${(dy * keep).toFixed(1)}px)`;
    };
    listen(stick, "pointerdown", (event) => {
      if (stickId !== null) return;
      onTouch();
      stickId = event.pointerId;
      try { stick.setPointerCapture(stickId); } catch { /* gone */ }
      move(event);
      event.preventDefault();
    });
    listen(stick, "pointermove", (event) => { if (event.pointerId === stickId) move(event); });
    const end = (event) => {
      if (event.pointerId !== stickId) return;
      [stickX, stickY, stickId] = [0, 0, null];
      if (knob) knob.style.transform = "";
    };
    listen(stick, "pointerup", end);
    listen(stick, "pointercancel", end);
  }

  // data-do: run (a switch), hold (jump, brake or climb), sink, action, camera, fly.
  for (const button of buttons) {
    const does = button.dataset.do;
    if (does === "run") listen(button, "click", () => { running = !running; button.setAttribute("aria-pressed", String(running)); });
    else if (BUTTON[does]) listen(button, "click", () => { edges |= BUTTON[does]; });
    else {
      const press = (on) => () => { if (does === "hold") touchHeld = on ? BUTTON.jump | BUTTON.brake : 0; touchUp = on ? (does === "hold" ? 1 : -1) : 0; };
      listen(button, "pointerdown", (event) => { press(true)(); try { button.setPointerCapture(event.pointerId); } catch { /* gone */ } });
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) listen(button, type, press(false));
      listen(button, "keydown", (event) => { if (event.code === "Space" || event.code === "Enter") press(true)(); });
      listen(button, "keyup", press(false));
      listen(button, "blur", press(false));
    }
    listen(button, "contextmenu", (event) => event.preventDefault());
  }

  function pad(dt) {
    let found = null;
    for (const p of gamepads()) if (p?.connected && p.mapping === "standard") { found = p; break; }
    if (!found) { padBefore = 0; return; }
    const { axes, buttons: b } = found;
    out.side += deadzone(axes[0]);
    out.ahead -= deadzone(axes[1]);
    out.yaw += deadzone(axes[2]) * 2.6 * dt;
    out.pitch -= deadzone(axes[3]) * 1.8 * dt;
    out.ahead += deadzone(b[7].value, 0.05) - deadzone(b[6].value, 0.05);
    if (b[0].pressed) { out.buttons |= BUTTON.jump | BUTTON.brake; out.up += 1; }
    if (b[1].pressed) out.up -= 1;
    if (b[10].pressed || b[4].pressed) out.buttons |= BUTTON.run;
    const now = (b[2].pressed ? BUTTON.action : 0) | (b[3].pressed ? BUTTON.camera : 0) | (b[12].pressed ? BUTTON.fly : 0);
    out.buttons |= now & ~padBefore;
    padBefore = now;
  }

  state.read = (dt) => {
    const key = (code) => (down.has(code) ? 1 : 0);
    const driving = state.mode === 1;
    const arrows = key("ArrowRight") - key("ArrowLeft");
    out.buttons = edges | touchHeld | (key("Space") ? BUTTON.jump | BUTTON.brake : 0) | (running || key("ShiftLeft") || key("ShiftRight") ? BUTTON.run : 0);
    out.ahead = key("KeyW") + key("ArrowUp") - key("KeyS") - key("ArrowDown") + stickY;
    out.side = key("KeyD") - key("KeyA") + (driving ? arrows : 0) + stickX;
    out.up = key("Space") - key("KeyQ") + touchUp;
    // On foot the left and right arrows turn, so that the keyboard alone is enough.
    out.yaw = yaw + (driving ? 0 : arrows * TURN * dt);
    out.pitch = pitch + (key("PageUp") - key("PageDown")) * 0.9 * dt;
    pad(dt);
    out.ahead = clamp(out.ahead);
    out.side = clamp(out.side);
    out.up = clamp(out.up);
    edges = yaw = pitch = 0;
    return out;
  };
  state.free = () => { if (state.locked) document.exitPointerLock(); };
  state.dispose = () => { state.free(); off.abort(); };
  return state;
}
