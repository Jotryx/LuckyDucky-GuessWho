// Page effects (see pagefx.css):
//   - the "Baking…" intro: LuckyDucky presents, a cookie bakes from 0 to 100%, then the whole screen is
//     cut away by a shrinking cookie-cutter shape. The full version on the first visit of a session,
//     a quick one on a refresh.
//   - the transition: a cookie-cutter shape grows from where you clicked, covers the screen (logo,
//     toppings circling it), the screen changes underneath, and the shape shrinks away again. Used
//     between the game's screens (PageFX.swap) and for links to other pages (stats page and back).
// With "reduce motion" switched on, none of this runs and screens simply change.
(() => {
  const root = document.documentElement;
  const el = document.getElementById("pagefx");
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const NAV_KEY = "pfx-nav", SEEN_KEY = "pfx-seen";
  const session = {
    get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { sessionStorage.setItem(k, v); } catch {} },
    del: (k) => { try { sessionStorage.removeItem(k); } catch {} },
  };

  // a scalloped circle (a cookie cutter) as a clip-path polygon; same point count at every size,
  // so the browser can animate smoothly between two of them
  const POINTS = 240, BUMPS = 22;
  function cutter(x, y, r, turn = 0) {
    const pts = [];
    for (let i = 0; i < POINTS; i++) {
      const a = (i / POINTS) * Math.PI * 2 + turn;
      const rr = r * (1 + 0.045 * Math.cos(BUMPS * (a - turn)));
      pts.push(`${(x + rr * Math.cos(a)).toFixed(1)}px ${(y + rr * Math.sin(a)).toFixed(1)}px`);
    }
    return `polygon(${pts.join(",")})`;
  }
  // big enough to cover the whole screen from (x, y)
  const reach = (x, y) => Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) * 1.12;

  function clipAnim(from, to, duration, easing) {
    if (!el.animate) { el.style.clipPath = to; return Promise.resolve(); }
    const a = el.animate([{ clipPath: from }, { clipPath: to }], { duration, easing, fill: "forwards" });
    return a.finished.then(() => { el.style.clipPath = to; a.cancel(); }).catch(() => {});
  }

  function off() {
    delete root.dataset.pfx;
    el.classList.remove("leaving");
    el.style.clipPath = "";
  }

  // the screen is cut away: a cookie shape shrinks to the middle
  async function reveal() {
    const x = innerWidth / 2, y = innerHeight / 2, r = reach(x, y);
    await clipAnim(cutter(x, y, r, 0), cutter(x, y, 0, 0.9), 750, "cubic-bezier(0.7, 0, 0.3, 1)");
    off();
  }

  // the screen is covered: a cookie shape grows from (x, y)
  async function cover(x = innerWidth / 2, y = innerHeight / 2) {
    root.dataset.pfx = "cover";
    el.classList.remove("leaving");
    const r = reach(x, y);
    await clipAnim(cutter(x, y, 0, -0.9), cutter(x, y, r, 0), 560, "cubic-bezier(0.65, 0, 0.35, 1)");
  }

  // where the last tap or click was, so the cookie grows from there
  let point = null;
  addEventListener("pointerdown", (e) => { point = { x: e.clientX, y: e.clientY, t: Date.now() }; }, true);
  const origin = () => (point && Date.now() - point.t < 2000 ? [point.x, point.y] : [innerWidth / 2, innerHeight / 2]);

  // cover, change the screen underneath, uncover
  let busy = false, again = null;
  async function swap(change) {
    if (!el || calm) return change();
    if (busy) { again = change; return; }   // a newer change while covering: it runs under the cover
    if (root.dataset.pfx) return change();   // the intro is still covering the screen: change right under it
    busy = true;
    await cover(...origin());
    change();
    await wait(220);
    while (again) { const next = again; again = null; next(); }
    await reveal();
    busy = false;
  }

  // ---------- the intro, or the second half of a page-to-page transition ----------
  async function start() {
    const mode = root.dataset.pfx;
    session.del(NAV_KEY);
    session.set(SEEN_KEY, "1");
    if (!mode || !el || calm) { off(); return; }
    if (mode === "enter") {
      await wait(260);
      return reveal();
    }
    // intro / quick: bake the cookie
    const cookie = el.querySelector(".pfxCookie"), count = el.querySelector(".pfxCount");
    const duration = mode === "intro" ? 1900 : 750;
    const t0 = performance.now();
    await new Promise((done) => {
      const step = (t) => {
        const k = Math.min(1, (t - t0) / duration);
        const eased = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        count.textContent = Math.round(eased * 100);
        cookie.style.setProperty("--bake", eased.toFixed(3));
        if (k < 1) requestAnimationFrame(step); else done();
      };
      requestAnimationFrame(step);
    });
    cookie.classList.add("done");
    await wait(mode === "intro" ? 420 : 200);
    el.classList.add("leaving");
    await wait(220);
    await reveal();
  }

  // ---------- links to other pages: cover first, then go ----------
  document.addEventListener("click", (e) => {
    const a = e.target.closest?.("a[href]");
    if (!a || !el || calm || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (a.target && a.target !== "_self") return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    if (url.pathname === location.pathname && url.search === location.search) return;   // same page (only the #part changes)
    e.preventDefault();
    session.set(NAV_KEY, "1");
    // "back" links return to the exact screen we came from (the browser's own back), when that was this site
    let fromHere = false;
    try { fromHere = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch {}
    if (a.hasAttribute("data-back") && fromHere && history.length > 1) {
      cover(e.clientX || innerWidth / 2, e.clientY || innerHeight / 2).then(() => history.back());
      return;
    }
    cover(e.clientX || innerWidth / 2, e.clientY || innerHeight / 2).then(() => { location.href = url.href; });
  });

  // coming back with the browser's back button from a page we covered: take the cover away
  addEventListener("pageshow", (e) => { if (e.persisted) { session.del(NAV_KEY); off(); } });

  window.PageFX = { swap, cover, reveal };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", start);
  else start();
})();
