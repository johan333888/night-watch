// Night Watch — a gamified Psychomotor Vigilance Test (PVT-B style).
//
// Scientific core (kept identical to a standard PVT-B):
//   * Random ISI, uniform 1000–4000 ms, measured from the previous response.
//   * One stimulus, always at the same screen position, shown at full intensity on its
//     first frame (no fade-in), so onset is unambiguous.
//   * RT = response event timestamp − timestamp of the animation frame that first drew the
//     stimulus (both on the performance.now() clock, sub-millisecond resolution).
//   * Any response before the stimulus, or with RT < 100 ms, is logged as a false start.
//   * RT >= 500 ms is a lapse; no response within 10 s is a timeout (also a lapse).
//   * Response = Space or a tap/click anywhere (constant, near-zero movement cost).

(() => {
  const ISI_MIN = 1000, ISI_MAX = 4000;
  const TIMEOUT_MS = 10000;
  const READY_MS = 2000;

  const cv = document.getElementById("game");
  const ctx = cv.getContext("2d");
  let W = 0, H = 0, DPR = 1;

  // ---------- settings / UI ----------
  let mode = "av";
  let durationS = 180;
  const seg = (id, attr, set) => {
    const el = document.getElementById(id);
    el.addEventListener("click", (e) => {
      const b = e.target.closest("button"); if (!b) return;
      el.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      set(b.dataset[attr]);
    });
  };
  seg("modeSeg", "mode", (v) => (mode = v));
  seg("durSeg", "dur", (v) => (durationS = +v));

  const menu = document.getElementById("menu");
  const results = document.getElementById("results");
  document.getElementById("startBtn").addEventListener("click", startSession);
  document.getElementById("againBtn").addEventListener("click", () => {
    results.classList.add("hidden"); menu.classList.remove("hidden");
  });
  document.getElementById("csvBtn").addEventListener("click", downloadCSV);

  // ---------- audio (Web Audio, no asset files) ----------
  let actx = null;
  function initAudio() {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === "suspended") actx.resume();
  }
  function foghorn() {
    if (!actx) return;
    const t = actx.currentTime;
    const out = actx.createGain();
    out.gain.setValueAtTime(0.0001, t);
    out.gain.linearRampToValueAtTime(0.35, t + 0.01); // sharp attack -> clear onset
    out.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    const lp = actx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 900;
    lp.connect(out); out.connect(actx.destination);
    for (const f of [110, 165]) {
      const o = actx.createOscillator(); o.type = "sawtooth"; o.frequency.value = f;
      o.connect(lp); o.start(t); o.stop(t + 0.5);
    }
    const ping = actx.createOscillator(); ping.type = "sine"; ping.frequency.value = 880;
    const pg = actx.createGain(); pg.gain.setValueAtTime(0.2, t); pg.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    ping.connect(pg); pg.connect(actx.destination); ping.start(t); ping.stop(t + 0.16);
  }
  function thud(freq = 70) {
    if (!actx || mode !== "av") return;
    const t = actx.currentTime;
    const o = actx.createOscillator(); o.type = "triangle"; o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(freq / 2, t + 0.25);
    const g = actx.createGain(); g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    o.connect(g); g.connect(actx.destination); o.start(t); o.stop(t + 0.32);
  }

  // ---------- session state ----------
  let state = "idle";        // idle | ready | wait | stim | done
  let sessionStart = 0, isiStart = 0, isi = 0, stimDue = 0, onset = 0;
  let trials = [];
  let score = 0, streak = 0, bestStreak = 0, rescued = 0, lost = 0;
  let feedback = null;        // {kind, t, rt, pts}
  let sinking = 0;            // 0..1 ship sinking animation during lapse
  let endRequested = false;

  const rand = (a, b) => a + Math.random() * (b - a);

  function startSession() {
    initAudio();
    menu.classList.add("hidden");
    results.classList.add("hidden");
    trials = []; score = 0; streak = 0; bestStreak = 0; rescued = 0; lost = 0;
    feedback = null; endRequested = false;
    sessionStart = performance.now();
    state = "ready";
    isiStart = sessionStart;
  }

  function scheduleNext(from) {
    isi = rand(ISI_MIN, ISI_MAX);
    isiStart = from;
    stimDue = from + isi;
    state = "wait";
  }

  function respond(evTime) {
    // evTime: event.timeStamp, same clock as performance.now() in modern browsers
    const t = (evTime && evTime < 1e11) ? evTime : performance.now();
    if (state === "wait") {
      // premature response: false start, restart the ISI
      trials.push({ trial: trials.length + 1, isi: isi, onset: null, rt: null, falseStart: true,
        outcome: "false_start", points: -200, pressAfterIsiStart: t - isiStart, time: t - sessionStart });
      score = Math.max(0, score - 200); streak = 0;
      feedback = { kind: "false", t: performance.now(), pts: -200 };
      thud(55);
      scheduleNext(t);
    } else if (state === "stim") {
      const rt = t - onset;
      let outcome, pts;
      if (rt < PVT.FALSE_START_MS) { outcome = "anticipation"; pts = -200; streak = 0; }
      else if (rt < PVT.LAPSE_MS) {
        streak++; bestStreak = Math.max(bestStreak, streak); rescued++;
        const mult = Math.min(3, 1 + Math.floor(streak / 5) * 0.5);
        pts = Math.round((100 + 900 * (PVT.LAPSE_MS - rt) / (PVT.LAPSE_MS - PVT.FALSE_START_MS)) * mult);
        outcome = "hit";
      } else { outcome = "lapse"; pts = 25; streak = 0; lost++; }
      score = Math.max(0, score + pts);
      trials.push({ trial: trials.length + 1, isi, onset: onset - sessionStart, rt,
        falseStart: outcome === "anticipation", outcome, points: pts, time: t - sessionStart });
      feedback = { kind: outcome, t: performance.now(), rt, pts };
      if (outcome === "hit") thud(140);
      if (endRequested) return finish();
      scheduleNext(t);
    }
  }

  window.addEventListener("keydown", (e) => {
    if (e.code !== "Space") return;
    e.preventDefault();
    if (e.repeat) return;
    if (state === "wait" || state === "stim") respond(e.timeStamp);
  });
  cv.addEventListener("pointerdown", (e) => {
    if (state === "wait" || state === "stim") { e.preventDefault(); respond(e.timeStamp); }
  });

  function finish() {
    state = "done";
    showResults();
  }

  // ---------- main loop ----------
  function frame(now) {
    if (state === "ready" && now - sessionStart >= READY_MS) scheduleNext(now);

    const elapsed = (now - sessionStart) / 1000;
    if ((state === "wait" || state === "stim") && elapsed >= durationS) {
      if (state === "wait") finish(); else endRequested = true;
    }

    if (state === "wait" && now >= stimDue) {
      // Stimulus onset = timestamp of the frame that first draws it.
      state = "stim"; onset = now; sinking = 0;
      if (mode === "av") foghorn();
    }
    if (state === "stim") {
      const rtSoFar = now - onset;
      sinking = rtSoFar >= PVT.LAPSE_MS ? Math.min(1, (rtSoFar - PVT.LAPSE_MS) / 2500) : 0;
      if (rtSoFar >= TIMEOUT_MS) {
        trials.push({ trial: trials.length + 1, isi, onset: onset - sessionStart, rt: null, falseStart: false,
          outcome: "timeout", points: 0, time: now - sessionStart });
        streak = 0; lost++;
        feedback = { kind: "timeout", t: now };
        if (endRequested) finish(); else scheduleNext(now);
      }
    }

    draw(now);
    requestAnimationFrame(frame);
  }

  // ---------- drawing ----------
  const stars = Array.from({ length: 140 }, () => ({ x: Math.random(), y: Math.random() * 0.5, r: Math.random() * 1.3 + 0.3, p: Math.random() * 6.28 }));
  const rain = Array.from({ length: 120 }, () => ({ x: Math.random(), y: Math.random(), s: 0.6 + Math.random() * 0.6 }));

  function resize() {
    DPR = window.devicePixelRatio || 1;
    W = window.innerWidth; H = window.innerHeight;
    cv.width = W * DPR; cv.height = H * DPR;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }
  window.addEventListener("resize", resize); resize();

  const geo = () => {
    const horizon = H * 0.56;
    const s = Math.min(W, H) / 800;
    return {
      horizon, s,
      lamp: { x: W * 0.14, y: horizon - 230 * s },
      ship: { x: W * 0.66, y: horizon + 6 * s },
      flare: { x: W * 0.66, y: horizon - 150 * s },
    };
  };

  function draw(now) {
    const g = geo(); const s = g.s;
    const tsec = now / 1000;

    // sky
    let grd = ctx.createLinearGradient(0, 0, 0, g.horizon);
    grd.addColorStop(0, "#02040b"); grd.addColorStop(1, "#14213a");
    ctx.fillStyle = grd; ctx.fillRect(0, 0, W, g.horizon);
    for (const st of stars) {
      ctx.globalAlpha = 0.35 + 0.25 * Math.sin(tsec * 0.8 + st.p);
      ctx.fillStyle = "#cfe0ff";
      ctx.beginPath(); ctx.arc(st.x * W, st.y * H, st.r, 0, 6.28); ctx.fill();
    }
    ctx.globalAlpha = 1;
    // moon
    ctx.fillStyle = "#d9dfe8"; ctx.beginPath(); ctx.arc(W * 0.86, H * 0.13, 26 * s, 0, 6.28); ctx.fill();
    ctx.fillStyle = "#070b1a"; ctx.beginPath(); ctx.arc(W * 0.86 + 10 * s, H * 0.13 - 6 * s, 24 * s, 0, 6.28); ctx.fill();

    // sea
    grd = ctx.createLinearGradient(0, g.horizon, 0, H);
    grd.addColorStop(0, "#0b1a2e"); grd.addColorStop(1, "#030912");
    ctx.fillStyle = grd; ctx.fillRect(0, g.horizon, W, H - g.horizon);
    ctx.strokeStyle = "rgba(120,160,210,0.12)"; ctx.lineWidth = 1.2;
    for (let i = 0; i < 14; i++) {
      const y = g.horizon + 8 + i * i * 2.4 * s;
      ctx.beginPath();
      for (let x = 0; x <= W; x += 16) {
        const yy = y + Math.sin(x * 0.012 + tsec * (0.6 + i * 0.05) + i) * (1 + i * 0.35);
        x === 0 ? ctx.moveTo(x, yy) : ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }

    // rocks near the ship (danger)
    ctx.fillStyle = "#070c15";
    ctx.beginPath();
    ctx.moveTo(g.ship.x + 40 * s, g.horizon + 16 * s);
    ctx.lineTo(g.ship.x + 70 * s, g.horizon - 6 * s);
    ctx.lineTo(g.ship.x + 95 * s, g.horizon + 4 * s);
    ctx.lineTo(g.ship.x + 120 * s, g.horizon - 12 * s);
    ctx.lineTo(g.ship.x + 150 * s, g.horizon + 16 * s);
    ctx.fill();

    drawLighthouse(g, tsec);

    // feedback beam / texts
    const fbAge = feedback ? now - feedback.t : 1e9;
    if (feedback && fbAge < 900) {
      const a = 1 - fbAge / 900;
      if (feedback.kind === "hit" || feedback.kind === "lapse") {
        beam(g.lamp, g.ship, a, "255,236,170");
      } else if (feedback.kind === "false" || feedback.kind === "anticipation") {
        beam(g.lamp, { x: W * 0.42, y: g.horizon }, a * 0.8, "255,120,120");
      }
    }

    // stimulus: ship + flare
    if (state === "stim") {
      drawShip(g, sinking);
      drawFlare(g, now - onset);
    } else if (feedback && (feedback.kind === "hit") && fbAge < 700) {
      drawShip(g, 0, 1 - fbAge / 700);
    }

    // rain (ambient, uncorrelated with stimulus timing)
    ctx.strokeStyle = "rgba(170,190,220,0.18)"; ctx.lineWidth = 1;
    ctx.beginPath();
    for (const r of rain) {
      const y = ((r.y + tsec * 0.9 * r.s) % 1) * H;
      const x = (r.x * W + y * 0.15) % W;
      ctx.moveTo(x, y); ctx.lineTo(x - 4, y + 14);
    }
    ctx.stroke();

    // feedback text (PVT-style RT counter)
    if (feedback && fbAge < 900) {
      const a = Math.min(1, 1.6 * (1 - fbAge / 900));
      ctx.globalAlpha = a; ctx.textAlign = "center";
      const tx = g.flare.x, ty = g.flare.y - 20 * s - fbAge * 0.03;
      if (feedback.kind === "hit") {
        ctx.fillStyle = "#6be3a4"; ctx.font = `700 ${40 * s}px system-ui`;
        ctx.fillText(`${Math.round(feedback.rt)} ms`, tx, ty);
        ctx.font = `600 ${20 * s}px system-ui`; ctx.fillText(`Ship saved  +${feedback.pts}`, tx, ty + 28 * s);
      } else if (feedback.kind === "lapse") {
        ctx.fillStyle = "#ffb347"; ctx.font = `700 ${40 * s}px system-ui`;
        ctx.fillText(`${Math.round(feedback.rt)} ms`, tx, ty);
        ctx.font = `600 ${20 * s}px system-ui`; ctx.fillText("Too slow — ship hit the rocks", tx, ty + 28 * s);
      } else if (feedback.kind === "timeout") {
        ctx.fillStyle = "#ffb347"; ctx.font = `700 ${28 * s}px system-ui`;
        ctx.fillText("Ship lost — stay alert!", tx, ty);
      } else {
        ctx.fillStyle = "#ff5a5a"; ctx.font = `700 ${34 * s}px system-ui`;
        ctx.fillText("FALSE ALARM", W * 0.45, g.horizon - 60 * s);
        ctx.font = `600 ${20 * s}px system-ui`; ctx.fillText("No flare yet!  −200", W * 0.45, g.horizon - 32 * s);
      }
      ctx.globalAlpha = 1;
    }

    drawHUD(now);
  }

  function beam(from, to, alpha, rgb) {
    const dx = to.x - from.x, dy = to.y - from.y, len = Math.hypot(dx, dy);
    const nx = -dy / len, ny = dx / len, spread = len * 0.07;
    const grd = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
    grd.addColorStop(0, `rgba(${rgb},${0.75 * alpha})`); grd.addColorStop(1, `rgba(${rgb},${0.15 * alpha})`);
    ctx.fillStyle = grd;
    ctx.beginPath(); ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x + nx * spread, to.y + ny * spread);
    ctx.lineTo(to.x - nx * spread, to.y - ny * spread);
    ctx.closePath(); ctx.fill();
  }

  function drawLighthouse(g, tsec) {
    const s = g.s, x = g.lamp.x, base = g.horizon + 60 * s;
    // island
    ctx.fillStyle = "#0a1120";
    ctx.beginPath(); ctx.ellipse(x, base + 10 * s, 150 * s, 40 * s, 0, Math.PI, 0); ctx.fill();
    // tower
    const top = g.lamp.y + 22 * s;
    ctx.beginPath();
    ctx.moveTo(x - 34 * s, base); ctx.lineTo(x - 20 * s, top); ctx.lineTo(x + 20 * s, top); ctx.lineTo(x + 34 * s, base);
    ctx.closePath(); ctx.fillStyle = "#c9ced8"; ctx.fill();
    ctx.save(); ctx.clip();
    ctx.fillStyle = "#a8323b";
    for (let i = 0; i < 4; i++) ctx.fillRect(x - 40 * s, top + (20 + i * 52) * s, 80 * s, 22 * s);
    ctx.restore();
    // lamp room + steady glow (slow, non-informative pulse)
    ctx.fillStyle = "#1c2433"; ctx.fillRect(x - 24 * s, top - 6 * s, 48 * s, 8 * s);
    const glow = 0.55 + 0.1 * Math.sin(tsec * 1.3);
    const rg = ctx.createRadialGradient(x, g.lamp.y, 2, x, g.lamp.y, 60 * s);
    rg.addColorStop(0, `rgba(255,236,170,${glow})`); rg.addColorStop(1, "rgba(255,236,170,0)");
    ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(x, g.lamp.y, 60 * s, 0, 6.28); ctx.fill();
    ctx.fillStyle = "#ffe9a8"; ctx.fillRect(x - 14 * s, g.lamp.y - 12 * s, 28 * s, 22 * s);
    ctx.fillStyle = "#1c2433";
    ctx.beginPath(); ctx.moveTo(x - 20 * s, g.lamp.y - 12 * s); ctx.lineTo(x, g.lamp.y - 34 * s); ctx.lineTo(x + 20 * s, g.lamp.y - 12 * s); ctx.fill();
  }

  function drawShip(g, sink, alpha = 1) {
    const s = g.s, x = g.ship.x, y = g.ship.y + sink * 26 * s;
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.translate(x, y); ctx.rotate(sink * 0.35);
    ctx.fillStyle = "#1b2638";
    ctx.beginPath(); ctx.moveTo(-46 * s, -6 * s); ctx.lineTo(46 * s, -6 * s); ctx.lineTo(34 * s, 10 * s); ctx.lineTo(-34 * s, 10 * s); ctx.fill();
    ctx.fillRect(-12 * s, -26 * s, 26 * s, 20 * s);
    ctx.fillRect(-2 * s, -46 * s, 4 * s, 22 * s);
    ctx.fillStyle = "#ffd27a"; ctx.fillRect(-6 * s, -20 * s, 5 * s, 5 * s); ctx.fillRect(4 * s, -20 * s, 5 * s, 5 * s);
    ctx.restore();
  }

  function drawFlare(g, age) {
    // Full intensity from the very first frame (no fade-in): onset is unambiguous.
    const s = g.s, x = g.flare.x, y = g.flare.y;
    ctx.strokeStyle = "rgba(255,140,90,0.5)"; ctx.lineWidth = 2 * s;
    ctx.beginPath(); ctx.moveTo(g.ship.x, g.ship.y - 46 * s); ctx.lineTo(x, y); ctx.stroke();
    const flick = 1 + 0.08 * Math.sin(age * 0.05);
    const rg = ctx.createRadialGradient(x, y, 0, x, y, 70 * s * flick);
    rg.addColorStop(0, "rgba(255,240,220,1)"); rg.addColorStop(0.15, "rgba(255,90,50,0.95)"); rg.addColorStop(1, "rgba(255,60,40,0)");
    ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(x, y, 70 * s * flick, 0, 6.28); ctx.fill();
  }

  function drawHUD(now) {
    if (state === "idle" || state === "done") return;
    const elapsed = (now - sessionStart) / 1000;
    const left = Math.max(0, durationS - elapsed);
    ctx.fillStyle = "rgba(255,255,255,0.08)"; ctx.fillRect(0, 0, W, 4);
    ctx.fillStyle = "#ffb347"; ctx.fillRect(0, 0, W * Math.min(1, elapsed / durationS), 4);
    ctx.font = "600 16px system-ui"; ctx.fillStyle = "rgba(232,238,247,0.85)";
    ctx.textAlign = "left";
    ctx.fillText(`Score ${score}`, 18, 32);
    ctx.fillStyle = "rgba(147,164,189,0.9)";
    ctx.fillText(`Saved ${rescued}  ·  Lost ${lost}  ·  Streak ${streak}${streak >= 5 ? "  ×" + Math.min(3, 1 + Math.floor(streak / 5) * 0.5) : ""}`, 18, 54);
    ctx.textAlign = "right"; ctx.fillStyle = "rgba(232,238,247,0.85)";
    const m = Math.floor(left / 60), sec = Math.floor(left % 60);
    ctx.fillText(`${m}:${String(sec).padStart(2, "0")}`, W - 18, 32);
    if (state === "ready") {
      ctx.textAlign = "center"; ctx.font = "700 30px system-ui"; ctx.fillStyle = "#e8eef7";
      ctx.fillText("Watch the horizon…", W / 2, H * 0.3);
    }
  }

  // ---------- results ----------
  let lastMetrics = null;
  function showResults() {
    const m = PVT.metrics(trials);
    lastMetrics = m;
    const f = (v, d = 1) => (v === null || v === undefined ? "n/a" : v.toFixed(d));
    const rows = (title, list) => `<tr class="head"><td colspan="3">${title}</td></tr>` +
      list.map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td>${c}</td></tr>`).join("");

    document.getElementById("statsTable").innerHTML = rows("Trials", [
      ["Total trials", m.totalTrials, ""],
      ["Valid trials (100–499 ms)", m.validTrials, ""],
      ["Error trials", m.errorTrials, ""],
      ["Score", score, "pts"],
      ["Best streak", bestStreak, ""],
      ["Cue modality", mode === "av" ? "Visual+Audio" : "Visual", ""],
    ]);
    document.getElementById("metricsTable").innerHTML = rows("7 standard PVT metrics", [
      ["1. Mean RT", f(m.meanRT), "ms"],
      ["2. Median RT", f(m.medianRT), "ms"],
      ["3. Mean speed (1/RT)", f(m.meanSpeed, 2), "1/s"],
      ["4. Fastest 10% RT", f(m.fastest10RT), "ms"],
      ["5. Slowest 10% 1/RT", f(m.slowest10Speed, 2), "1/s"],
      ["6. Lapses (≥500 ms)", m.lapses, "count"],
      ["7. False starts (<100 ms)", m.falseStarts, "count"],
    ]);

    let rank;
    if (m.medianRT !== null && m.medianRT < 300 && m.lapses === 0 && m.falseStarts <= 1) rank = "Legendary Keeper 🏆";
    else if (m.medianRT !== null && m.medianRT < 350 && m.lapses <= 2) rank = "Senior Keeper ⭐";
    else if (m.lapses <= 5) rank = "Apprentice Keeper";
    else rank = "Sleepy Keeper 😴";
    document.getElementById("rankLine").innerHTML = `Rank: <b>${rank}</b> — ${rescued} ships saved, ${lost} lost.`;

    // break recommendation: lapses in last third vs first third
    const stim = trials.filter((t) => !t.falseStart);
    const third = Math.floor(stim.length / 3) || 1;
    const lapseCount = (arr) => arr.filter((t) => t.rt === null || t.rt >= PVT.LAPSE_MS).length;
    const early = lapseCount(stim.slice(0, third)), late = lapseCount(stim.slice(-third));
    let advice;
    if (m.lapses >= 5 || late > early + 1)
      advice = `Your vigilance dropped during the shift (${early} lapses in the first third vs ${late} in the last). Consider a short break before demanding work.`;
    else if (m.falseStarts >= 4)
      advice = `You were alert but trigger-happy (${m.falseStarts} false starts). Try waiting for the flare rather than anticipating it.`;
    else
      advice = "Alertness looks stable across the shift. Good time for focused work.";
    document.getElementById("advice").textContent = advice;

    results.classList.remove("hidden");
    drawChart();
  }

  function drawChart() {
    const c = document.getElementById("rtChart");
    const r = c.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    c.width = r.width * dpr; c.height = r.height * dpr;
    const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = r.width, h = r.height, pad = { l: 40, r: 10, t: 12, b: 22 };
    const maxRT = 1000;
    const X = (i) => pad.l + (i / Math.max(1, trials.length - 1)) * (w - pad.l - pad.r);
    const Y = (rt) => pad.t + (1 - Math.min(rt, maxRT) / maxRT) * (h - pad.t - pad.b);
    g.font = "11px system-ui"; g.fillStyle = "#93a4bd"; g.textAlign = "right";
    for (const v of [0, 250, 500, 750, 1000]) {
      g.fillText(v, pad.l - 6, Y(v) + 4);
      g.strokeStyle = v === 500 ? "rgba(255,179,71,0.6)" : "rgba(255,255,255,0.06)";
      g.setLineDash(v === 500 ? [4, 4] : []);
      g.beginPath(); g.moveTo(pad.l, Y(v)); g.lineTo(w - pad.r, Y(v)); g.stroke();
    }
    g.setLineDash([]);
    g.textAlign = "center"; g.fillText("trial →", w / 2, h - 5);
    trials.forEach((t, i) => {
      const x = X(i);
      if (t.falseStart) {
        g.strokeStyle = "#ff5a5a"; g.lineWidth = 1.5;
        const y = Y(t.rt ?? 0) - 2;
        g.beginPath(); g.moveTo(x - 3, y - 3); g.lineTo(x + 3, y + 3); g.moveTo(x + 3, y - 3); g.lineTo(x - 3, y + 3); g.stroke();
      } else {
        const rt = t.rt ?? maxRT;
        g.fillStyle = rt >= PVT.LAPSE_MS ? "#ffb347" : "#6be3a4";
        g.beginPath(); g.arc(x, Y(rt), 3, 0, 6.28); g.fill();
      }
    });
  }

  function downloadCSV() {
    const head = ["trial", "outcome", "isi_ms", "onset_ms", "rt_ms", "false_start", "points", "time_ms", "modality"];
    const lines = [head.join(",")].concat(trials.map((t) => [
      t.trial, t.outcome, t.isi.toFixed(1), t.onset === null ? "" : t.onset.toFixed(1),
      t.rt === null ? "" : t.rt.toFixed(1), t.falseStart ? 1 : 0, t.points, t.time.toFixed(1), mode,
    ].join(",")));
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `nightwatch_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  requestAnimationFrame(frame);
})();
