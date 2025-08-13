// === Generalized Story Scroll Viewer ===
// Accepts ANY JSON with an array of turns like:
// [ { speaker, startTime, endTime, content, aggregated_eplk?, stateful_analysis? }, ... ]

let transcriptData = [];
let _timelineUnlocked = true;
let uniqueSpeakers = [];
let speakerColor = new Map(); // name -> glow color
let _raf = null, _lastY = 0;


const DEFAULT_PANEL_POS = { top: 0, left: 0 };
const DEFAULT_VECTOR_POS = { top: 100, right: 150 };
const NARRATOR_NAMES = new Set(["narrator", "voiceover", "narration"]); // excluded from roster

// Particle animation state for vector field
const FLOW = { rafId: null, traceId: null, particles: [], segments: [], speedBase: 0.008 };

// Timeline reveal control
let timelineRevealed = false;
let skipNextTimelineAutoscroll = false;
const REVEAL_SECONDS = 5;

const PRESTART_SECONDS = 5;
let timelineStarted = false;

// Small delay so narrator appears after speaker bubble disappears
const NARRATOR_EPS = 0.2;  // seconds
let timelineUnlocked = false;  // reveal timeline after 5s scroll
let timelineJustRevealed = false;

// Utilities
function stopParticles() {
  if (FLOW.rafId) cancelAnimationFrame(FLOW.rafId);
  FLOW.rafId = null;
  FLOW.traceId = null;
  FLOW.particles = [];
  FLOW.segments = [];
}
function normalize(vec) {
  const mag = Math.hypot(vec[0], vec[1]);
  return mag === 0 ? [0, 0] : [vec[0] / mag, vec[1] / mag];
}
function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
function formatTime(seconds) {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
}
function initials(name) {
  if (!name) return "?";

  // Support "Name (Role)" format — strip parentheses for initials
  const cleaned = String(name).replace(/\(.*?\)/g, "").trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
function hashColor(name) {
  // deterministic pastel-ish color based on name
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  const hue = h % 360;
  const sat = 70;
  const light = 60;
  return `hsl(${hue} ${sat}% ${light}%)`;
}
function isNarratorName(name) {
  if (!name) return false;
  return NARRATOR_NAMES.has(String(name).trim().toLowerCase());
}

// Data Loading
async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  return res.json();
}
function readFileAsJSON(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try { resolve(JSON.parse(reader.result)); }
      catch (e) { reject(e); }
    };
    reader.onerror = reject;
    reader.readAsText(file);
  });
}

// Build roster dynamically
function buildRoster(names) {
  const top = document.getElementById("roster-top");
  const bottom = document.getElementById("roster-bottom");
  top.innerHTML = "";
  if (bottom) bottom.innerHTML = ""; // just in case, but we're not using it now

  names.forEach(name => {
    const card = document.createElement("div");
    card.className = "speaker-card";

    const avatar = document.createElement("div");
    avatar.className = "speaker-image";
    avatar.dataset.speaker = name;
    avatar.style.setProperty("--glow", speakerColor.get(name) || "#b58fff");
    avatar.style.background = "#fff";
    avatar.textContent = initials(name);

    const label = document.createElement("div");
    label.className = "speaker-name";
    label.textContent = name;

    card.appendChild(avatar);
    card.appendChild(label);
    top.appendChild(card);
  });
}


// Align bubble tail to a speaker avatar
function alignTailToSpeaker(speakerName) {
  const bubble = document.getElementById("main-bubble");
  const tail = document.getElementById("speech-tail");
  const els = document.querySelectorAll(`.speaker-image[data-speaker="${CSS.escape(speakerName)}"]`);
  if (!bubble || !tail) return;

  // If narrator or no avatar, center the tail
  if (!els.length || isNarratorName(speakerName)) {
    const bubbleRect = bubble.getBoundingClientRect();
    const center = bubbleRect.width / 2;
    tail.style.left = `${center - 16}px`; // triangle half-width
    return;
  }
  const avatarRect = els[0].getBoundingClientRect();
  const bubbleRect = bubble.getBoundingClientRect();
  const avatarCenterX = avatarRect.left + avatarRect.width / 2;
  const leftPx = avatarCenterX - bubbleRect.left - 0; // align triangle apex under avatar center
  tail.style.left = `${leftPx - 16}px`; // offset by half tail base
}

// Vector caption helpers
let _captionEl = null;
function ensureVectorCaption() {
  const panel = document.getElementById("vector-panel");
  const container = document.getElementById("vector-container");
  if (!panel || !container) return null;

  if (!_captionEl) {
    _captionEl = document.createElement("div");
    _captionEl.id = "vector-caption";
    panel.insertBefore(_captionEl, container);
  }
  requestAnimationFrame(() => {
    const capH = _captionEl.offsetHeight || 40;
    container.style.height = `calc(100% - ${capH}px)`;
  });
  return _captionEl;
}
function describeTurnForCaption(turn) {
  const e = turn.aggregated_eplk?.ethos  ?? 0.5;
  const l = turn.aggregated_eplk?.logos  ?? 0.5;
  const p = turn.aggregated_eplk?.pathos ?? 0.5;
  const k = turn.aggregated_eplk?.kairos ?? 0.5;

  const strength = e >= 0.7 ? "strong" : e >= 0.5 ? "moderate" : "light";
  const urgency  = k >= 0.7 ? "high" : k >= 0.5 ? "medium" : "low";

  const xDir = l > 0.55 ? "clear reasoning" : l < 0.45 ? "weaker reasoning" : "balanced reasoning";
  const yDir = p > 0.55 ? "emotional appeal" : p < 0.45 ? "matter-of-fact tone" : "neutral tone";

  const toward = (xDir.includes("balanced") && yDir.includes("neutral"))
    ? "a neutral stance"
    : `${xDir}${yDir.includes("neutral") ? "" : " & " + yDir}`;

  return `${turn.speaker}: ${strength} credibility, ${urgency} urgency. Flow drifts toward ${toward}.`;
}
function showVectorCaption(turn) {
  const cap = ensureVectorCaption();
  if (!cap) return;
  cap.textContent = describeTurnForCaption(turn);
}

/* ============================================
   Timing Estimator for transcripts without times
   - Fills startTime/endTime (and turn) if missing
   - Uses words-per-minute + punctuation micro-pauses
   ============================================ */

function estimateTranscriptTimings(data, options = {}) {
  const cfg = {
    defaultWPM: 120,                 // average speaking rate
    perSpeakerWPM: {},               // e.g., { Alice: 165, Bob: 140 }
    minTurnSec: 0.9,                 // minimum time to show any turn
    maxTurnSec: 30,                  // hard cap for very long text
    pauses: {                        // micro-pauses added to base duration
      period: 0.35,                  // . ! ?
      comma: 0.15,                   // , ;
      newline: 0.45,                 // line breaks
    },
    gapBetweenTurns: 0.15,           // tiny spacing between turns
    ...options
  };

  const wordCount = (s) => (s || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean).length;

  const baseDuration = (text, wpm) => {
    const words = wordCount(text);
    // base from words
    let sec = words / (Math.max(60, wpm) / 60); // wpm -> wps -> seconds
    // micro-pauses from punctuation
    const t = text || "";
    const periods = (t.match(/[.!?]/g) || []).length;
    const commas  = (t.match(/[,;:]/g) || []).length;
    const newlines = (t.match(/\n+/g) || []).length;
    sec += periods * cfg.pauses.period + commas * cfg.pauses.comma + newlines * cfg.pauses.newline;

    // clamp to reasonable bounds
    if (words === 0) sec = Math.min(sec, 0.5);
    sec = Math.max(cfg.minTurnSec, Math.min(cfg.maxTurnSec, sec));
    return sec;
  };

  // clone shallow to avoid mutating original reference
  const out = data.map((t, i) => ({ ...t, turn: t.turn ?? i }));

  let prevEnd = 0;

  for (let i = 0; i < out.length; i++) {
    const t = out[i];
    const isNarrator = t.speaker && /narrator/i.test(t.speaker);
    const wpm = cfg.perSpeakerWPM[t.speaker] ?? (isNarrator ? cfg.defaultWPM + 5 : cfg.defaultWPM);

    const hasStart = Number.isFinite(t.startTime);
    const hasEnd   = Number.isFinite(t.endTime);

    // If both start & end exist, just trust them and move on.
    if (hasStart && hasEnd) {
      // keep times monotonic if previous end drifts after start
      if (t.startTime < prevEnd) t.startTime = prevEnd;
      if (t.endTime <= t.startTime) t.endTime = t.startTime + cfg.minTurnSec;
      prevEnd = t.endTime + cfg.gapBetweenTurns;
      continue;
    }

    // If only start exists -> estimate duration
    if (hasStart && !hasEnd) {
      const dur = baseDuration(t.text || "", wpm);
      t.endTime = Math.max(t.startTime + cfg.minTurnSec, t.startTime + dur);
      prevEnd = t.endTime + cfg.gapBetweenTurns;
      continue;
    }

    // If only end exists -> back-compute a start (but don't overlap previous)
    if (!hasStart && hasEnd) {
      const dur = baseDuration(t.text || "", wpm);
      const startGuess = t.endTime - dur;
      t.startTime = Math.max(prevEnd, startGuess);
      if (t.startTime >= t.endTime) t.endTime = t.startTime + cfg.minTurnSec;
      prevEnd = t.endTime + cfg.gapBetweenTurns;
      continue;
    }

    // Neither start nor end exist -> compute both
    const dur = baseDuration(t.text || "", wpm);
    t.startTime = prevEnd;
    t.endTime = t.startTime + dur;
    prevEnd = t.endTime + cfg.gapBetweenTurns;
  }

  return out;
}

// MAIN: set up app after we have transcriptData
function setupApp() {
  // 0) Fill in any missing startTime/endTime/turn using the estimator
  transcriptData = estimateTranscriptTimings(transcriptData, {
    defaultWPM: 100,
    // perSpeakerWPM: { Alice: 165, Bob: 140 }, // optional
    minTurnSec: 0.9,
    maxTurnSec: 30,
    gapBetweenTurns: 0.15
  });

  // 1) Unique speakers from data (exclude narrator-like)
  const nameSet = new Set();
  transcriptData.forEach(t => {
    if (!t || !t.speaker) return;
    const s = String(t.speaker).trim();
    if (!s) return;
    if (isNarratorName(s)) return;
    nameSet.add(s);
  });
  uniqueSpeakers = Array.from(nameSet);

  // 2) Color map
  uniqueSpeakers.forEach(n => speakerColor.set(n, hashColor(n)));

  // 3) Build roster
  buildRoster(uniqueSpeakers);

  // 4) Populate turn dropdown
  const turnSelect = document.getElementById("turn-select");
  turnSelect.innerHTML = "";
  transcriptData.forEach((turn, i) => {
    const opt = document.createElement("option");
    opt.value = i;
    opt.textContent = `Turn ${i}: ${turn.speaker ?? "(unknown)"}`;
    turnSelect.appendChild(opt);
  });
  turnSelect.addEventListener("change", (e) => {
    const selectedTurn = parseInt(e.target.value);
    const turn = transcriptData[selectedTurn];
    if (!turn) return;
    const y = Math.max(0, (turn.startTime ?? 0) * 100);
    window.scrollTo({ top: y, behavior: 'smooth' });
  });

  // 5) Build narrator boxes into #narration-layer
  function buildNarrationBoxes() {
    const layer = document.getElementById("narration-layer");
    if (!layer) return;
    layer.innerHTML = "";
    transcriptData.forEach((turn) => {
      if (!isNarratorName(turn.speaker)) return;
      const box = document.createElement("div");
      box.className = "narration-box";
      const topPx = Math.max(0, (turn.startTime ?? 0) * 100) + 30;
      box.style.top = `${topPx}px`;
      box.dataset.start = String(turn.startTime ?? 0);
      box.dataset.end = String(turn.endTime ?? ((turn.startTime ?? 0) + 1));
      box.innerHTML = `${turn.content ?? ""}`;
      layer.appendChild(box);
    });
  }
  buildNarrationBoxes();

  // 6) Build timeline markers + scroll space
  const timelineContainer = document.getElementById("timeline");
  const scrollMarkers = document.getElementById("scroll-markers");
  const scrollSpace = document.getElementById("scroll-space");
  const lastEnd = Math.ceil(Math.max(...transcriptData.map(t => t.endTime ?? 0), 0));
  const pxPerSecond = 100;
  timelineContainer.innerHTML = "";
  scrollMarkers.innerHTML = "";

  for (let sec = 0; sec <= lastEnd; sec++) {
    const timeDiv = document.createElement("div");
    timeDiv.className = "time-second";
    timeDiv.id = `time-${sec}`;
    timeDiv.textContent = formatTime(sec);
    timelineContainer.appendChild(timeDiv);

    const marker = document.createElement("div");
    marker.className = "scroll-marker";
    marker.dataset.second = sec;
    scrollMarkers.appendChild(marker);
  }

  // Height so that final second is at the very bottom of viewport
  const viewportHeight = window.innerHeight;
  const totalHeight = (lastEnd * pxPerSecond) + viewportHeight;
  scrollSpace.style.height = `${totalHeight}px`;

  // 7) Intro fade out
  window.addEventListener("scroll", () => {
    const intro = document.getElementById("intro-screen");
    if (window.scrollY > 50) intro.classList.add("hidden");
  }, { passive: true });

  // 8) Click handlers for speakers
  setupSpeakerClicks();

  // 9) Main scroll handler
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll(); // initialize UI once
}


// Keep tail alignment correct on resize
window.addEventListener("resize", () => {
  const sec = Math.floor(window.scrollY / 100);
  const currentTurn = transcriptData.find(t =>
    sec >= (t.startTime ?? 0) && sec < (t.endTime ?? Infinity)
  );
  if (currentTurn && !isNarratorName(currentTurn.speaker)) {
    placeBubbleNearSpeaker(currentTurn.speaker);
  }
});

function placeBubbleNearSpeaker(speakerName) {
  const bubble = document.getElementById("main-bubble");
  const tail   = document.getElementById("speech-tail");
  if (!bubble || !tail) return;

  // Try to find that speaker's avatar
  const avatar = document.querySelector(`.speaker-image[data-speaker="${CSS.escape(speakerName)}"]`);
  const pad = 12; // space between avatar and bubble

  // If we have an avatar, anchor bubble under it; else fall back to centered bottom
  if (avatar) {
    const a = avatar.getBoundingClientRect();

    // force "floating" placement (not bottom-centered)
    bubble.style.bottom = "auto";
    bubble.style.transform = "none";

    // we need bubble width to clamp left; if not rendered yet, guess 320
    const bw = bubble.offsetWidth || 320;

    // left: center bubble under avatar, but keep inside viewport
    let left = (a.left + a.width / 2) - (bw / 2);
    left = Math.max(8, Math.min(left, window.innerWidth - bw - 8));
    bubble.style.left = `${Math.round(left)}px`;

    // top: just below avatar (closer to the speaker, like your screenshots)
    const top = Math.max(60, a.bottom + pad);
    bubble.style.top = `${Math.round(top)}px`;

    // put the tail under avatar center
    const tailCenterX = (a.left + a.width / 2) - left;
    tail.style.left = `${Math.round(tailCenterX - 10)}px`; // 10 = half tail base
    tail.style.top = `-10px`;
  } else {
    // fallback to your original bottom-centered bubble
    bubble.style.top = "auto";
    bubble.style.left = "50%";
    bubble.style.bottom = "20px";
    bubble.style.transform = "translateX(-50%)";
    tail.style.left = `${(bubble.offsetWidth / 2) - 10}px`;
  }
}


function onScroll() {
  if (!Array.isArray(transcriptData) || !transcriptData.length) return;

  // 1) Determine current second from scroll position (100px per second)
  let currentSecond = Math.max(0, Math.floor(window.scrollY / 100));

  // 2) Resolve the currentTurn FIRST (so we can safely use it below)
  const sec = currentSecond;
  const currentTurn = transcriptData.find(turn =>
    sec >= (turn.startTime ?? 0) && sec < (turn.endTime ?? Infinity)
  );

  // 3) Timeline rendering (always visible once unlocked)
  const timeEls = document.querySelectorAll(".time-second");
  const timelineEl = document.getElementById("timeline");
  const isNarr = currentTurn && isNarratorName(currentTurn.speaker);

  // Dim timeline if narrator is speaking
  if (isNarr) {
    timelineEl.classList.add("dimmed");
  } else {
    timelineEl.classList.remove("dimmed");
  }

  if (!_timelineUnlocked) {
    // Hidden until user scrolls 5s
    timeEls.forEach((el) => el.classList.remove("active"));
  } else {
    // Keep the list moving to currentSecond even for narrator (no highlight then)
    const currentEl = document.getElementById(`time-${currentSecond}`);
    if (currentEl) currentEl.scrollIntoView({ block: 'center', behavior: 'auto' });
    if (isNarr) {
      timeEls.forEach((el) => el.classList.remove("active"));
    } else {
      timeEls.forEach((el, idx) => {
        el.classList.toggle("active", idx === currentSecond);
      });
    }
  }

  // 4) Update bubble / progress / avatar highlight
  const bubble = document.getElementById("main-bubble");
  const bubbleText = document.getElementById("bubble-text");
  const speechTail = document.getElementById("speech-tail");
  const scrollBar = document.getElementById("bubble-scroll-bar");
  const scrollFill = document.getElementById("bubble-scroll-fill");
  const turnSelect = document.getElementById("turn-select");

  if (currentTurn) {
    const turnIndex = transcriptData.findIndex(t => t === currentTurn);
    document.getElementById("turn-indicator").textContent = `Turn ${turnIndex}`;
    turnSelect.value = turnIndex.toString();

    // Show content
    const narrMode = isNarratorName(currentTurn.speaker);
    if (narrMode) {
      bubble.style.display = "none";
    } else {
      bubble.style.display = "block";
      bubble.classList.remove("narration");
      bubbleText.innerHTML = `<strong>${currentTurn.speaker ?? "?"}</strong> ${currentTurn.content ?? ""}`;
    }

    // Highlight active speaker avatar
    document.querySelectorAll('.speaker-image').forEach(img => img.classList.remove('speaking'));
    if (!narrMode) {
      document.querySelectorAll(`.speaker-image[data-speaker="${CSS.escape(currentTurn.speaker)}"]`).forEach(img => {
        img.classList.add('speaking');
      });
    }

    // Bubble progress (hide for narrator)
    const dur = (currentTurn.endTime ?? 0) - (currentTurn.startTime ?? 0);
    const elapsed = sec - (currentTurn.startTime ?? 0);
    const percent = dur > 0 ? Math.max(0, Math.min(1, elapsed / dur)) : 0;
    scrollBar.style.display = (!narrMode && dur > 0) ? "block" : "none";
    scrollFill.style.width = `${percent * 100}%`;

    // Align tail only when bubble is visible for speakers
    if (!isNarratorName(currentTurn.speaker)) { placeBubbleNearSpeaker(currentTurn.speaker ?? ""); }

    // Vector panel auto-update if open
    const vectorPanel = document.getElementById("vector-panel");
    if (vectorPanel.style.display === "flex") {
      document.getElementById("vector-speaker-name").textContent = `${currentTurn.speaker ?? "?"} Vector (Turn ${turnIndex})`;
      renderVector(currentTurn);
    }

    // Auto-update open speaker panel to current turn's speaker
    const panel = document.getElementById("speaker-info-panel");
    if (panel.classList.contains("active")) {
      populatePanel(currentTurn, "demographics");
    }

    // Vector caption
    showVectorCaption(currentTurn);

  // Smooth update via rAF using pixel-based progress
_lastY = window.scrollY;
if (!_raf) _raf = requestAnimationFrame(_updateNarrationPositions);

  } else {
    // No active turn
    bubble.style.display = "none";
    scrollBar.style.display = "none";
    scrollFill.style.width = "0%";
    document.querySelectorAll('.speaker-image').forEach(img => img.classList.remove('speaking'));
  }
}

// Auto-resize Plotly when the vector panel is resized by the user
const vectorPanel = document.getElementById('vector-panel');
const vectorContainer = document.getElementById('vector-container');

if (window.ResizeObserver && vectorPanel && vectorContainer) {
  const ro = new ResizeObserver(() => {
    try { window.Plotly && window.Plotly.Plots.resize(vectorContainer); } catch {}
  });
  ro.observe(vectorPanel);
}


// Panel population (stateful_analysis optional)
function populatePanel(turn, section = "demographics") {
  const panel    = document.getElementById("speaker-info-panel");
  const nameEl   = document.getElementById("speaker-name");
  const contentEl= document.getElementById("panel-content");

  const speakerName = turn.speaker ?? "(unknown)";
  const turnIndex = transcriptData.findIndex(t => t === turn);
  nameEl.textContent = `${speakerName} (Turn ${turnIndex})`;

  const keyMap = {
    demographics: "stateful_demographics",
    psychographics: "stateful_psychographics",
    environment: "stateful_environment",
    mental: "stateful_mental_metabolism"
  };
  let output = "No data available.";

  if (turn.stateful_analysis) {
    const selected = turn.stateful_analysis[keyMap[section]];
    if (selected && typeof selected === "object") {
      output = Object.entries(selected)
        .map(([k, v]) => `<div><strong>${k.replace(/_/g, ' ')}:</strong> ${v}</div>`)
        .join("");
    }
  }
  contentEl.innerHTML = output;

  panel.classList.add("active");
  panel.dataset.turnIndex = String(turnIndex);
  panel.dataset.speaker = speakerName;

  document.querySelectorAll(".tabs button").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === section);
  });
}

// Speakers click/setup
function setupSpeakerClicks() {
  document.querySelectorAll(".speaker-image").forEach(img => {
    img.addEventListener("click", () => {
      const speaker = img.dataset.speaker;
      const currentScrollY = window.scrollY;
      const screenSeconds = Math.floor(currentScrollY / 100);

      // Latest past turn for this speaker
      const latest = transcriptData
        .filter(t => t.speaker === speaker && Math.floor(t.startTime ?? 0) <= screenSeconds)
        .sort((a, b) => (b.startTime ?? 0) - (a.startTime ?? 0))[0];

      if (!latest) return;
      populatePanel(latest, "demographics");

      const vecPanel = document.getElementById("vector-panel");
      vecPanel.style.display = "flex";
      vecPanel.classList.remove("minimized"); // ensure full view when opening
      const minBtn = document.getElementById("minimize-vector");
      if (minBtn) minBtn.textContent = "−";

      const turnIndex = transcriptData.findIndex(t => t === latest);
      document.getElementById("vector-speaker-name").textContent = `${speaker} Vector (Turn ${turnIndex})`;
      renderVector(latest);
      showVectorCaption(latest);

      // ensure Plotly sizes correctly after showing the panel
      const container = document.getElementById("vector-container");
      if (window.Plotly && container) {
        requestAnimationFrame(() => {
          try { window.Plotly.Plots.resize(container); } catch {}
        });
      }
    });
  });

  // Tab switching
  document.querySelectorAll(".tabs button").forEach(btn => {
    btn.addEventListener("click", () => {
      const panel = document.getElementById("speaker-info-panel");
      const idx = parseInt(panel.dataset.turnIndex, 10);
      if (!Number.isNaN(idx) && transcriptData[idx]) {
        populatePanel(transcriptData[idx], btn.dataset.tab);
      }
    });
  });

  // Close/minimize (speaker panel)
  document.getElementById("close-panel").addEventListener("click", () => {
    const panel = document.getElementById("speaker-info-panel");
    panel.classList.remove("active", "minimized");
    panel.style.top = DEFAULT_PANEL_POS.top + "px";
    panel.style.left = DEFAULT_PANEL_POS.left + "px";
  });
  document.getElementById("minimize-panel").addEventListener("click", () => {
    const panel = document.getElementById("speaker-info-panel");
    panel.classList.toggle("minimized");
    const btn = document.getElementById("minimize-panel");
    btn.textContent = panel.classList.contains("minimized") ? "➕" : "−";
  });

  // Close (vector panel)
  document.getElementById("close-vector").addEventListener("click", () => {
    const panel = document.getElementById("vector-panel");
    panel.style.display = "none";
    panel.classList.remove("minimized");
    panel.style.top = DEFAULT_VECTOR_POS.top + "px";
    panel.style.right = DEFAULT_VECTOR_POS.right + "px";
    panel.style.left = "";
    legendBox.style.display = "none";
    toggleLegendsBtn.textContent = "Show Legends";
    legendBox.style.top = "160px";
    legendBox.style.left = "";
    legendBox.style.right = "160px";
  });

  // Minimize/restore (vector panel) — header-only minimized, resize Plotly on restore
  document.getElementById("minimize-vector").addEventListener("click", () => {
    const panel = document.getElementById("vector-panel");
    const container = document.getElementById("vector-container");
    const minimized = panel.classList.toggle("minimized");
    const btn = document.getElementById("minimize-vector");
    btn.textContent = minimized ? "➕" : "−";

    // When expanding back, let Plotly recompute sizes after CSS applies
    if (!minimized && window.Plotly && container) {
      requestAnimationFrame(() => {
        try { window.Plotly.Plots.resize(container); } catch {}
      });
    }
  });

  makeDraggable(
    document.getElementById("speaker-info-panel"),
    document.querySelector("#speaker-info-panel .panel-header")
  );
  makeDraggable(
    document.getElementById("vector-panel"),
    document.querySelector("#vector-panel .vector-header")
  );
}


// Draggable helper
function makeDraggable(panel, handle) {
  let isDragging = false, offsetX = 0, offsetY = 0;
  handle.style.cursor = 'move';
  handle.addEventListener('mousedown', (e) => {
    isDragging = true;
    const rect = panel.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
    panel.style.position = 'fixed';
    panel.style.zIndex = 1001;
    document.body.style.userSelect = 'none';
  });
  document.addEventListener('mousemove', (e) => {
    if (isDragging) {
      panel.style.left = `${e.clientX - offsetX}px`;
      panel.style.top  = `${e.clientY - offsetY}px`;
    }
  });
  document.addEventListener('mouseup', () => {
    isDragging = false;
    document.body.style.userSelect = '';
  });
}

// Legend controls (kept from previous)
const legendBox = document.getElementById("legend-box");
const toggleLegendsBtn = document.getElementById("toggle-legends");
toggleLegendsBtn.addEventListener("click", () => {
  if (legendBox.style.display === "none" || legendBox.style.display === "") {
    legendBox.style.display = "block";
    toggleLegendsBtn.textContent = "Close Legends";
  } else {
    legendBox.style.display = "none";
    toggleLegendsBtn.textContent = "Show Legends";
    legendBox.style.top = "160px";
    legendBox.style.left = "";
    legendBox.style.right = "160px";
  }
});
legendBox.addEventListener("mousedown", function (e) {
  const offsetX = e.clientX - legendBox.getBoundingClientRect().left;
  const offsetY = e.clientY - legendBox.getBoundingClientRect().top;
  function onMouseMove(eMove) {
    legendBox.style.left = `${eMove.clientX - offsetX}px`;
    legendBox.style.top = `${eMove.clientY - offsetY}px`;
    legendBox.style.right = "auto";
  }
  function onMouseUp() {
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
  }
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
});
(function setFriendlyLegend() {
  const content = document.querySelector("#legend-box .legend-content");
  if (!content) return;
  content.innerHTML = `
    <p><strong>Arrows = Persuasion flow</strong> (where the message tries to move the audience)</p>
    <p><strong>Arrow length = Credibility strength</strong> (Ethos)</p>
    <p><strong>Color = Timing/urgency</strong> (Kairos): cool = low, warm = high</p>
    <p><strong>X-axis (Logos):</strong> ← weaker reasoning | → clearer reasoning</p>
    <p><strong>Y-axis (Pathos):</strong> ↓ matter-of-fact tone | ↑ emotional appeal</p>
  `;
})();

// Vector rendering (unchanged core logic, generalized)
function renderVector(turn) {
  if (typeof stopParticles === "function") stopParticles();

  const containerId = "vector-container";
  const container = document.getElementById(containerId);
  if (!container) return;

  ensureVectorCaption();
  showVectorCaption(turn);

  const colorScale = (value) => `rgba(${Math.round(255 * value)}, 0, ${Math.round(255 * (1 - value))}, 0.9)`;

  const gridSize = 10;
  const half = (gridSize - 1) / 2;
  const logos  = turn.aggregated_eplk?.logos  ?? 0.5;
  const pathos = turn.aggregated_eplk?.pathos ?? 0.5;
  const ethos  = turn.aggregated_eplk?.ethos  ?? 0.5;
  const kairos = turn.aggregated_eplk?.kairos ?? 0.5;
  const arrowLengthScale = 2;
  const arrowColor = colorScale(kairos);

  const arrows = [];
  const arrowHeads = { type: "scatter", mode: "markers", x: [], y: [], marker: { symbol: "triangle-up", size: 6, color: [] }, text: [], hoverinfo: "text" };

  // field
  const alpha = 0.4;
  const target = [5, 0];

  for (let i = 0; i < gridSize; i++) {
    for (let j = 0; j < gridSize; j++) {
      const cx = j - half;
      const cy = (gridSize - 1 - i) - half;

      const radial = normalize([target[0] - cx, target[1] - cy]);
      const swirl  = normalize([-cy, cx]);

      const vx = ethos * ((1 - alpha) * radial[0] + alpha * swirl[0]);
      const vy = ethos * ((1 - alpha) * radial[1] + alpha * swirl[1]);

      const x0 = cx, y0 = cy;
      const x1 = x0 + arrowLengthScale * logos * vx;
      const y1 = y0 + arrowLengthScale * logos * vy;

      arrows.push({ type: "scatter", mode: "lines", x: [x0, x1], y: [y0, y1], line: { width: 2, color: arrowColor }, hoverinfo: "skip" });

      arrowHeads.x.push(x1); arrowHeads.y.push(y1);
      arrowHeads.marker.color.push(arrowColor);
      arrowHeads.text.push(
        `Pos: (${cx}, ${cy})<br>` +
        `Vector: (${vx.toFixed(2)}, ${vy.toFixed(2)})<br>` +
        `Ethos: ${ethos.toFixed(2)}<br>` +
        `Pathos: ${pathos.toFixed(2)}<br>` +
        `Logos: ${logos.toFixed(2)}<br>` +
        `Kairos: ${kairos.toFixed(2)}`
      );
    }
  }

  const quadrantLines = {
    type: "scatter", mode: "lines+text",
    x: [-6, 6, null, 0, 0], y: [0, 0, null, -6, 6],
    text: ["← Invalid", "→ Valid", "", "↓ CBC", "↑ Abstain"],
    textposition: "top right", textfont: { size: 14, color: "black" },
    line: { color: "#aaa", dash: "dot" }, hoverinfo: "skip"
  };
  const speakerDot = { type: "scatter", mode: "markers", x: [0], y: [0], marker: { size: 10, color: "red", symbol: "circle" }, text: ["Speaker Origin"], hoverinfo: "text" };
  const colorbarLegend = {
    type: "scatter", x: [null], y: [null], mode: "markers",
    marker: { size: 0.01, color: [0, 1], colorscale: [[0,'rgb(0,0,255)'], [1,'rgb(255,0,0)']],
      colorbar: { title: "Kairos (Timing)", thickness: 12, len: 0.6, tickvals: [0,0.5,1], ticktext: ["Low","Med","High"], outlinewidth: 1 },
      showscale: true
    },
    hoverinfo: "skip"
  };

  const xMin = -half - 1, xMax = half + 1;
  const yMin = -half - 1, yMax = half + 1;

  Plotly.newPlot(containerId, [
    ...arrows, arrowHeads, quadrantLines, speakerDot, colorbarLegend
  ], {
    width: 350,
    height: 350,
    margin: { t: 30, b: 40, l: 40, r: 40 },
    title: { text: `${turn.speaker ?? "?"} Vector (Turn ${transcriptData.indexOf(turn)})`, font: { size: 16 } },
    xaxis: { range: [xMin, xMax], zeroline: false, title: "Logos",  showgrid: false },
    yaxis: { range: [yMin, yMax], scaleanchor: "x", zeroline: false, title: "Pathos", showgrid: false },
    showlegend: false,
  });

  // Particles following field
  const N = 90;
  const particleColor = `rgba(${Math.round(255 * (turn.aggregated_eplk?.kairos ?? 0.5))}, 0, ${Math.round(255 * (1 - (turn.aggregated_eplk?.kairos ?? 0.5)))}, 0.7)`;
  const particlesX = new Array(N);
  const particlesY = new Array(N);
  function spawnEdge() {
    if (Math.random() < 0.65) return { x: xMin + 0.2, y: yMin + Math.random() * (yMax - yMin) };
    return { x: xMin + Math.random() * (xMax - xMin), y: yMin + 0.2 };
  }
  FLOW.particles = [];
  for (let i = 0; i < N; i++) {
    const p0 = spawnEdge();
    const jitter = (Math.random() - 0.5) * 0.02;
    const x = p0.x + jitter, y = p0.y + jitter;
    particlesX[i] = x; particlesY[i] = y;
    FLOW.particles.push({ x, y, age: 0 });
  }
  Plotly.addTraces(containerId, [{
    type: "scatter", mode: "markers", x: particlesX, y: particlesY,
    marker: { size: 2.5, color: particleColor, opacity: 0.85 }, hoverinfo: "skip", showlegend: false
  }]);
  const gd = container;
  FLOW.traceId = gd.data.length - 1;

  const baseStep = 0.035;
  const stepScale = (0.6 + 0.8 * (turn.aggregated_eplk?.kairos ?? 0.5)) * (0.7 + 0.6 * (turn.aggregated_eplk?.logos ?? 0.5));
  const fieldVector = (x, y) => {
    const ethos = turn.aggregated_eplk?.ethos ?? 0.5;
    const alpha = 0.4;
    const target = [5, 0];
    const radial = normalize([target[0] - x, target[1] - y]);
    const swirl  = normalize([-y, x]);
    const vx = ethos * ((1 - alpha) * radial[0] + alpha * swirl[0]);
    const vy = ethos * ((1 - alpha) * radial[1] + alpha * swirl[1]);
    return [vx, vy];
  };
  function respawn(p) { const s = spawnEdge(); p.x = s.x; p.y = s.y; p.age = 0; }

  const animate = () => {
    const xs = new Array(N);
    const ys = new Array(N);
    for (let i = 0; i < N; i++) {
      const p = FLOW.particles[i];
      let [vx, vy] = fieldVector(p.x, p.y);
      const n = Math.hypot(vx, vy);
      if (n > 1e-6) { vx /= n; vy /= n; }
      const jitter = 0.003 * (Math.random() - 0.5);
      p.x += (baseStep * stepScale) * vx + jitter;
      p.y += (baseStep * stepScale) * vy + jitter;
      p.age++;
      if (p.x < xMin - 0.5 || p.x > xMax + 0.5 || p.y < yMin - 0.5 || p.y > yMax + 0.5 || p.age > 600) {
        respawn(p);
      }
      xs[i] = clamp(p.x, xMin - 1, xMax + 1);
      ys[i] = clamp(p.y, yMin - 1, yMax + 1);
    }
    Plotly.restyle(containerId, { x: [xs], y: [ys] }, [FLOW.traceId]);
    FLOW.rafId = requestAnimationFrame(animate);
  };
  FLOW.rafId = requestAnimationFrame(animate);
}

// ========= Bootstrapping: load JSON from URL param or file =========
async function bootstrap() {
  const statusEl = document.getElementById("data-status");
  const urlParam = new URLSearchParams(location.search).get("data");

  try {
    if (urlParam) {
      statusEl.textContent = `Loading ${urlParam} ...`;
      transcriptData = await fetchJSON(urlParam);
    } else {
      // Fallback: try a local file named data.json, else ask user to load
      try {
        transcriptData = await fetchJSON("data.json");
        statusEl.textContent = "Loaded data.json";
      } catch {
        // Last chance fallback: try the old debate file if present
        try {
          transcriptData = await fetchJSON("trump_harris_final.json");
          statusEl.textContent = "Loaded trump_harris_final.json";
        } catch {
          statusEl.textContent = "Waiting for JSON (use URL or local file)...";
          transcriptData = [];
        }
      }
    }
  } catch (e) {
    console.error(e);
    statusEl.textContent = `Error: ${e.message}`;
    transcriptData = [];
  }

  if (Array.isArray(transcriptData) && transcriptData.length) {
    setupApp();
  }
}

// Local file input
document.getElementById("json-file").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  const statusEl = document.getElementById("data-status");
  if (!file) return;
  try {
    const data = await readFileAsJSON(file);
    transcriptData = data;
    statusEl.textContent = `Loaded ${file.name}`;
    setupApp();
  } catch (err) {
    statusEl.textContent = `Error reading file: ${err.message}`;
  }
});
// URL loader
document.getElementById("load-url-btn").addEventListener("click", async () => {
  const input = document.getElementById("json-url");
  const statusEl = document.getElementById("data-status");
  const url = input.value.trim();
  if (!url) return;
  try {
    statusEl.textContent = `Loading ${url} ...`;
    const data = await fetchJSON(url);
    transcriptData = data;
    statusEl.textContent = `Loaded ${url}`;
    setupApp();
  } catch (err) {
    statusEl.textContent = `Error loading ${url}: ${err.message}`;
  }
});

// Kick off
bootstrap();


// Pixel-smooth narrator motion (bottom -> top)
function _updateNarrationPositions() {
  _raf = null;
  const y = _lastY;
  document.querySelectorAll('.narration-box').forEach(box => {
    const sSec = parseFloat(box.dataset.start || '0');
    const eSec = parseFloat(box.dataset.end   || (sSec + 1));
    const sPx = sSec * 100;
    const ePx = eSec * 100;
    const durPx = Math.max(1, ePx - sPx);
    const p = Math.min(1, Math.max(0, (y - sPx) / durPx)); // 0..1 across window
    if (p > 0 && p < 1) {
      if (!box._h) box._h = box.getBoundingClientRect().height;
      const travel = Math.max(0, window.innerHeight - box._h - 40);
      box.classList.add('active', 'moving');
      box.style.position = 'fixed';
      box.style.left = '50%';
      box.style.bottom = '20px';
      box.style.top = 'auto';
      box.style.transform = `translate3d(-50%, ${-p * travel}px, 0)`;
    } else {
      box.classList.remove('moving');
      box.classList.toggle('active', false);
      box.style.position = 'absolute';
      box.style.left = '50%';
      box.style.bottom = 'auto';
      box.style.top = `${Math.max(0, (sSec * 100)) + 30}px`;
      box.style.transform = 'translate(-50%, 12vh)';
    }
  });
}
