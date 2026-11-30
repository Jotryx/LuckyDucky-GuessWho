// The game mode menu shown when the site opens: Guess Who, and Guess the Gender ("coming soon").
//
// Guess the Gender is for testers only. Tapping its card 5 times quickly opens a password box; the
// password is checked by the stats Worker (it's a Cloudflare secret, never in this code), which hands
// back a signed tester pass. With that pass the Worker serves the mode's code, styles and gender list,
// none of which are in the public site or repo. The pass is kept in this browser for 30 days.
(() => {
  const $ = (id) => document.getElementById(id);
  const url = (window.STATS_URL || "").replace(/\/+$/, "");
  const PASS_KEY = "crk-tester-pass";
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
    del: (k) => { try { localStorage.removeItem(k); } catch {} },
  };
  const fx = () => window.FX || {};

  // ---------- the two stations ----------
  const regular = (window.COOKIES || []).filter((c) => !c.collab);
  const sample = (n) => regular.slice().sort(() => Math.random() - 0.5).slice(0, n);
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Guess Who: a tabletop board, 3 rows of 5 upright cards; a few are already flipped down
  const tray = document.querySelector(".gwTray");
  tray.insertAdjacentElement("beforebegin", el("span", "gwShadow"));
  const frames = [];
  sample(15).forEach((c, i) => {
    if (i % 5 === 0) tray.append(el("span", "gwRow"));
    const frame = el("span", "gwFrame"), card = el("span", "gwCard"), img = new Image();
    img.src = c.src; img.alt = ""; img.draggable = false; img.className = "gwFace"; img.decoding = "async";
    card.append(img);
    frame.append(card);
    tray.lastChild.append(frame);
    frames.push(frame);
  });
  for (let k = 0; k < 3; k++) frames[Math.floor(Math.random() * frames.length)].classList.add("down");
  // like someone is playing, calmly: now and then one card goes down, and a while later one comes back up
  let turn = 0;
  const flip = () => {
    const down = frames.filter((f) => f.classList.contains("down"));
    const up = frames.filter((f) => !f.classList.contains("down"));
    const pool = turn++ % 2 === 0 && down.length < 6 ? up : down.length ? down : up;
    pool[Math.floor(Math.random() * pool.length)].classList.toggle("down");
  };
  if (!calm) setInterval(() => { if (!$("modes").hidden && document.visibilityState === "visible") flip(); }, 2500);

  // the second mode: a sealed cookie jar with cookie silhouettes and question marks inside
  const inside = document.querySelector(".jarInside");
  sample(4).forEach((c, i) => {
    const img = new Image();
    img.src = c.src; img.alt = ""; img.draggable = false; img.className = "jarCookie";
    img.style.setProperty("--i", i);
    inside.append(img);
  });
  [0, 1, 2, 3].forEach((i) => { const q = el("span", "jarQ"); q.textContent = "?"; q.style.setProperty("--i", i); inside.append(q); });
  ["He", "She", "They", "It"].forEach((t, i) => {
    const chip = el("span", "jarChip chip" + t); chip.textContent = t; chip.style.setProperty("--i", i);
    document.querySelector(".jarChips").append(chip);
  });

  // ---------- showing screens ----------
  const genderCard = $("modeGender");
  let tester = false;     // the tester pass worked and the mode is loaded
  function show(screen) {
    document.body.dataset.screen = screen;
    $("modes").hidden = screen !== "menu";
    if (screen === "menu") {
      document.querySelectorAll(".modeCard").forEach((c) => c.classList.remove("chosen", "notChosen"));
      $("modes").classList.remove("leaving");
    }
    if (screen === "who") dispatchEvent(new Event("resize"));   // the board measures itself again
  }
  function leaveMenu(card, then) {
    card.classList.add("chosen");
    document.querySelectorAll(".modeCard").forEach((c) => c !== card && c.classList.add("notChosen"));
    fx().burst?.(card, 12, 1.1);
    $("modes").classList.add("leaving");
    setTimeout(then, window.PageFX ? 140 : 520);
  }

  // ---------- addresses: every screen has its own, so refreshing stays put and the browser's
  // back button goes one screen back ----------
  //   (none) the game mode menu · #who Guess Who · #gender a testers' mode · #gender/play a game in it
  const parentOf = (h) => (h.startsWith("#gender/") ? "#gender" : "");
  const here = (h) => h || location.pathname + location.search;
  let pendingGender = false;   // opened on #gender before the tester mode finished loading
  let started = false;
  // which screen an address shows
  const screenFor = (h) => (h === "#who" ? "who" : h.startsWith("#gender") && tester ? "gender" : "menu");
  // changing screens plays the cookie-cutter transition (pagefx.js); within a screen it doesn't
  function route() {
    const target = screenFor(location.hash);
    if (started && window.PageFX && target !== document.body.dataset.screen) return PageFX.swap(routeNow);
    started = true;
    routeNow();
  }
  function routeNow() {
    const h = location.hash;
    if (!h.startsWith("#gender")) window.GenderMode?.toStart?.();   // never leave a game running out of sight
    if (h === "#who") return show("who");
    if (h.startsWith("#gender")) {
      if (!tester) { pendingGender = true; return show("menu"); }
      pendingGender = false;
      // a game can't carry on after a refresh: back to picking one (to that history entry, if it's the one before)
      if (h !== "#gender" && !window.GenderMode.playing()) {
        if (history.state?.prev === "#gender") return history.back();
        history.replaceState({ prev: "" }, "", "#gender");
      }
      if (location.hash === "#gender") window.GenderMode.toStart();
      if (document.body.dataset.screen !== "gender") { show("gender"); window.GenderMode.open(); }
      return;
    }
    show("menu");
  }
  // forward: a new history entry that remembers where it came from; up: back one entry when that is
  // the screen above, otherwise straight to the screen above
  function go(h) {
    if (location.hash === h) return;
    history.pushState({ prev: location.hash }, "", here(h));
    route();
  }
  function up() {
    const parent = parentOf(location.hash);
    if (history.state && history.state.prev === parent) return history.back();
    history.replaceState(parent ? { prev: "" } : {}, "", here(parent));
    route();
  }
  addEventListener("popstate", route);

  $("modeWho").onclick = () => leaveMenu($("modeWho"), () => go("#who"));
  // back to the menu from Guess Who: the "Game modes" link under the folder, or the logo
  document.querySelector(".modesLink").onclick = up;
  document.querySelector(".sheet .logo")?.addEventListener("click", up);

  // ---------- Guess the Gender: tester access ----------
  let taps = [];
  genderCard.onclick = () => {
    if (tester) {
      leaveMenu(genderCard, () => go("#gender"));
      return;
    }
    // looks like a plain "not yet" wiggle; 5 quick taps open the password box
    genderCard.classList.remove("nope"); void genderCard.offsetWidth; genderCard.classList.add("nope");
    const now = Date.now();
    taps = taps.filter((t) => now - t < 3000).concat(now);
    if (taps.length >= 5) { taps = []; openUnlock(); }
  };

  function openUnlock() {
    $("unlockMsg").textContent = url ? "" : "Tester access isn't available here.";
    $("unlockPass").value = "";
    $("unlockDialog").showModal();
    $("unlockPass").focus();
  }
  $("unlockClose").onclick = () => $("unlockDialog").close();
  $("unlockDialog").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  $("unlockForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!url) return;
    const msg = $("unlockMsg"), button = e.target.querySelector("button[type=submit]");
    button.disabled = true; msg.textContent = "Checking…";
    try {
      const r = await fetch(url + "/unlock", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: $("unlockPass").value }),
      });
      const d = await r.json();
      if (d.ok && d.token) {
        store.set(PASS_KEY, d.token);
        msg.textContent = "Unlocked!";
        if (await loadTesterMode(d.token)) {
          $("unlockDialog").close();
          celebrate();
        } else msg.textContent = "Unlocked, but the game mode didn't load. Try again in a moment.";
      } else {
        msg.textContent = d.error === "slow down" ? "Too many tries. Wait a minute and try again."
          : d.error === "not set up" ? "Tester access isn't set up yet."
          : "That's not the password.";
        $("unlockPass").animate([{ translate: "0" }, { translate: "-8px" }, { translate: "7px" }, { translate: "-4px" }, { translate: "0" }], { duration: 360 });
        $("unlockPass").select();
      }
    } catch {
      msg.textContent = "Couldn't reach the server. Check your connection.";
    }
    button.disabled = false;
  });

  // fetch the mode's styles, code and gender list with the tester pass
  async function loadTesterMode(token) {
    if (window.GenderMode) { setTester(true); return true; }
    try {
      const get = async (file) => {
        const r = await fetch(`${url}/tester/${file}`, { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
        if (r.status === 401) throw new Error("pass");
        if (!r.ok) throw new Error("load");
        return r.text();
      };
      const [css, js, genders] = await Promise.all([get("gender.css"), get("gender.js"), get("genders.json")]);
      const style = document.createElement("style");
      style.textContent = css;
      document.head.append(style);
      const script = document.createElement("script");
      script.textContent = js;
      document.body.append(script);
      window.GenderMode?.init({ genders: JSON.parse(genders), cookies: regular, back: up, onPlay: () => go("#gender/play") });
      setTester(!!window.GenderMode);
      if (pendingGender && window.GenderMode) route();
      return !!window.GenderMode;
    } catch (err) {
      if (err.message === "pass") store.del(PASS_KEY);   // expired, or the password changed
      return false;
    }
  }

  function setTester(on) {
    tester = on;
    genderCard.classList.toggle("soon", !on);
    genderCard.classList.toggle("tester", on);
  }

  function celebrate() {
    genderCard.classList.add("unlocking");
    setTimeout(() => genderCard.classList.remove("unlocking"), 1200);
    fx().burst?.(genderCard, 20, 1.4);
    fx().puff?.(genderCard, true);
    fx().boing?.(genderCard, 0.8);
  }

  // ---------- start ----------
  const params = new URLSearchParams(location.search);
  // a shared board link (or test mode) goes straight into Guess Who; otherwise the address says where
  if (params.has("board") || params.has("demo")) history.replaceState({}, "", "#who");
  route();
  const saved = store.get(PASS_KEY);
  if (saved && url) loadTesterMode(saved);
})();
