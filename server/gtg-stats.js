// Guess the Gender stats (testers only): what testers answered, kept as totals in data.gtg.
//
//   POST /tester/event   text body { token, events: [...] }   (token = a tester pass)
//     { t: "start", m }                     a game started (m: "streak" | "hardcore" | "all")
//     { t: "a", m, c, p, ms }               an answer: cookie name, pick ("he"/"she"/"they"/"it";
//                                           null = time ran out), milliseconds taken
//     { t: "fever" }                        Fever started
//     { t: "end", m, score, streak, right, n, ms, done }   a game ended (n = answered,
//                                           done = Every cookie mode finished every cookie)
//   GET  /tester/stats   Authorization: Bearer <token>   ->  summary() below
//
// Whether an answer was right is decided here from the gender list, never trusted from the browser.
// Nothing about who answered is kept: only counts per cookie and a few records.

const MODES = ["streak", "hardcore", "all"];
const PICKS = ["he", "she", "they", "it"];
const LABEL = { he: "He/Him", she: "She/Her", they: "They/Them", it: "It/Its" };
const num = (v, max) => (Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : null);

export function accepted(pronouns) {
  const ok = [];
  if (/\bHe\/Him/i.test(pronouns)) ok.push("he");
  if (/\bShe\/Her/i.test(pronouns)) ok.push("she");
  if (/\bThey\/Them/i.test(pronouns)) ok.push("they");
  if (/\bIt\/Its/i.test(pronouns)) ok.push("it");
  return ok.length ? ok : ["they"];
}

export function ensure(data) {
  // n: counters ("games:streak", "answers", "pick:he", ...)
  // c: per cookie { n answers, r right, ms + msn for the average time, to timeouts, he/she/they/it picks,
  //    hk Hardcore runs it ended }
  // rec: records { fastest: { ms, c }, "score:streak", "score:hardcore", streak, pct, run }
  data.gtg ||= { n: {}, c: {}, rec: {} };
  return data.gtg;
}

// adds a batch to data.gtg; returns true when something counted
export function addEvents(gtg, events, genders) {
  const inc = (k, by = 1) => { gtg.n[k] = (gtg.n[k] || 0) + by; };
  const best = (k, v) => { if (v != null && (gtg.rec[k] == null || v > gtg.rec[k])) gtg.rec[k] = v; };
  let counted = false;
  for (const e of events) {
    if (!e || typeof e !== "object") continue;
    const m = MODES.includes(e.m) ? e.m : null;
    if (e.t === "start" && m) { inc(`games:${m}`); counted = true; }
    else if (e.t === "fever") { inc("fevers"); counted = true; }
    else if (e.t === "a" && m && typeof e.c === "string" && Object.hasOwn(genders, e.c)) {
      const pick = e.p == null ? null : PICKS.includes(e.p) ? e.p : undefined;
      if (pick === undefined) continue;
      const right = accepted(genders[e.c]), ok = pick != null && right.includes(pick);
      const ms = num(e.ms, 600e3);
      const c = (gtg.c[e.c] ||= { n: 0, r: 0, ms: 0, msn: 0, to: 0 });
      c.n++; inc("answers");
      for (const p of right) inc(`truth:${p}`);
      if (pick) { c[pick] = (c[pick] || 0) + 1; inc(`pick:${pick}`); if (ok) inc(`pickRight:${pick}`); }
      else { c.to++; inc("timeouts"); }
      if (ok) { c.r++; inc("right"); }
      else if (m === "hardcore") c.hk = (c.hk || 0) + 1;   // in Hardcore, every miss ends the run
      if (ms != null && pick) {
        const capped = Math.min(ms, 60e3);   // someone who walked away mid-question doesn't wreck the averages
        c.ms += capped; c.msn++; inc("ms", capped); inc("msn");
        if (ok && ms >= 150 && (!gtg.rec.fastest || ms < gtg.rec.fastest.ms)) gtg.rec.fastest = { ms, c: e.c };
      }
      counted = true;
    } else if (e.t === "end" && m) {
      const right = num(e.right, 5000), n = num(e.n, 5000), ms = num(e.ms, 86400e3);
      inc(`ends:${m}`);
      if (m !== "all") {
        best(`score:${m}`, num(e.score, 10e6));
        best("streak", num(e.streak, 5000));
        if (m === "hardcore" && right === 0) inc("instantDeaths");
        if (right != null) inc(`rightTotal:${m}`, right);
      } else if (n) {
        if (e.done) {
          const pct = right != null ? Math.round((100 * right) / n) : null;
          inc("allDone");
          if (pct != null) { inc("allPctTotal", pct); best("pct", pct); if (pct === 100) inc("perfect"); }
          if (ms && ms > 10e3 && (gtg.rec.run == null || ms < gtg.rec.run)) gtg.rec.run = ms;
          // the quickest anyone got every single cookie right
          if (pct === 100 && ms && ms > 10e3 && (gtg.rec.perfectRun == null || ms < gtg.rec.perfectRun)) gtg.rec.perfectRun = ms;
        } else inc("allQuit");
      }
      counted = true;
    }
  }
  return counted;
}

// ---------- the stats the game shows ----------
export function summary(gtg, genders) {
  const n = gtg.n, cookies = Object.entries(gtg.c);
  const pct = (a, b) => (b ? Math.round((100 * a) / b) : null);
  const MIN = 3;   // a cookie needs this many answers before it shows in a best/worst list
  const enough = cookies.filter(([, c]) => c.n >= MIN);
  const timed = cookies.filter(([, c]) => c.msn >= MIN);
  const top = (list, by, k = 5) => list.sort(by).slice(0, k);
  const clean = (name) => (genders[name] || "").replace(/\s*\(.*\)\s*/, "");

  const accuracy = enough.map(([name, c]) => ({ name, value: pct(c.r, c.n), n: c.n }));
  const avgTime = timed.map(([name, c]) => ({ name, value: Math.round(c.ms / c.msn) }));
  const lists = {
    hardest: top(accuracy.slice(), (a, b) => a.value - b.value || b.n - a.n, 6),
    easiest: top(accuracy.slice(), (a, b) => b.value - a.value || b.n - a.n, 6),
    // the wrong answer given most for one cookie: "everyone thinks X is She/Her"
    mixups: top(cookies.flatMap(([name, c]) => {
      const ok = accepted(genders[name] || "");
      return PICKS.filter((p) => !ok.includes(p) && c[p]).map((p) => ({ name, value: c[p], pick: LABEL[p], truth: clean(name) }));
    }), (a, b) => b.value - a.value, 6),
    // right about half the time: a coin flip
    coinFlip: top(accuracy.filter((r) => r.value > 0 && r.value < 100), (a, b) => Math.abs(a.value - 50) - Math.abs(b.value - 50) || b.n - a.n),
    stare: top(avgTime.slice(), (a, b) => b.value - a.value),
    quickest: top(avgTime.slice(), (a, b) => a.value - b.value),
    frozen: top(cookies.filter(([, c]) => c.to).map(([name, c]) => ({ name, value: c.to })), (a, b) => b.value - a.value),
    killers: top(cookies.filter(([, c]) => c.hk).map(([name, c]) => ({ name, value: c.hk })), (a, b) => b.value - a.value),
    most: top(cookies.map(([name, c]) => ({ name, value: c.n })), (a, b) => b.value - a.value),
  };

  const sum = (pre) => PICKS.reduce((s, p) => s + (n[`${pre}:${p}`] || 0), 0);
  const picks = sum("pick"), truths = sum("truth");
  const pronouns = PICKS.map((p) => ({
    id: p, label: LABEL[p],
    presses: n[`pick:${p}`] || 0,
    picked: pct(n[`pick:${p}`] || 0, picks),                    // share of all presses
    actual: pct(n[`truth:${p}`] || 0, truths),                  // share of right answers it covers
    right: pct(n[`pickRight:${p}`] || 0, n[`pick:${p}`] || 0),  // when pressed, how often it was right
  }));

  // per pronoun: of the cookies with that pronoun, the one people get right most and least often
  const byPronoun = PICKS.map((p) => {
    const rows = accuracy.filter((r) => accepted(genders[r.name] || "").includes(p));
    const best = rows.slice().sort((a, b) => b.value - a.value || b.n - a.n)[0] || null;
    const worst = rows.slice().sort((a, b) => a.value - b.value || b.n - a.n)[0] || null;
    return { id: p, label: LABEL[p], best, worst: worst && best && worst.name === best.name ? null : worst };
  });

  return {
    updated: new Date().toISOString(),
    byPronoun,
    totals: {
      games: (n["games:streak"] || 0) + (n["games:hardcore"] || 0) + (n["games:all"] || 0),
      streak: n["games:streak"] || 0, hardcore: n["games:hardcore"] || 0, all: n["games:all"] || 0,
      answers: n.answers || 0, right: n.right || 0, accuracy: pct(n.right || 0, n.answers || 0),
      timeouts: n.timeouts || 0, fevers: n.fevers || 0,
      avgMs: n.msn ? Math.round(n.ms / n.msn) : null, thinkingMs: n.ms || 0,
      instantDeaths: n.instantDeaths || 0,
      hardcoreAvg: n["ends:hardcore"] ? +((n["rightTotal:hardcore"] || 0) / n["ends:hardcore"]).toFixed(1) : null,
      allDone: n.allDone || 0, allQuit: n.allQuit || 0, perfect: n.perfect || 0,
      allAvgPct: n.allDone ? Math.round(n.allPctTotal / n.allDone) : null,
      cookies: Object.keys(genders).length,
    },
    records: {
      streakScore: gtg.rec["score:streak"] ?? null, hardcoreScore: gtg.rec["score:hardcore"] ?? null,
      longestStreak: gtg.rec.streak ?? null, bestPct: gtg.rec.pct ?? null, fastestRun: gtg.rec.run ?? null,
      perfectRun: gtg.rec.perfectRun ?? null,
      fastest: gtg.rec.fastest || null,
    },
    pronouns,
    lists,
  };
}
