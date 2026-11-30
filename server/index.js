// Stats + testers-only modes for Cookie Run Guess Who, as a plain Node server (no dependencies).
// The same API as the old Cloudflare Worker in ../worker, so the site only needs a new address:
//
//   GET  /hello          hands a new player a signed player pass (needed to send events)
//   POST /event          { id: <pass>, events: [{ t: "rule_out", c: "Pure Vanilla Cookie" }, ...] }
//   GET  /stats          all totals, unique players and top lists, as JSON
//   POST /unlock         { password } -> { ok, token }: a signed tester pass, valid 30 days
//   GET  /tester/<file>  Authorization: Bearer <token> -> a file of the testers-only mode
//   POST /tester/event, GET /tester/stats: Guess the Gender stats for testers, see gtg-stats.js
//
// Settings come from environment variables, or from config.json next to this file:
//   SALT             long random secret: signs player and tester passes, hashes player ids
//   GENDER_PASSWORD  the tester password (changing it signs every tester out)
//   PORT             default 3014
//
// Privacy: nothing about the request (IP, browser, location) is stored. IPs are only used as keys of
// in-memory rate-limit counters that are forgotten after a minute. Player passes are hashed with SALT
// before they're saved. Only counts are kept, never what anyone typed.
//
// Storage: everything lives in data/stats.json, rewritten (atomically) at most every 10 seconds.
// Keep the data folder on upload, or the counts start over.

import http from "node:http";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as gtgStats from "./gtg-stats.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const config = (() => {
  try { return JSON.parse(readFileSync(join(HERE, "config.json"), "utf8")); } catch { return {}; }
})();
const SALT = process.env.SALT || config.SALT || "";
const GENDER_PASSWORD = process.env.GENDER_PASSWORD || config.GENDER_PASSWORD || "";
const PORT = +(process.env.PORT || config.PORT || 3014);
const HOST = process.env.HOST || config.HOST || "0.0.0.0";   // all IPv4 addresses, so the host's proxy can reach it
if (!SALT || SALT.length < 16) {
  console.error("SALT is missing or too short (16+ characters). Set it as an environment variable or in config.json.");
  process.exit(1);
}

const SITE = "https://luckyducky-guesswho.pages.dev/";
const ALLOWED_ORIGINS = ["https://luckyducky-guesswho.pages.dev", "https://jotryx.github.io"];
const MAX_EVENTS = 100;            // per request
const MAX_BODY = 64 * 1024;        // bytes
const VISIT_EVERY_MS = 30 * 60e3;  // a player's visit counts at most once per 30 minutes
const PASS_DAYS = 30;              // tester passes

// event type -> counter it adds to; "per" events also count per cookie / background / rarity
const EVENTS = {
  visit:        { key: "visits" },
  start:        { key: "games", per: "pick", names: "cookies" },
  rule_out:     { key: "rule_out", per: "out", names: "cookies" },
  bring_back:   { key: "bring_back", per: "back", names: "cookies" },
  guess_right:  { key: "guess_right", per: "right", names: "cookies" },
  guess_wrong:  { key: "guess_wrong", per: "wrong", names: "cookies" },
  reset:        { key: "reset" },
  new_cookie:   { key: "new_cookie" },
  peek:         { key: "peek" },
  search:       { key: "search" },
  rarity:       { key: "rarity_filter", per: "rarity", names: "rarities" },
  background:   { key: "background", per: "bg", names: "backgrounds" },
  play_again:   { key: "play_again" },
  end_turn:     { key: "questions" },
  question_back:{ key: "question_back" },
};

// ---------- storage: one JSON file ----------
//   tallies: { "visits": 812, "out:Pure Vanilla Cookie": 410, "min:fastest_win_ms": 41000, ... }
//   players: { <hashed id>: [first_day, last_day, last_visit_ms] }

const DATA_DIR = join(HERE, "data");
const DATA_FILE = join(DATA_DIR, "stats.json");
const SEED_FILE = join(HERE, "seed.json");   // the counts copied over from Cloudflare, read once
mkdirSync(DATA_DIR, { recursive: true });

// data.live turns true with the first real event; until then a newer seed.json replaces the data,
// so the counts can be copied over from Cloudflare again right before the site switches
let data = { tallies: {}, players: {} };
const seed = existsSync(SEED_FILE) ? JSON.parse(readFileSync(SEED_FILE, "utf8")) : null;
if (existsSync(DATA_FILE)) data = JSON.parse(readFileSync(DATA_FILE, "utf8"));
if (seed && !data.live && (seed.exported || 0) > (data.exported || 0)) {
  data = seed;
  console.log(`started from seed.json (${Object.keys(data.players).length} players)`);
} else {
  console.log(`loaded ${Object.keys(data.players).length} players from data/stats.json${data.live ? "" : " (no real events yet)"}`);
}
data.tallies ||= {}; data.players ||= {};
gtgStats.ensure(data);

let dirty = true;
function save() {
  if (!dirty) return;
  const tmp = DATA_FILE + ".tmp";
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, DATA_FILE);   // never leaves a half-written file behind
  dirty = false;
}
setInterval(() => { try { save(); } catch (e) { console.error("save failed:", e.message); } }, 10e3);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { try { save(); } finally { process.exit(0); } });

// ---------- small helpers ----------

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const hmac = (secret, text) => createHmac("sha256", secret).update(text).digest("hex");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
function same(a, b) {   // constant time, so the answer time gives nothing away
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const isLocal = (o) => o === "null" || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
const fromGame = (req) => {
  const o = req.headers.origin;   // browsers always send this with these requests
  return !!o && (ALLOWED_ORIGINS.includes(o) || isLocal(o));
};
const looksLikeBrowser = (req) => /Mozilla\/5\.0/.test(req.headers["user-agent"] || "");
// behind the host's proxy, the visitor's address is the first one in X-Forwarded-For
const ipOf = (req) => String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "?";

// ---------- in-memory rate limits (per minute, nothing is stored) ----------

const limits = { hello: 20, event: 120, player: 20, unlock: 5, unlockAll: 30 };
let windowStart = Date.now(), counts = new Map();
function allowed(kind, key) {
  if (Date.now() - windowStart > 60e3) { windowStart = Date.now(); counts = new Map(); }
  const k = kind + ":" + key, n = (counts.get(k) || 0) + 1;
  counts.set(k, n);
  return n <= limits[kind];
}

// ---------- signed player passes ----------

const sig32 = (text) => hmac(SALT, text).slice(0, 32);
function newPass() {
  const id = randomBytes(16).toString("hex"), ts = Date.now().toString(36);
  return `${id}.${ts}.${sig32(`${id}.${ts}`)}`;
}
function checkPass(pass) {   // the player's random id if the pass is genuine, otherwise null
  const m = typeof pass === "string" && /^([0-9a-f-]{32,36})\.([0-9a-z]{6,12})\.([0-9a-f]{32})$/.exec(pass);
  return m && same(sig32(`${m[1]}.${m[2]}`), m[3]) ? m[1] : null;
}
const hashId = (id) => sha256(`${SALT}:${id}`).slice(0, 32);

// ---------- real names, read from the live site (refreshed hourly) ----------

let names = null, namesAt = 0;
async function knownNames() {
  if (names && Date.now() - namesAt < 3600e3) return names;
  try {
    const grab = async (file) => {
      const text = await (await fetch(SITE + file, { signal: AbortSignal.timeout(8000) })).text();
      return JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1));
    };
    const [cookies, backgrounds] = await Promise.all([grab("cookies.js"), grab("backgrounds.js")]);
    names = {
      cookies: new Set(cookies.map((c) => c.name)),
      rarities: new Set(cookies.map((c) => c.rarity).filter(Boolean)),
      backgrounds: new Set(["Default blue", "Default red", ...backgrounds.map((b) => b.name)]),
    };
    namesAt = Date.now();
  } catch {
    // site unreachable: fall back to a plain-text check rather than losing real players' stats
  }
  return names;
}
function nameFor(rule, value, list) {
  if (typeof value !== "string") return null;
  const n = value.trim().slice(0, 60);
  if (list) return list[rule.names]?.has(n) ? n : null;
  return /^[\p{L}\p{N} '’().,!&-]+$/u.test(n) ? n : null;
}

// ---------- testers-only mode: files in private/ (never in the public repo) ----------

function parseGenders(text) {   // "Example Cookie She/Her" lines -> { "Example Cookie": "She/Her" }
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^(.*?)\s+((?:He|She|They|It)\/.*)$/.exec(raw.trim());
    if (m) out[m[1].trim()] = m[2].trim();
  }
  return out;
}
const privateFile = (f) => readFileSync(join(HERE, "private", f), "utf8");
const TESTER_FILES = {
  "gender.js": { type: "text/javascript; charset=utf-8", body: () => privateFile("gender.js") },
  "gender.css": { type: "text/css; charset=utf-8", body: () => privateFile("gender.css") },
  "gender-stats.js": { type: "text/javascript; charset=utf-8", body: () => privateFile("gender-stats.js") },
  "genders.json": { type: "application/json", body: () => JSON.stringify(parseGenders(privateFile("genders.txt"))) },
};
// the pass is tied to the current password, so changing the password ends every pass
const testerSig = (exp) => hmac(SALT, `tester:${exp}:${sha256(GENDER_PASSWORD)}`);
function validTesterPass(token) {
  if (!GENDER_PASSWORD || typeof token !== "string") return false;
  const m = /^(\d{10,13})\.([0-9a-f]{64})$/.exec(token);
  return !!m && +m[1] >= Date.now() && same(testerSig(m[1]), m[2]);
}

// ---------- handlers ----------

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};
function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...CORS, ...headers });
  res.end(body);
}
const json = (res, obj, headers = {}) => send(res, 200, JSON.stringify(obj), { "Content-Type": "application/json", ...headers });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error("too big")); req.destroy(); } else parts.push(c); });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", reject);
  });
}

function handleHello(req, res) {
  if (!fromGame(req) || !looksLikeBrowser(req)) return json(res, { ok: false, error: "origin" });
  if (!allowed("hello", ipOf(req))) return json(res, { ok: false, error: "slow down" });
  json(res, { ok: true, pass: newPass() });
}

async function handleEvents(req, res) {
  if (!fromGame(req) || !looksLikeBrowser(req)) return json(res, { ok: false, error: "origin" });
  if (!allowed("event", ipOf(req))) return json(res, { ok: false, error: "slow down" });
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return json(res, { ok: false }); }
  const id = checkPass(body?.id);
  if (!id) return json(res, { ok: false, error: "pass" });
  const events = Array.isArray(body?.events) ? body.events.slice(0, MAX_EVENTS) : [];
  if (!events.length) return json(res, { ok: false });
  const h = hashId(id);
  if (!allowed("player", h)) return json(res, { ok: false, error: "slow down" });

  const list = await knownNames();
  const t = data.tallies, day = today(), now = Date.now();
  const inc = (key, n = 1) => { t[key] = (t[key] || 0) + n; };
  for (const e of events) {
    const rule = EVENTS[e?.t];
    if (!rule) continue;
    if (e.t === "visit") {
      // new players are recorded; a returning player's visit counts at most every 30 minutes
      const p = data.players[h];
      if (!p) data.players[h] = [day, day, now];
      else if (p[2] < now - VISIT_EVERY_MS) { p[1] = day; p[2] = now; }
      else continue;
      inc(rule.key);
      continue;
    }
    let name = null;
    if (rule.per) { name = nameFor(rule, e.c, list); if (!name) continue; }
    inc(rule.key);
    if (name) inc(`${rule.per}:${name}`);
    // a win carries how long the game took and how many cookies were ruled out
    if (e.t === "guess_right" && Number.isFinite(e.ms) && e.ms > 2000 && e.ms < 864e5) {
      const ms = Math.round(e.ms);
      inc("win_ms_total", ms); inc("wins_timed");
      t["min:fastest_win_ms"] = Math.min(t["min:fastest_win_ms"] ?? ms, ms);
      if (Number.isFinite(e.out) && e.out >= 0 && e.out < 2000) inc("win_outs_total", Math.round(e.out));
      if (Number.isFinite(e.q) && e.q >= 0 && e.q < 500) { inc("win_q_total", Math.round(e.q)); inc("wins_q"); }
    }
  }
  dirty = true; data.live = true;
  json(res, { ok: true });
}

let statsCache = null, statsAt = 0;
function handleStats(res) {
  const headers = { "Cache-Control": "public, max-age=5" };   // close to live: kept for 5 seconds
  if (statsCache && Date.now() - statsAt < 5e3) return json(res, statsCache, headers);
  const totals = {}, lists = {};
  for (let [key, v] of Object.entries(data.tallies)) {
    if (key.startsWith("min:")) { totals[key.slice(4)] = v; continue; }
    const i = key.indexOf(":");
    if (i < 0) { totals[key] = v; continue; }
    (lists[key.slice(0, i)] ||= {})[key.slice(i + 1)] = v;
  }
  const top = (list, n = 8) => Object.entries(lists[list] || {}).sort((a, b) => b[1] - a[1]).slice(0, n);
  const d0 = today(), d6 = daysAgo(6);
  const players = { total: 0, today: 0, week: 0, returning: 0 };
  for (const [first, last] of Object.values(data.players)) {
    players.total++;
    if (last === d0) players.today++;
    if (last >= d6) players.week++;
    if (first !== last) players.returning++;
  }
  statsCache = {
    updated: new Date().toISOString(),
    players,
    totals,
    top: {
      picked: top("pick"), ruledOut: top("out"), broughtBack: top("back"),
      guessed: top("right"), wrong: top("wrong"), backgrounds: top("bg", 6), rarities: top("rarity", 10),
    },
  };
  statsAt = Date.now();
  json(res, statsCache, headers);
}

async function handleUnlock(req, res) {
  if (!fromGame(req) || !looksLikeBrowser(req)) return json(res, { ok: false, error: "origin" });
  // 5 tries per address and 30 for everyone together, per minute: guessing the password isn't practical
  if (!allowed("unlock", ipOf(req)) || !allowed("unlockAll", "all")) return json(res, { ok: false, error: "slow down" });
  if (!GENDER_PASSWORD) return json(res, { ok: false, error: "not set up" });
  let password = "";
  try { password = String(JSON.parse(await readBody(req))?.password ?? "").slice(0, 200); } catch {}
  // hash both sides first, so the comparison is always the same length
  if (!same(sha256(password), sha256(GENDER_PASSWORD))) return json(res, { ok: false, error: "wrong" });
  const exp = String(Date.now() + PASS_DAYS * 864e5);
  json(res, { ok: true, token: `${exp}.${testerSig(exp)}` });
}

// the gender list, re-read at most once a minute (so an uploaded change is picked up)
let gendersCache = null, gendersAt = 0;
function genders() {
  if (!gendersCache || Date.now() - gendersAt > 60e3) { gendersCache = parseGenders(privateFile("genders.txt")); gendersAt = Date.now(); }
  return gendersCache;
}

// Guess the Gender stats: testers send what they answered (with their pass) and can see the totals
let gtgCache = null, gtgAt = 0;
async function handleTesterEvent(req, res) {
  if (!fromGame(req) || !looksLikeBrowser(req)) return json(res, { ok: false, error: "origin" });
  if (!allowed("event", ipOf(req))) return json(res, { ok: false, error: "slow down" });
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return json(res, { ok: false }); }
  if (!validTesterPass(body?.token)) return json(res, { ok: false, error: "pass" });
  const events = Array.isArray(body.events) ? body.events.slice(0, 300) : [];
  if (gtgStats.addEvents(data.gtg, events, genders())) { dirty = true; data.live = true; gtgCache = null; }
  json(res, { ok: true });
}
function handleTesterStats(req, res) {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!validTesterPass(token)) return send(res, 401, "Not found");
  if (!gtgCache || Date.now() - gtgAt > 5e3) { gtgCache = JSON.stringify(gtgStats.summary(data.gtg, genders())); gtgAt = Date.now(); }
  send(res, 200, gtgCache, { "Content-Type": "application/json", "Cache-Control": "private, no-store" });
}

function handleTesterFile(req, res, name) {
  const file = Object.hasOwn(TESTER_FILES, name) ? TESTER_FILES[name] : null;
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!file || !validTesterPass(token)) return send(res, file ? 401 : 404, "Not found");
  send(res, 200, file.body(), { "Content-Type": file.type, "Cache-Control": "private, no-store" });
}

http.createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  try {
    if (req.method === "OPTIONS") return send(res, 204, "");
    if (req.method === "GET" && path === "/hello") return handleHello(req, res);
    if (req.method === "POST" && path === "/event") return await handleEvents(req, res);
    if (req.method === "GET" && path === "/stats") return handleStats(res);
    if (req.method === "POST" && path === "/unlock") return await handleUnlock(req, res);
    if (req.method === "POST" && path === "/tester/event") return await handleTesterEvent(req, res);
    if (req.method === "GET" && path === "/tester/stats") return handleTesterStats(req, res);
    if (req.method === "GET" && path.startsWith("/tester/")) return handleTesterFile(req, res, path.slice(8));
    send(res, 200, "Cookie Run Guess Who stats", { "Content-Type": "text/plain" });
  } catch (err) {
    console.error("error:", err && (err.stack || err.message || String(err)));
    if (!res.headersSent) json(res, { ok: false, error: "server" });
  }
}).listen(PORT, HOST, () => console.log(`Guess Who stats listening on ${HOST}:${PORT}`));
