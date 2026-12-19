// Hearthwood in the browser: runs the Python game under Pyodide, draws its ANSI
// frames on a canvas, and plays its sounds. All rules and art live in the .py files.
const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
const ROWS = 34, MIN_COLS = 91, MAX_COLS = 121;

const canvas = document.getElementById("screen");
const ctx = canvas.getContext("2d", { alpha: false });
const note = document.getElementById("note");
const say = (text) => { note.textContent = text ?? ""; note.hidden = !text; };

// --- screen -----------------------------------------------------------------
const PALETTE = [];
for (const c of ["000000", "cd0000", "00cd00", "cdcd00", "0000ee", "cd00cd", "00cdcd", "e5e5e5",
                 "7f7f7f", "ff0000", "00ff00", "ffff00", "5c5cff", "ff00ff", "00ffff", "ffffff"]) PALETTE.push("#" + c);
const STEPS = [0, 95, 135, 175, 215, 255];
for (let i = 0; i < 216; i++)
  PALETTE.push(`rgb(${STEPS[Math.floor(i / 36)]},${STEPS[Math.floor(i / 6) % 6]},${STEPS[i % 6]})`);
for (let i = 0; i < 24; i++) PALETTE.push(`rgb(${8 + i * 10},${8 + i * 10},${8 + i * 10})`);

// Block characters are drawn as rectangles so they meet with no gaps:
// [x, y, width, height] in eighths of a cell.
const Q = { tl: [0, 0, 4, 4], tr: [4, 0, 4, 4], bl: [0, 4, 4, 4], br: [4, 4, 4, 4] };
const BLOCKS = {
  "█": [[0, 0, 8, 8]], "▀": [[0, 0, 8, 4]], "▄": [[0, 4, 8, 4]], "▂": [[0, 6, 8, 2]], "▃": [[0, 5, 8, 3]],
  "▌": [[0, 0, 4, 8]], "▐": [[4, 0, 4, 8]],
  "▖": [Q.bl], "▗": [Q.br], "▘": [Q.tl], "▝": [Q.tr],
  "▙": [Q.tl, Q.bl, Q.br], "▛": [Q.tl, Q.tr, Q.bl], "▜": [Q.tl, Q.tr, Q.br], "▟": [Q.tr, Q.bl, Q.br],
};
const SHADES = { "░": 0.25, "▒": 0.5, "▓": 0.75 };

let cols = 101, cw = 8, ch = 16, font = "", boldFont = "", shown = [], lastText = "";

function layout() {
  const dpr = window.devicePixelRatio || 1;
  const W = Math.floor(innerWidth * dpr), H = Math.floor(innerHeight * dpr);
  ch = Math.max(2, Math.floor(H / ROWS));
  cw = Math.max(1, Math.round(ch / 2));
  cols = Math.max(MIN_COLS, Math.min(MAX_COLS, Math.floor(W / cw)));
  if (cols * cw > W) {                       // narrow window: shrink to fit the width
    cw = Math.max(1, Math.floor(W / cols));
    ch = cw * 2;
  }
  canvas.width = cols * cw;
  canvas.height = ROWS * ch;
  canvas.style.width = canvas.width / dpr + "px";
  canvas.style.height = canvas.height / dpr + "px";
  const family = "Menlo, Consolas, 'DejaVu Sans Mono', monospace";
  ctx.font = `100px ${family}`;
  const size = Math.min(cw / (ctx.measureText("M").width / 100), ch * 0.9);
  font = `${size}px ${family}`;
  boldFont = `bold ${font}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  shown = [];
  bridge?.resize(cols, ROWS);
  if (lastText) draw(lastText);
}

function cell(x, y, c, fg, bg, bold) {
  const px = x * cw, py = y * ch;
  ctx.fillStyle = PALETTE[bg];
  ctx.fillRect(px, py, cw, ch);
  if (c === " ") return;
  ctx.fillStyle = PALETTE[fg];
  if (BLOCKS[c]) {
    for (const [bx, by, bw, bh] of BLOCKS[c]) {
      const x0 = Math.round(bx * cw / 8), y0 = Math.round(by * ch / 8);
      ctx.fillRect(px + x0, py + y0, Math.round((bx + bw) * cw / 8) - x0, Math.round((by + bh) * ch / 8) - y0);
    }
  } else if (SHADES[c]) {
    ctx.globalAlpha = SHADES[c];
    ctx.fillRect(px, py, cw, ch);
    ctx.globalAlpha = 1;
  } else {
    ctx.save();
    ctx.beginPath();
    ctx.rect(px, py, cw, ch);
    ctx.clip();
    ctx.font = bold ? boldFont : font;
    ctx.fillText(c, px + cw / 2, py + ch / 2);
    ctx.restore();
  }
}

function draw(text) {
  lastText = text;
  const lines = text.split("\n");
  for (let y = 0; y < ROWS; y++) {
    let x = 0, fg = 7, bg = 0, bold = false;
    const put = (c) => {
      if (x >= cols) return;
      const key = c + fg + "," + bg + bold, at = y * cols + x;
      if (shown[at] !== key) { shown[at] = key; cell(x, y, c, fg, bg, bold); }
      x++;
    };
    for (const part of (lines[y] ?? "").split(/(\x1b\[[0-9;]*m)/)) {
      if (!part.startsWith("\x1b[")) { for (const c of part) put(c); continue; }
      const codes = part.slice(2, -1).split(";").map(Number);
      for (let i = 0; i < codes.length; i++) {
        if (codes[i] === 0) { fg = 7; bg = 0; bold = false; }
        else if (codes[i] === 1) bold = true;
        else if (codes[i] === 38) { fg = codes[i + 2]; i += 2; }
        else if (codes[i] === 48) { bg = codes[i + 2]; i += 2; }
      }
    }
    fg = 7; bg = 0; bold = false;
    while (x < cols) put(" ");
  }
}

// --- sound --------------------------------------------------------------------
// The same gains and fade speeds as the mixer in audio.py.
const MAX_VOICES = 10;
let ac = null, master = null, slew = null, levels = null;
const buffers = {}, loops = {}, voices = [];

function glide(param, target, perSecond) {
  const now = ac.currentTime, from = param.value;
  param.cancelScheduledValues(now);
  param.setValueAtTime(from, now);
  param.linearRampToValueAtTime(target, now + Math.max(0.01, Math.abs(target - from) / perSecond));
}

function setLevels(json) {
  levels = JSON.parse(json);
  if (!ac) return;
  glide(master.gain, levels.master, slew.master_slew);
  for (const [name, gain] of Object.entries(levels.loops)) {
    if (!loops[name]) continue;
    if (loops[name].target !== gain) { loops[name].target = gain; glide(loops[name].gain, gain, slew.loop_slew); }
  }
}

function playSound(name, gain, delay) {
  if (!ac || !buffers[name]) return;
  const src = new AudioBufferSourceNode(ac, { buffer: buffers[name] });
  src.connect(new GainNode(ac, { gain })).connect(master);
  src.onended = () => { const i = voices.indexOf(src); if (i >= 0) voices.splice(i, 1); };
  voices.push(src);
  if (voices.length > MAX_VOICES) voices.shift().stop();
  src.start(ac.currentTime + delay);
}

// Browsers only allow sound after a key or click, so this runs on the first one.
function startSound() {
  if (ac) return;
  ac = new AudioContext();
  master = new GainNode(ac, { gain: 0 });
  master.connect(ac.destination);
  const info = JSON.parse(bridge.sound_files());
  slew = info;
  for (const name of info.all) {
    fetch(`sounds/${name}.wav`).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${r.url}`);
      return r.arrayBuffer();
    }).then((b) => ac.decodeAudioData(b)).then((buffer) => {
      buffers[name] = buffer;
      if (info.loops.includes(name)) {
        const src = new AudioBufferSourceNode(ac, { buffer, loop: true });
        const gain = new GainNode(ac, { gain: 0 });
        src.connect(gain).connect(master);
        src.start();
        loops[name] = { gain: gain.gain, target: 0 };
        if (levels) setLevels(JSON.stringify(levels));
      }
    }).catch((e) => console.warn("sound", name, e));
  }
  if (levels) setLevels(JSON.stringify(levels));
}

// --- keys ---------------------------------------------------------------------
const NAMES = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down",
                Enter: "enter", Escape: "esc", Tab: "tab", Backspace: "backspace" };
const WALK = { ArrowLeft: -1, KeyA: -1, ArrowRight: 1, KeyD: 1 };
const down = new Set();

function hold() {
  let left = 0, right = 0;
  for (const code of down) { if (WALK[code] < 0) left = 1; else right = 1; }
  app?.keys.hold(right - left);
}

addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) { down.clear(); hold(); return; }   // browser shortcuts
  const name = NAMES[e.key] ?? (e.key.length === 1 ? e.key.toLowerCase() : null);
  if (!name || !app) return;
  e.preventDefault();
  startSound();
  if (!awake) wake();
  if (WALK[e.code]) { down.add(e.code); hold(); }
  if (!e.repeat || name === "backspace") app.keys.push(name);
});
addEventListener("keyup", (e) => { if (down.delete(e.code)) hold(); });
addEventListener("pointerdown", () => { if (app) { startSound(); wake(); } });
addEventListener("blur", sleep);
document.addEventListener("visibilitychange", () => { if (document.hidden) sleep(); });
addEventListener("focus", wake);
addEventListener("resize", layout);

// --- the loop -----------------------------------------------------------------
let bridge = null, app = null, awake = true, timer = 0, due = 0;

function tick() {
  const began = performance.now();
  let wait;
  try {
    wait = app.step() * 1000;
  } catch (e) {
    console.error(e);
    ac?.suspend();
    awake = false;
    app = null;
    say("Something broke, sorry. Reload the page to start again.");
    return;
  }
  // Timers run late, so aim at a steady clock rather than adding up the delays.
  due = Math.max(due, began - 50) + (performance.now() - began) + wait;
  timer = setTimeout(tick, Math.max(0, due - performance.now()));
}

function sleep() {
  if (!app || !awake) return;
  awake = false;
  clearTimeout(timer);
  down.clear();
  hold();
  ac?.suspend();
  say("Waiting for you.\nClick here to carry on.");
}

function wake() {
  if (!app || awake) return;
  awake = true;
  ac?.resume();
  say(null);
  tick();
}

async function boot() {
  if (matchMedia("(hover: none) and (pointer: coarse)").matches) {
    say("Hearthwood needs a keyboard.\nOpen this link on a computer to play.");
    return;
  }
  const [{ loadPyodide }, sources] = await Promise.all([
    import(PYODIDE + "pyodide.mjs"),
    fetch("game.json").then((r) => { if (!r.ok) throw new Error(`game.json: ${r.status}`); return r.json(); }),
  ]);
  const py = await loadPyodide({ indexURL: PYODIDE });
  py.FS.mkdirTree("/hearthwood");
  for (const [name, text] of Object.entries(sources)) py.FS.writeFile("/hearthwood/" + name, text);
  py.runPython("import sys; sys.path.insert(0, '/hearthwood')");
  bridge = py.pyimport("bridge");
  layout();
  app = bridge.start({ draw, play: playSound, levels: setLevels });
  say(null);
  tick();
  if (!document.hasFocus()) sleep();
}

boot().catch((e) => {
  console.error(e);
  say("The game couldn't load. Check your connection and reload the page.");
});
