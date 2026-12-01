// Standard PVT outcome metrics (Basner & Dinges, 2011), same definitions as task1/analyze_pvtb.py.
// trials: [{ rt: number|null, falseStart: boolean }]
//   falseStart trials = key pressed before the stimulus (or RT < 100 ms)
//   rt === null       = stimulus shown but no response before timeout (counted as lapse)
const PVT = (() => {
  const FALSE_START_MS = 100;
  const LAPSE_MS = 500;

  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const median = (a) => {
    const s = [...a].sort((x, y) => x - y);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  function metrics(trials) {
    const falseStarts = trials.filter((t) => t.falseStart || (t.rt !== null && t.rt < FALSE_START_MS));
    const stimTrials = trials.filter((t) => !t.falseStart);
    const responses = stimTrials.filter((t) => t.rt !== null && t.rt >= FALSE_START_MS).map((t) => t.rt);
    const timeouts = stimTrials.filter((t) => t.rt === null).length;
    const lapses = responses.filter((rt) => rt >= LAPSE_MS).length + timeouts;
    const valid = responses.filter((rt) => rt < LAPSE_MS).length;

    const out = {
      totalTrials: trials.length,
      validTrials: valid,
      errorTrials: falseStarts.length + lapses,
      falseStarts: falseStarts.length,
      lapses,
      meanRT: null, medianRT: null, meanSpeed: null, fastest10RT: null, slowest10Speed: null,
    };
    if (responses.length) {
      const s = [...responses].sort((a, b) => a - b);
      const k = Math.max(1, Math.ceil(0.1 * s.length));
      out.meanRT = mean(s);
      out.medianRT = median(s);
      out.meanSpeed = mean(s.map((rt) => 1000 / rt));
      out.fastest10RT = mean(s.slice(0, k));
      out.slowest10Speed = mean(s.slice(-k).map((rt) => 1000 / rt));
    }
    return out;
  }

  return { metrics, FALSE_START_MS, LAPSE_MS };
})();
