/* Longbox: a personal comic reader for CBR and CBZ files.
   Plain JavaScript, no build step. lib/zip.js (loaded first) provides window.LBZip,
   worker.js reads RAR files in the background.

   Sections
   1. File names: series, issue, year, reading-order numbers
   2. Storage (IndexedDB), the RAR worker, file formats
   3. The library: folder access, scanning, shelves
   4. Reading progress, activity and stats
   5. Opening books: ZIP and RAR page access
   6. Covers and cover colours
   7. Screens: home, shelf, search, missing issues
   8. Book and shelf menus (long-press), undo
   9. The reader: page turns, zoom, page grid, manga mode, screen awake
   10. Backup and restore
   11. Start-up and wiring
*/
(() => {
"use strict";

/* ======================================================================
   1. File names
   ====================================================================== */

const COMIC_EXT = /\.(cbr|cbz|cb7|cbt|rar|zip|pdf|epub)$/i;
const SITE_TAG = /[\s_.-]*(getcomics\.info|thecomicshq\.com)\)?\s*$/i;
// "001 - Name", "001. Name", "1) Name": a reading-order number in front of a name
const LEAD_NUMBER = /^(\d{1,4}(?:\.\d+)?)(?:\s*[.)]\s*|\s+-\s*|-\s*|\s+)(?=[A-Za-z])/;
const ISSUE_NUM = String.raw`\d{1,4}(?:\.\d+|\.[A-Z]{1,4})?`;
const isYear = (n) => n >= 1900 && n <= 2100;

function splitExt(name) {
  const m = name.match(COMIC_EXT);
  return m ? { base: name.slice(0, -m[0].length), ext: m[1].toLowerCase() } : { base: name, ext: "" };
}

// One "(...)" or "[...]" group from a file name
function readBracket(text, info) {
  const s = text.trim();
  if (/^\d{4}$/.test(s)) { info.year ||= +s; return; }
  const yearEd = s.match(/^(\d{4}),\s*(.+)$/);
  if (yearEd && isYear(+yearEd[1])) { info.year ||= +yearEd[1]; info.edition = yearEd[2]; return; }
  const years = s.match(/^(\d{4})\s*[-–]\s*(\d{4})$/);
  if (years && isYear(+years[1])) { info.yearFrom = +years[1]; info.yearTo = +years[2]; info.year ||= +years[1]; return; }
  if (/cover(s)?\s*only|cover gallery|sketch/i.test(s)) { info.extra = s; return; }
  const of = s.match(/^of\s*(\d+)$/i);
  if (of) { info.ofCount = +of[1]; return; }
  const hash = s.match(/^#\s*(\d{1,4})$/);
  if (hash) { info.parenIssue = hash[1]; return; }
  const ranges = [...s.matchAll(/(\d{1,4})\s*[-–]\s*(\d{1,4})/g)];
  if (ranges.length && !/empire|digital|dcp/i.test(s) && ranges.every((r) => !isYear(+r[1]))) {
    info.range = [Math.min(...ranges.map((r) => +r[1])), Math.max(...ranges.map((r) => +r[2]))];
    info.rangeNote = s;
    return;
  }
  if (/^(digital|webrip|c2c|hd|hq|\d+p|scan|fixed|noads|eng|f|d)\b/i.test(s)) { info.tags.push(s.toLowerCase()); return; }
  if (/chronological|reading order/i.test(s)) { info.tags.push("reading-order"); return; }
  if (/^(optional|skip|bonus|essential|core)$/i.test(s)) { info.note = s.toLowerCase(); return; }
  info.groups.push(s);
}

function parseFileName(name) {
  const { base, ext } = splitExt(name);
  const info = { raw: name, ext, tags: [], groups: [] };
  let s = base.replace(SITE_TAG, "");
  const squashed = !/\s/.test(s.trim());   // "Batman_684_2009" style
  s = (squashed ? s.replace(/[_-]+/g, " ") : s.replace(/_/g, " ")).replace(/\s+/g, " ").trim();
  info.squashed = squashed;
  s = s.replace(/^(\d{1,4}(?:\.\d+)?\s*(?:[.)]|-)?\s*)[(\[](optional|opt\.?|skip|bonus|essential|core)[)\]]\s*/i,
    (_, lead, note) => { info.note = note.toLowerCase(); return lead; });
  const lead = s.match(LEAD_NUMBER);
  if (lead) info.lead = parseFloat(lead[1]);
  for (const m of s.matchAll(/\(([^()]*)\)|\[([^\[\]]*)\]/g)) readBracket(m[1] ?? m[2], info);
  let head = s.split(/\s*[(\[]/)[0].trim().replace(/\s*[-–,]\s*$/, "");
  const date = head.match(/,?\s*((?:19|20)\d\d)-\d\d-\d\d$/);
  if (date) { head = head.slice(0, date.index).trim(); info.year ||= +date[1]; }
  const trailingYear = head.match(new RegExp(String.raw`^(.*?\s#?${ISSUE_NUM})\s+((?:19|20)\d\d)\b.*$`));
  if (trailingYear && !isYear(parseFloat(trailingYear[1].split(/\s+/).pop()))) { head = trailingYear[1]; info.year ||= +trailingYear[2]; }
  const ofN = head.match(/\s+of\s+(\d+)$/i);
  if (ofN) { head = head.slice(0, ofN.index); info.ofCount = +ofN[1]; }
  info.head = head;
  info.parenRange = info.range;
  Object.assign(info, parseHead(head, squashed));
  if (info.parenRange) info.range = info.parenRange;
  if (info.issue == null && info.parenIssue) Object.assign(info, { series: head, title: undefined, issue: +info.parenIssue, issueLabel: info.parenIssue });
  return info;
}

// "Series v3 012 - Title", "Series 001-006", "Series - Title"
function parseHead(text, squashed = false) {
  const out = {};
  const range = text.match(/^(.*?)\s+#?(\d{1,4})\s*(?:-|–|\.{2,3}|…|to)\s*#?(\d{1,4})$/i);
  if (range && +range[2] < +range[3] && !isYear(+range[3])) { out.series = range[1]; out.range = [+range[2], +range[3]]; return tidySeries(out); }
  const vol = text.match(/^(.*?)\s+v(?:ol\.?)?\s*(\d{1,3})\b\s*(.*)$/i);
  if (vol && vol[1]) {
    out.series = vol[1]; out.volume = +vol[2];
    const rest = vol[3].trim();
    const issue = rest.match(new RegExp(String.raw`^#?(${ISSUE_NUM})(?:\s*[-–:]?\s*(.+))?$`));
    const span = rest.match(/^#?(\d{1,4})\s*[-–]\s*#?(\d{1,4})$/);
    if (span) out.range = [+span[1], +span[2]];
    else if (issue) { setIssue(out, issue[1]); if (issue[2] && !squashed) out.title = clean(issue[2]); }
    else if (rest) out.title = clean(rest.replace(/^[-–]\s*/, ""));
    return tidySeries(out);
  }
  const plain = text.match(new RegExp(String.raw`^(.*?)\s+#?(${ISSUE_NUM})\s*(?:[-–:]\s*(.+))?$`));
  if (plain && plain[1]) {
    if (isYear(parseFloat(plain[2])) && !plain[3]) { out.series = text; return tidySeries(out); }
    out.series = plain[1]; setIssue(out, plain[2]); if (plain[3]) out.title = clean(plain[3]);
    return tidySeries(out);
  }
  const mid = text.match(/^(.*?[A-Za-z].*?)\s+#?(\d{1,4})\s+([A-Za-z].*)$/);
  if (mid && !isYear(+mid[2])) { out.series = mid[1]; setIssue(out, mid[2]); if (!squashed) out.title = clean(mid[3]); return tidySeries(out); }
  const dash = text.match(/^(.*)\s+[-–]\s+(.+)$/);
  if (dash) { out.series = dash[1]; out.title = clean(dash[2]); } else out.series = text;
  return tidySeries(out);
}
function setIssue(o, label) { o.issueLabel = label; o.issue = parseFloat(label); }
function clean(s) { return s.replace(/\s+/g, " ").trim(); }
function tidySeries(o) { if (o.series) o.series = clean(o.series).replace(/[\s,-]+$/, ""); return o; }

function bookKind(p) {
  return p.extra ? "extra" : p.range ? "multi" : p.volume && p.issue == null ? "volume" : p.issue != null ? "issue" : "book";
}
function bookLabel(p) {
  let t = p.series || p.head;
  if (p.volume) t += ` v${p.volume}`;
  if (p.issue != null) t += ` #${String(p.issueLabel).replace(/^0+(?=\d)/, "")}`;
  if (p.range) t += ` #${p.range[0]}–${p.range[1]}`;
  if (p.title) t += ` – ${p.title}`;
  return t;
}

// Within one folder: is it a numbered reading order? Fill in kind and label; list gaps.
function settleFolder(parsed, folderVol, childOrders = []) {
  const withLead = parsed.filter((p) => p.lead != null);
  const ordered = parsed.length >= 2 && withLead.length / parsed.length >= 0.6;
  for (const p of parsed) {
    if (ordered && p.lead != null) {
      p.order = p.lead;
      Object.assign(p, { series: undefined, issue: undefined, issueLabel: undefined, title: undefined, volume: undefined, range: undefined },
        parseHead(p.head.replace(LEAD_NUMBER, ""), p.squashed));
      if (p.parenRange) p.range = p.parenRange;
      if (p.issue == null && p.parenIssue) Object.assign(p, { series: p.head.replace(LEAD_NUMBER, ""), title: undefined, issue: +p.parenIssue, issueLabel: p.parenIssue });
    }
    if (folderVol && !p.volume && p.series && p.series.toLowerCase() === folderVol.series.toLowerCase()) p.volume = folderVol.volume;
    p.kind = bookKind(p);
    p.label = bookLabel(p);
  }
  const gaps = [];
  if (ordered) {
    const nums = [...new Set([...parsed.filter((p) => p.order != null).map((p) => Math.floor(p.order)), ...childOrders.map(Math.floor)])].sort((a, b) => a - b);
    for (let i = 1; i < nums.length; i++) for (let n = nums[i - 1] + 1; n < nums[i]; n++) gaps.push(n);
  }
  return { ordered, gaps };
}

// Missing issue numbers within each series in a folder (3+ issues needed)
function issueGaps(parsed) {
  const bySeries = new Map();
  for (const p of parsed) {
    if (p.kind !== "issue" || p.order != null || !Number.isInteger(p.issue) || p.issue > 999) continue;
    const s = p.series + (p.volume ? ` v${p.volume}` : "");
    if (!bySeries.has(s)) bySeries.set(s, new Set());
    bySeries.get(s).add(p.issue);
  }
  const out = [];
  for (const [series, have] of bySeries) {
    if (have.size < 3) continue;
    const nums = [...have].sort((a, b) => a - b), missing = [];
    for (let n = Math.max(1, nums[0]); n <= nums.at(-1); n++) if (!have.has(n)) missing.push(n);
    out.push({ series, have: have.size, from: nums[0], to: nums.at(-1), missing });
  }
  return out;
}

// A folder name: "01 - Court of Owls (2011-2012)"
function parseFolderName(name) {
  const p = parseFileName(name);
  const lead = p.head.match(LEAD_NUMBER);
  const title = p.head.replace(LEAD_NUMBER, "").replace(/\s*-\s*$/, "");
  const years = p.yearFrom ? `${p.yearFrom}–${p.yearTo}` : p.year || "";
  const arc = /story arc/i.test(name);
  const vol = p.volume && p.issue == null && !p.title ? { series: p.series, volume: p.volume } : null;
  return { title, years, arc, order: lead ? parseFloat(lead[1]) : null, readingOrder: p.tags.includes("reading-order") || arc, range: p.range, vol };
}

// "Darkseid War/Darkseid War/..." -> drop the repeated folder
function dedupePath(dirs) {
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return dirs.filter((d, i) => i === 0 || norm(d) !== norm(dirs[i - 1]));
}

// Which picture is the cover: a file named cover/fc/front when pages start at 01, else the first
function coverIndex(names) {
  if (!names.length || !/(^|\D)0*1\D*$/.test(names[0].split("/").pop().replace(/\.\w+$/, ""))) return 0;
  for (let i = 0; i < names.length; i++) {
    const n = names[i].split("/").pop();
    if (/(^|[^a-z])(cover|fc|front)([^a-z]|$)/i.test(n) && !/variant/i.test(n) && !/(^|[^a-z])(back|bc)([^a-z]|$)/i.test(n)) return i;
  }
  return 0;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a, b) => collator.compare(a, b);
const IMAGE = /\.(jpe?g|png|webp|gif|avif|bmp|jxl)$/i;
const isPage = (n) => IMAGE.test(n) && !/(^|\/)(__macosx|\.)/i.test(n) && !/thumbs\.db$/i.test(n);

/* ======================================================================
   2. Storage, the RAR worker, file formats
   ====================================================================== */

const now = () => performance.now();
const ARCHIVE = /\.(cbr|cbz|rar|zip)$/i;
const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif", bmp: "image/bmp" };
const mimeOf = (n) => MIME[(n.split(".").pop() || "").toLowerCase()] || "image/jpeg";
const MEM_LIMIT = 250e6;            // RAR fallback: read whole files up to this size into memory
const keyOf = (e) => `${e.dir.join("/")}/${e.name}`;

// IndexedDB stores: kv (progress, index, root, activity, colors), covers, maps (RAR page maps)
const db = (() => {
  let opening, broken = null;
  const open = () => opening || (opening = new Promise((res, rej) => {
    const r = indexedDB.open("longbox", 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("kv"); r.result.createObjectStore("covers"); r.result.createObjectStore("maps"); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => { broken = r.error?.message || "storage unavailable"; rej(r.error); };
  }));
  const run = (store, mode, fn) => open().then((d) => new Promise((res, rej) => {
    const tx = d.transaction(store, mode), req = fn(tx.objectStore(store));
    tx.oncomplete = () => res(req && req.result);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  }));
  return {
    get: (s, k) => run(s, "readonly", (o) => o.get(k)).catch(() => {}),
    set: (s, k, v) => run(s, "readwrite", (o) => o.put(v, k)).catch((e) => { broken = e?.message || "save failed"; }),
    del: (s, k) => run(s, "readwrite", (o) => o.delete(k)).catch(() => {}),
    keys: (s) => run(s, "readonly", (o) => o.getAllKeys()).catch(() => []),
    get broken() { return broken; },
  };
})();

// worker.js: RAR reading off the main thread
const rar = (() => {
  let worker, nextId = 0;
  const jobs = new Map();
  const get = () => worker || (worker = new Worker(new URL("./worker.js?v=202612111500", document.baseURI)), worker.onmessage = (ev) => {
    const m = ev.data, job = jobs.get(m.id);
    if (!job) return;
    if (m.buf) job.onFile?.(m.name, m.buf);
    if (m.progress) job.onProgress?.(m.progress);
    if (m.done) { jobs.delete(m.id); m.error ? job.rej(new Error(m.error)) : job.res(m); }
  }, worker.onerror = (ev) => {
    for (const j of jobs.values()) j.rej(new Error("reader crashed: " + (ev.message || "")));
    jobs.clear(); worker = null;
  }, worker);
  return {
    call(op, file, opts = {}) {
      const { onFile, onProgress, ...rest } = opts;
      return new Promise((res, rej) => {
        const id = ++nextId;
        jobs.set(id, { res, rej, onFile, onProgress });
        get().postMessage({ id, op, file, ...rest });
      });
    },
  };
})();

async function sniffFormat(file) {
  const b = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const s = String.fromCharCode(...b.slice(0, 8));
  if (s.startsWith("Rar!\x1a\x07\x01\0")) return { fmt: "rar5" };
  if (s.startsWith("Rar!\x1a\x07\0")) return { fmt: "rar4", solid: b[9] === 115 && !!((b[10] | (b[11] << 8)) & 8) };
  if (b[0] === 80 && b[1] === 75) return { fmt: "zip" };
  return { fmt: "other" };
}

/* ======================================================================
   3. The library
   ====================================================================== */

const lib = { handle: null, root: "", granted: false, entries: [], byKey: new Map(), shelves: [], publishers: [], scannedAt: 0 };

async function loadRoot() {
  const h = await db.get("kv", "root");
  if (!h) return null;
  lib.handle = h; lib.root = h.name;
  try { lib.granted = (await h.queryPermission({ mode: "read" })) === "granted"; } catch { lib.granted = false; }
  return h;
}
async function pickRoot() {
  const h = await window.showDirectoryPicker({ id: "longbox-comics", mode: "read" });
  lib.handle = h; lib.root = h.name; lib.granted = true;
  await db.set("kv", "root", h);
  try { await navigator.storage?.persist?.(); } catch {}
  return h;
}
async function ensurePermission() {
  if (lib.granted) return true;
  if (!lib.handle) return false;
  try {
    let p = await lib.handle.queryPermission({ mode: "read" });
    if (p !== "granted") p = await lib.handle.requestPermission({ mode: "read" });
    lib.granted = p === "granted";
  } catch { lib.granted = false; }
  return lib.granted;
}

const dirCache = new Map();
async function dirHandle(parts) {
  const k = parts.join("/");
  if (dirCache.has(k)) return dirCache.get(k);
  const h = parts.length ? await (await dirHandle(parts.slice(0, -1))).getDirectoryHandle(parts.at(-1)) : lib.handle;
  dirCache.set(k, h);
  return h;
}
async function fileOf(e) {
  if (e.file) return e.file;
  if (!(await ensurePermission())) throw new Error("reconnect");
  const h = e.h || (await (await dirHandle(e.dir)).getFileHandle(e.name));
  e.file = await h.getFile();
  if (!e.size) { e.size = e.file.size; e.mtime = e.file.lastModified; }
  return e.file;
}
async function eachLimited(items, limit, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const n = i++; await fn(items[n], n); }
  }));
}

async function loadIndex() {
  const idx = await db.get("kv", "index");
  if (!idx || !lib.handle || idx.root !== lib.handle.name) return false;
  setEntries(idx.entries, idx.at);
  return true;
}
function setEntries(entries, at) {
  lib.entries = entries; lib.scannedAt = at;
  lib.byKey = new Map(entries.map((e) => [keyOf(e), e]));
  buildShelves();
}
let saveIndexTimer = 0;
function saveIndex(later) {
  clearTimeout(saveIndexTimer);
  const write = () => db.set("kv", "index", {
    root: lib.root, at: lib.scannedAt,
    entries: lib.entries.map(({ dir, name, size, mtime, fmt, solid, added }) => ({ dir, name, size, mtime, fmt, solid, added })),
  });
  if (later) saveIndexTimer = setTimeout(write, 1500);
  else return write();
}

// Walk the folder tree for comic files. Known files keep their details; new ones get an "added" time.
async function scanFolders(onNote) {
  const known = new Map(lib.entries.map((e) => [keyOf(e), e]));
  const firstScan = known.size === 0;
  const found = []; let dirs = 0; const t0 = now();
  dirCache.clear();
  async function walk(handle, parts) {
    dirs++;
    const sub = [];
    for await (const [name, h] of handle.entries()) {
      if (h.kind === "directory") { if (!name.startsWith(".")) sub.push([name, h]); }
      else if (ARCHIVE.test(name)) {
        const old = known.get([...parts, name].join("/"));
        found.push(old ? Object.assign(old, { h }) : { dir: parts, name, h, added: firstScan ? 0 : Date.now() });
      }
    }
    if (dirs % 4 === 0) onNote?.(`Looking through folders… ${found.length} comics so far`);
    await eachLimited(sub, 3, ([name, h]) => walk(h, [...parts, name]));
  }
  await walk(lib.handle, []);
  setEntries(found, Date.now());
  await saveIndex();
  return { count: found.length, ms: now() - t0, fresh: found.filter((e) => !e.size).length, added: firstScan ? 0 : found.filter((e) => !known.has(keyOf(e))).length };
}

// Background: fill in size and format for files not looked at yet
const fill = { paused: false, running: false };
async function fillDetails(onStep) {
  if (fill.running) return;
  fill.running = true;
  const todo = lib.entries.filter((e) => !e.size || !e.fmt);
  let done = 0;
  await eachLimited(todo, 3, async (e) => {
    while (fill.paused) await new Promise((r) => setTimeout(r, 500));
    try { Object.assign(e, await sniffFormat(await fileOf(e))); }
    catch (err) { if (err.message === "reconnect") return; e.fmt ||= "other"; }
    if (++done % 50 === 0) { saveIndex(true); onStep?.(done, todo.length); }
  });
  fill.running = false;
  await saveIndex();
  onStep?.(done, todo.length);
}

// Group files into shelves: Publisher / Shelf / (sub-folders become sections)
function buildShelves() {
  const byFolder = new Map();
  for (const e of lib.entries) {
    e.path = dedupePath(e.dir);
    e.key = keyOf(e);
    const k = e.path.join(" › ");
    if (!byFolder.has(k)) byFolder.set(k, []);
    e.p = parseFileName(e.name);
    byFolder.get(k).push(e);
  }
  // numbered sub-folders count towards their parent's reading order
  const childOrders = new Map();
  for (const k of byFolder.keys()) {
    const parts = k.split(" › ");
    if (parts.length > 1) {
      const parent = parts.slice(0, -1).join(" › "), ord = parseFolderName(parts.at(-1)).order;
      if (ord != null) (childOrders.get(parent) || childOrders.set(parent, []).get(parent)).push(ord);
    }
  }
  const shelves = new Map();
  for (const [k, books] of byFolder) {
    const path = books[0].path;
    const publisher = path.length ? path[0] : lib.root || "Library";
    const shelfName = path.length >= 2 ? path[1] : null;
    const id = shelfName ? `${publisher}/${shelfName}` : `${publisher}/`;
    const folder = path.length >= 2 ? parseFolderName(path.at(-1)) : { title: "Loose books", years: "" };
    const { ordered, gaps } = settleFolder(books.map((b) => b.p), folder.vol, childOrders.get(k) || []);
    books.sort((a, b) => (ordered ? (a.p.order ?? 1e9) - (b.p.order ?? 1e9) : 0) || byName(a.name, b.name));
    if (!shelves.has(id)) {
      const sf = shelfName ? parseFolderName(shelfName) : { title: "Loose books", years: "" };
      shelves.set(id, { id, publisher, title: sf.title, years: sf.years, loose: !shelfName, sections: [] });
    }
    shelves.get(id).sections.push({
      key: k, depth: path.length,
      title: path.length > 2 ? folder.title : null,
      order: path.length > 2 ? folder.order : null,
      crumbs: path.slice(2, -1).map((d) => parseFolderName(d).title),
      ordered, gaps, issueGaps: issueGaps(books.map((b) => b.p)), books,
    });
  }
  for (const s of shelves.values()) {
    s.sections.sort((a, b) => (a.depth > 2) - (b.depth > 2) || byName(a.key, b.key));
    // a reading order you set by hand (shelf Options › Set reading order) beats the file names;
    // comics it doesn't list (added later) keep their place after the ones it does
    const mine = savedOrder(s.id);
    if (mine) {
      const at = new Map(mine.map((k, i) => [k, i]));
      for (const sec of s.sections) sec.books.sort((a, b) => (at.get(a.key) ?? 1e9) - (at.get(b.key) ?? 1e9));
      s.custom = true;
    }
    s.books = s.sections.flatMap((x) => x.books);
    s.books.forEach((b, i) => { b.shelf = s; b.seq = i; });
  }
  lib.shelves = [...shelves.values()].sort((a, b) => byName(a.publisher, b.publisher) || a.loose - b.loose || byName(a.title, b.title));
  lib.publishers = [...new Set(lib.shelves.map((s) => s.publisher))];
}
const nextInShelf = (e) => e.shelf?.books[e.seq + 1] || null;

// Reading orders set by hand: lb_order:<shelf id> = the comics' keys, in order
const orderKey = (id) => "lb_order:" + id;
function savedOrder(id) {
  try { const list = JSON.parse(localStorage.getItem(orderKey(id)) || "null"); return Array.isArray(list) && list.length ? list : null; }
  catch { return null; }
}
function setOrder(id, keys) {
  if (keys) localStorage.setItem(orderKey(id), JSON.stringify(keys)); else localStorage.removeItem(orderKey(id));
  buildShelves();
  refresh();
}

/* ======================================================================
   4. Reading progress, activity and stats
   ====================================================================== */

// progress[key] = { page, pages, read, at (last change), readAt (finished in the reader) }
const progress = {};
let saveProgressTimer = 0;
function setProgress(key, change) {
  progress[key] = { ...(progress[key] || {}), ...change, at: Date.now() };
  saveProgress();
}
function saveProgress() {
  clearTimeout(saveProgressTimer);
  saveProgressTimer = setTimeout(() => db.set("kv", "progress", progress), 400);
}
async function loadProgress() { Object.assign(progress, (await db.get("kv", "progress")) || {}); }
const isRead = (e) => !!progress[e.key]?.read;
const isStarted = (e) => { const p = progress[e.key]; return !!p && !p.read && p.page > 0; };

function shelfStats(shelf) {
  let read = 0, started = 0;
  for (const b of shelf.books) { const p = progress[b.key]; if (p?.read) read++; else if (p?.page > 0) started++; }
  return { total: shelf.books.length, read, started };
}
const firstUnread = (shelf) => shelf.books.find((b) => !isRead(b)) || null;
const shelfActivity = (shelf) => Math.max(0, ...shelf.books.map((b) => progress[b.key]?.at || 0));

// activity["2026-12-10"] = pages turned that day (for streaks and the week's count)
const activity = {};
let saveActivityTimer = 0;
const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function notePageTurn() {
  const k = dayKey();
  activity[k] = (activity[k] || 0) + 1;
  clearTimeout(saveActivityTimer);
  saveActivityTimer = setTimeout(() => db.set("kv", "activity", activity), 1500);
}
async function loadActivity() { Object.assign(activity, (await db.get("kv", "activity")) || {}); }

// Reset (menu › Reset reading stats): "stats" clears the streak, pages per day and the
// finished dates; "all" also clears every read mark, page and path step marked done.
// Shelves, links, reading orders and settings stay. Undo puts it all back.
function resetMenu() {
  openSheet("Reset reading stats", "Start fresh, e.g. after testing. You can undo straight after.", [
    { label: "Reset the stats only (streak, pages, finished this month)", run: () => resetReading(false) },
    { label: "Reset everything: stats, read marks and pages, path steps marked done", danger: true, run: () => resetReading(true) },
  ]);
}
function resetReading(all) {
  const before = { progress: JSON.parse(JSON.stringify(progress)), activity: { ...activity }, done: {} };
  for (const k of Object.keys(activity)) delete activity[k];
  if (all) {
    for (const k of Object.keys(progress)) delete progress[k];
    for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k.startsWith("lb_pathDone:")) { before.done[k] = localStorage.getItem(k); localStorage.removeItem(k); } }
  } else for (const p of Object.values(progress)) delete p.readAt;
  const save = () => { db.set("kv", "activity", activity); saveProgress(); refresh(); };
  save();
  toast(all ? "Everything reset." : "Reading stats reset.", () => {
    for (const k of Object.keys(progress)) delete progress[k];
    Object.assign(progress, before.progress);
    Object.assign(activity, before.activity);
    for (const [k, v] of Object.entries(before.done)) localStorage.setItem(k, v);
    save();
  });
}
function readingStats() {
  const day = 864e5, today = new Date();
  let streak = 0;
  const d = new Date(today);
  if (!activity[dayKey(d)]) d.setDate(d.getDate() - 1);           // today not started yet: count from yesterday
  while (activity[dayKey(d)]) { streak++; d.setDate(d.getDate() - 1); }
  let week = 0;
  for (let i = 0; i < 7; i++) { const w = new Date(today.getTime() - i * day); week += activity[dayKey(w)] || 0; }
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
  let month = 0, read = 0;
  for (const e of lib.entries) {
    const p = progress[e.key];
    if (p?.read) { read++; if (p.readAt >= monthStart) month++; }
  }
  return { streak, week, month, read, total: lib.entries.length };
}

/* ======================================================================
   5. Opening books
   ====================================================================== */

// ZIP: read ahead in 4 MB pieces, since every SD-card read has a fixed cost
class ChunkedBlobReader extends LBZip.Reader {
  constructor(blob) { super(); this.blob = blob; this.size = blob.size; this.cs = -1; this.c = null; }
  async readUint8Array(off, len) {
    if (this.c && off >= this.cs && off + len <= this.cs + this.c.length) return this.c.subarray(off - this.cs, off - this.cs + len);
    const n = Math.min(Math.max(len, 4 << 20), this.size - off);
    this.c = new Uint8Array(await this.blob.slice(off, off + n).arrayBuffer());
    this.cs = off;
    return this.c.subarray(0, len);
  }
}

// A book: { pages: [names], complete, ready, getPage(i) -> Blob, forget(i), close() }
async function openBook(e) {
  const file = await fileOf(e);
  if (!e.fmt) Object.assign(e, await sniffFormat(file));
  if (e.fmt === "zip") {
    const zip = new LBZip.ZipReader(new ChunkedBlobReader(file));
    const entries = (await zip.getEntries()).filter((x) => !x.directory && isPage(x.filename)).sort((a, b) => byName(a.filename, b.filename));
    const cache = new Map();
    return {
      pages: entries.map((x) => x.filename), complete: true, ready: Promise.resolve(),
      getPage(i) { if (!cache.has(i)) cache.set(i, entries[i].getData(new LBZip.BlobWriter(mimeOf(entries[i].filename)))); return cache.get(i); },
      forget(i) { cache.delete(i); },
      close() { cache.clear(); zip.close().catch(() => {}); },
    };
  }
  if (e.fmt === "rar4" && !e.solid) {
    // page map: where every page sits in the file, saved after the first open
    const saved = await db.get("maps", e.key);
    const savedEntries = saved && saved.size === file.size ? saved.entries : null;
    const book = { pages: [], complete: false, onUpdate: null };
    const loading = new Map(), where = new Map();
    const addEntries = (list, complete) => {
      for (const x of list.filter((x) => isPage(x.name))) where.set(x.name, x);
      book.pages = [...where.keys()].sort(byName);
      book.complete = complete;
      book.onUpdate?.();
    };
    book.getPage = (i) => {
      const name = book.pages[i];
      if (!loading.has(name)) loading.set(name, new Promise((res, rej) => {
        const at = where.get(name); let blob = null;
        rar.call("page", file, { off: at.off, end: at.end, onFile: (_, buf) => blob = new Blob([buf], { type: mimeOf(name) }) })
          .then(() => blob ? res(blob) : rej(new Error("page missing")), rej);
      }));
      return loading.get(name);
    };
    book.forget = (i) => loading.delete(book.pages[i]);
    book.close = () => loading.clear();
    if (savedEntries) { addEntries(savedEntries, true); book.ready = Promise.resolve(); return book; }
    let firstPages; const gotFirst = new Promise((r) => firstPages = r);
    const sofar = [];
    book.ready = rar.call("map", file, { onProgress: (list) => { sofar.push(...list); addEntries(sofar, false); if (book.pages.length) firstPages(); } })
      .then((r) => {
        if (!r.map.ok) throw Object.assign(new Error(r.map.reason), { fallback: true });
        addEntries(r.map.entries, true); firstPages();
        db.set("maps", e.key, { size: file.size, entries: r.map.entries });
      });
    try { await Promise.race([gotFirst, book.ready]); }
    catch (err) { if (!err.fallback) throw err; e.solid = err.message === "solid" || e.solid; return openRarWhole(e, file); }
    book.ready.catch(() => {});
    return book;
  }
  if (e.fmt === "rar4" || e.fmt === "rar5") return openRarWhole(e, file);
  throw new Error("This file type can’t be opened yet.");
}

// RAR5, solid or unusual RARs: the worker unpacks them its own way
async function openRarWhole(e, file) {
  const mode = file.size <= MEM_LIMIT ? "mem" : "lazy";
  const info = await rar.call("open", file, { mode });
  const pages = info.info.entries.map((x) => x.name).filter(isPage).sort(byName);
  const cache = new Map(), solid = info.info.solid;
  let all = null;
  return {
    pages, complete: true, ready: Promise.resolve(),
    getPage(i) {
      if (cache.has(i)) return cache.get(i);
      let p;
      if (solid) {
        // solid: one pass unpacks everything in order
        if (!all) {
          const waiters = new Map(pages.map((n) => { let res; const pr = new Promise((r) => res = r); return [n, { pr, res }]; }));
          all = rar.call("extract", file, { mode, names: pages, onFile: (n, buf) => waiters.get(n)?.res(new Blob([buf], { type: mimeOf(n) })) });
          all.waiters = waiters;
          all.catch((err) => { for (const w of waiters.values()) w.res(Promise.reject(err)); });
        }
        p = all.waiters.get(pages[i]).pr;
      } else {
        p = new Promise((res, rej) => {
          let blob = null;
          rar.call("extract", file, { mode, names: [pages[i]], onFile: (n, buf) => blob = new Blob([buf], { type: mimeOf(n) }) })
            .then(() => blob ? res(blob) : rej(new Error("page missing")), rej);
        });
      }
      cache.set(i, p);
      return p;
    },
    forget(i) { if (!solid) cache.delete(i); },
    close() { cache.clear(); rar.call("close", file).catch(() => {}); },
  };
}

/* ======================================================================
   6. Covers and cover colours
   ====================================================================== */

const coverUrls = new Map();
const colors = {};                    // key -> "r,g,b"
let saveColorsTimer = 0;
async function loadColors() { Object.assign(colors, (await db.get("kv", "colors")) || {}); }
function rememberColor(key, rgb) {
  colors[key] = rgb;
  clearTimeout(saveColorsTimer);
  saveColorsTimer = setTimeout(() => db.set("kv", "colors", colors), 1500);
  document.querySelectorAll(`[data-tint="${CSS.escape(key)}"]`).forEach((el) => el.style.setProperty("--tint", rgb));
}

// Saved covers: "cm:" = one you picked in the reader (always wins). RAR covers moved to "c3:"
// on 2026-12-11, when the quick-cover rule was fixed, so any page picked by the old rule is redone.
const coverKey = (e) => (/\.(cbr|rar)$/i.test(e.name) ? "c3:" : "c2:") + e.key;
async function savedCover(e) {
  if (coverUrls.has(e.key)) return coverUrls.get(e.key);
  const blob = (await db.get("covers", "cm:" + e.key)) || (await db.get("covers", coverKey(e)));
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  coverUrls.set(e.key, url);
  if (!colors[e.key]) blobColor(blob).then((c) => c && rememberColor(e.key, c)).catch(() => {});
  return url;
}
async function makeCover(e) {
  const have = await savedCover(e);
  if (have) return have;
  const file = await fileOf(e);
  if (!e.fmt) Object.assign(e, await sniffFormat(file));
  let page = null;
  if (e.fmt === "rar4" && !e.solid) {
    try { await rar.call("cover", file, { onFile: (n, buf) => page = new Blob([buf], { type: mimeOf(n) }) }); }
    catch (err) { if (!/no-quick-cover/.test(err.message)) throw err; }
  }
  if (!page) {
    let book = await openBook(e);
    try {
      await book.ready.catch(() => {});
      // the page map stopped partway: its page list is incomplete, so unpack the RAR the other way
      if (book.complete === false) { book.close(); book = await openRarWhole(e, file); }
      if (!book.pages.length) throw new Error("no pages");
      page = await book.getPage(coverIndex(book.pages));
    } finally { book.close(); }
  }
  const small = await shrink(page, 360);
  await db.set("covers", coverKey(e), small);
  const url = URL.createObjectURL(small);
  coverUrls.set(e.key, url);
  blobColor(small).then((c) => c && rememberColor(e.key, c)).catch(() => {});
  return url;
}
async function shrink(blob, width) {
  let img;
  try { img = await createImageBitmap(blob, { resizeWidth: width, resizeQuality: "medium" }); }
  catch {
    const u = URL.createObjectURL(blob), im = new Image();
    im.src = u; await im.decode();
    const c = document.createElement("canvas");
    c.width = width; c.height = Math.round(im.naturalHeight * width / im.naturalWidth);
    c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
    URL.revokeObjectURL(u); img = c;
  }
  const out = document.createElement("canvas");
  out.width = img.width; out.height = img.height;
  out.getContext("2d").drawImage(img, 0, 0);
  return new Promise((r) => out.toBlob(r, "image/jpeg", 0.84));
}
// The cover's most colourful average, nudged so it reads on the dark background
async function blobColor(blob) {
  const bmp = await createImageBitmap(blob, { resizeWidth: 24, resizeHeight: 36 });
  const c = document.createElement("canvas"); c.width = 24; c.height = 36;
  const g = c.getContext("2d"); g.drawImage(bmp, 0, 0);
  const d = g.getImageData(0, 0, 24, 36).data;
  let r = 0, gr = 0, b = 0, w = 0;
  for (let i = 0; i < d.length; i += 4) {
    const max = Math.max(d[i], d[i + 1], d[i + 2]), min = Math.min(d[i], d[i + 1], d[i + 2]);
    const weight = (max - min) / 255 + 0.05;             // saturated pixels count more
    r += d[i] * weight; gr += d[i + 1] * weight; b += d[i + 2] * weight; w += weight;
  }
  if (!w) return null;
  let rgb = [r / w, gr / w, b / w];
  const top = Math.max(...rgb);
  if (top < 150) rgb = rgb.map((v) => v * (150 / Math.max(top, 1)));   // lift dark covers
  return rgb.map((v) => Math.round(Math.min(255, v))).join(",");
}

// Covers load as their tiles scroll near the screen
const coverQueue = [];
let coverBusy = false;
const coverFailed = new Set();
const coverWatch = new IntersectionObserver((list) => {
  for (const it of list) if (it.isIntersecting) { coverWatch.unobserve(it.target); wantCover(it.target); }
}, { rootMargin: "400px" });
async function wantCover(el) {
  const e = lib.byKey.get(el.dataset.k);
  if (!e) return;
  const url = await savedCover(e);
  if (url) { showCover(el, url); return; }
  if (!lib.granted || coverFailed.has(e.key)) return;
  coverQueue.push(el);
  pumpCovers();
}
function showCover(el, url) { el.style.backgroundImage = `url("${url}")`; el.classList.add("has"); }
async function pumpCovers() {
  if (coverBusy || fill.paused) return;
  const el = coverQueue.shift();
  if (!el) return;
  coverBusy = true;
  const e = lib.byKey.get(el.dataset.k);
  try {
    const url = await makeCover(e);
    document.querySelectorAll(`.cv[data-k="${CSS.escape(e.key)}"]`).forEach((x) => showCover(x, url));
  } catch { coverFailed.add(e.key); el.classList.add("err"); }
  coverBusy = false;
  pumpCovers();
}
function watchCovers() {
  coverQueue.length = 0;
  main.querySelectorAll(".cv").forEach((el) => coverWatch.observe(el));
}

/* ======================================================================
   7. Screens
   ====================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const main = $("#main");
let view = { v: "home" };
const NEW_DAYS = 14;
const isNew = (e) => e.added && Date.now() - e.added < NEW_DAYS * 864e5;
const tintStyle = (key) => colors[key] ? ` style="--tint:${colors[key]}"` : "";

function note(text, button) {
  const n = $("#note");
  n.hidden = !text;
  $("#noteText").textContent = text || "";
  const b = $("#noteBtn");
  b.hidden = !button;
  if (button) { b.textContent = button.label; b.onclick = button.run; }
}

const KIND_BADGE = { multi: "multi-issue", extra: "extra", volume: "collected" };

// One book tile
function tile(e, { order = false, big = false, sub = null, num = null, dim = false } = {}) {
  const p = progress[e.key], read = p?.read;
  const pct = !read && p?.pages ? Math.round((p.page + 1) / p.pages * 100) : 0;
  const badge = e.p.note || KIND_BADGE[e.p.kind] || "";
  const line = sub ?? [e.p.year, read ? "read" : pct ? `page ${p.page + 1} of ${p.pages}` : ""].filter(Boolean).join(" · ");
  return `<button class="bk${big ? " big" : ""}${read ? " done" : ""}${dim ? " dim" : ""}" data-k="${esc(e.key)}">
    <span class="cv" data-k="${esc(e.key)}"><span class="fb">${esc(e.p.label)}</span>
    ${num != null ? `<span class="ord">${num}</span>` : order && e.p.order != null ? `<span class="ord">${esc(e.p.order)}</span>` : ""}${badge ? `<span class="kb">${esc(badge)}</span>` : ""}
    ${!read && isNew(e) ? '<span class="nw">NEW</span>' : ""}
    ${read ? '<span class="tick" aria-label="read"></span>' : ""}${pct ? `<span class="pg"><i style="width:${pct}%"></i></span>` : ""}</span>
    <span class="cap">${esc(e.p.label)}</span>${line ? `<span class="sub">${esc(line)}</span>` : ""}</button>`;
}

function go(next, push = true) {
  view = next;
  if (push) history.pushState(next, "");
  if (document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) document.startViewTransition(render);
  else render();
}
function render() {
  if (arrange && !(view.v === "shelf" && view.id === arrange.id)) arrange = null;
  $("#q").value = view.v === "search" ? view.q : "";
  if (!lib.handle) return renderWelcome();
  if (view.v === "shelf") renderShelf(lib.shelves.find((s) => s.id === view.id));
  else if (view.v === "search") renderSearch(view.q);
  else if (view.v === "missing") renderMissing();
  else if (view.v === "path") renderPath(pathById(view.id));
  else if (view.v === "step") { const p = pathById(view.path); renderStep(p, p?.byId.get(view.step)); }
  else renderHome();
  watchCovers();
}

function renderWelcome() {
  main.innerHTML = `<section class="welcome">
    <div class="w-art" aria-hidden="true">${[0, 1, 2, 3, 4].map((i) => `<span style="--i:${i}"></span>`).join("")}</div>
    <div class="w-text"><h1>Your comics, on proper shelves.</h1>
    <p>Point Longbox at your comics folder. It reads CBR and CBZ files where they are: nothing is copied and nothing leaves this tablet.</p>
    <ol><li>Tap <b>Choose comics folder</b>.</li><li>Pick <b>SD card › Comics</b>, then <b>Use this folder</b> and <b>Allow</b>.</li></ol>
    <button class="btn" id="pick">Choose comics folder</button>
    ${"showDirectoryPicker" in window ? "" : '<p class="warn">This browser can’t open folders. Use Chrome on Android, or Chrome or Edge on a computer.</p>'}</div></section>`;
  $("#pick").onclick = chooseFolder;
}

const SHELF_FILTERS = [["all", "All"], ["progress", "In progress"], ["new", "Not started"], ["done", "Finished"]];
let shelfFilter = localStorage.getItem("lb_shelfFilter") || "all";
function shelfState(s) {
  const st = shelfStats(s);
  return st.read === st.total ? "done" : st.read || st.started ? "progress" : "new";
}

function renderHome() {
  const inProgress = lib.entries.filter(isStarted).sort((a, b) => progress[b.key].at - progress[a.key].at);
  const hero = inProgress[0] || null;
  const upNext = lib.shelves
    .filter((s) => { const st = shelfStats(s); return (st.read || st.started) && st.read < st.total; })
    .sort((a, b) => shelfActivity(b) - shelfActivity(a))
    .map(firstUnread)
    .filter((e) => e && !isStarted(e))
    .slice(0, 14);
  const fresh = lib.entries.filter((e) => isNew(e) && !isRead(e)).sort((a, b) => b.added - a.added).slice(0, 20);
  let html = "";

  if (hero) {
    const p = progress[hero.key], pct = Math.round((p.page + 1) / p.pages * 100);
    html += `<section class="hero home-hero" data-tint="${esc(hero.key)}"${tintStyle(hero.key)}>
      <div class="hero-bg cv" data-k="${esc(hero.key)}"></div>
      <div class="hero-in hh">
        <button class="bk hh-cover" data-k="${esc(hero.key)}" aria-label="Continue ${esc(hero.p.label)}"><span class="cv" data-k="${esc(hero.key)}"><span class="fb">${esc(hero.p.label)}</span></span></button>
        <div class="hh-text"><p class="eyebrow">Currently reading</p><h1>${esc(hero.p.label)}</h1>
        <p class="hero-m">${esc(hero.shelf?.title || "")}${hero.shelf ? " · " : ""}page ${p.page + 1} of ${p.pages}</p>
        <span class="meter wide"><i style="width:${pct}%"></i></span>
        <button class="btn" data-open="${esc(hero.key)}">Continue reading</button></div>
      </div></section>`;
  }
  const rest = inProgress.slice(1, 13);
  if (rest.length) html += `<section class="band"><h2 class="h">Continue reading</h2><div class="row">${rest.map((e) => tile(e, { big: true })).join("")}</div></section>`;
  if (upNext.length) html += `<section class="band"><h2 class="h">Up next</h2><div class="row">${upNext.map((e) => tile(e, { big: true, sub: `Next in ${e.shelf.title}` })).join("")}</div></section>`;
  html += pathCards();
  if (fresh.length) html += `<section class="band"><h2 class="h">New in your library</h2><div class="row">${fresh.map((e) => tile(e)).join("")}</div></section>`;

  if (lib.entries.length) {
    const st = readingStats();
    html += `<section class="band"><h2 class="h">Your reading</h2><div class="stats">
      <div class="stat"><b>${st.streak}</b><span>${st.streak === 1 ? "day" : "days"} in a row</span></div>
      <div class="stat"><b>${st.week}</b><span>pages this week</span></div>
      <div class="stat"><b>${st.month}</b><span>finished this month</span></div>
      <div class="stat"><b>${st.read}<small> / ${st.total}</small></b><span>comics read</span><span class="meter"><i style="width:${st.total ? Math.round(st.read / st.total * 100) : 0}%"></i></span></div>
    </div></section>`;
  }

  if (lib.shelves.length) {
    html += `<div class="band chips" role="group" aria-label="Show shelves">${SHELF_FILTERS.map(([k, label]) =>
      `<button class="chip${shelfFilter === k ? " on" : ""}" data-filter="${k}" aria-pressed="${shelfFilter === k}">${label}</button>`).join("")}</div>`;
  }
  for (const pub of lib.publishers) {
    const all = lib.shelves.filter((s) => s.publisher === pub);
    const shown = all.filter((s) => shelfFilter === "all" || shelfState(s) === shelfFilter);
    if (!shown.length) continue;
    const count = all.reduce((n, s) => n + s.books.length, 0);
    const counts = `${plural(all.length, "shelf", "shelves")} · ${plural(count, "comic", "comics")}`;
    if (look().boxes) html += longbox(pub, counts, shown);
    else html += `<section class="band pubband"><div class="pubhead"><h2 class="pub">${esc(pub)}</h2><p>${counts}</p></div><div class="shelves">${shown.map(shelfCard).join("")}</div></section>`;
  }
  if (lib.shelves.length && !lib.shelves.some((s) => shelfFilter === "all" || shelfState(s) === shelfFilter))
    html += `<section class="band"><p class="empty">No shelves are “${esc(SHELF_FILTERS.find((f) => f[0] === shelfFilter)[1].toLowerCase())}” yet.</p></section>`;
  if (!lib.entries.length) html += `<section class="band"><p class="empty">No CBR or CBZ files found in “${esc(lib.root)}”. Try <button class="link" id="again">choosing another folder</button>.</p></section>`;
  main.innerHTML = html;
  $("#again")?.addEventListener("click", chooseFolder);
}

function shelfCard(s) {
  const st = shelfStats(s), pct = Math.round(st.read / st.total * 100), first = s.books.slice(0, 3);
  const fresh = s.books.filter((b) => isNew(b) && !isRead(b)).length;
  return `<button class="shelf" data-shelf="${esc(s.id)}" data-tint="${esc(s.books[0].key)}"${tintStyle(s.books[0].key)}>
    <span class="stack">${first.map((b, i) => `<span class="cv" data-k="${esc(b.key)}" style="--i:${i}"><span class="fb">${esc(b.p.label)}</span></span>`).reverse().join("")}</span>
    <span class="sh-t">${esc(s.title)}${fresh ? ` <span class="nw inline">${fresh} new</span>` : ""}</span>
    <span class="sh-m">${esc([s.years, plural(st.total, "comic", "comics")].filter(Boolean).join(" · "))}</span>
    <span class="meter" aria-label="${st.read} of ${st.total} read"><i style="width:${pct}%"></i></span>
    <span class="sh-m">${st.read === st.total ? "finished" : st.read ? `${st.read} of ${st.total} read` : st.started ? "started" : "not started"}</span></button>`;
}

// ---- Looks: Classic, Comic shop, Comic shop + Longboxes ----
// Comic shop is styling only (body class theme-comic). Longboxes also changes how the
// home page draws publishers: each publisher is a cardboard box, each shelf a divider
// card with its first covers sticking up out of the box.
const LOOKS = {
  classic: { label: "Classic", note: "The original look." },
  comic: { label: "Comic shop", note: "Halftone dots, ink outlines, burst badges.", comic: true },
  boxes: { label: "Comic shop + Longboxes", note: "Shelves become dividers in cardboard longboxes.", comic: true, boxes: true },
};
// Comic shop is the chosen look (2026-12-10). The one-time switch below moves anyone who
// tried another look during the trial onto it; the picker still offers the others.
if (localStorage.getItem("lb_lookChosen") !== "comic") { localStorage.setItem("lb_look", "comic"); localStorage.setItem("lb_lookChosen", "comic"); }
const lookName = () => LOOKS[localStorage.getItem("lb_look")] ? localStorage.getItem("lb_look") : "comic";
const look = () => LOOKS[lookName()];
function applyLook() {
  document.body.classList.toggle("theme-comic", !!look().comic);
  document.body.classList.toggle("theme-boxes", !!look().boxes);
}
function lookMenu() {
  openSheet("Change the look", "Try each one: it only changes how Longbox looks.", Object.entries(LOOKS).map(([k, l]) => ({
    label: `${k === lookName() ? "✓ " : ""}${l.label}: ${l.note}`,
    run: () => { localStorage.setItem("lb_look", k); applyLook(); refresh(); toast(`Look: ${l.label}.`); },
  })));
}

const BOX_PEEK = 3;           // covers sticking up behind each divider
function longbox(pub, counts, shelves) {
  return `<section class="band box-band"><div class="lbox">
    <div class="lbox-row">${shelves.map(boxDivider).join("")}</div>
    <div class="lbox-front"><span class="lbox-hand" aria-hidden="true"></span>
      <div class="lbox-label"><h2 class="lbox-pub">${esc(pub)}</h2><p>${counts}</p></div>
      <span class="lbox-hand" aria-hidden="true"></span></div>
  </div></section>`;
}
function boxDivider(s) {
  const st = shelfStats(s), pct = Math.round(st.read / st.total * 100);
  const fresh = s.books.filter((b) => isNew(b) && !isRead(b)).length;
  const peek = s.books.slice(0, BOX_PEEK);
  return `<button class="shelf file" data-shelf="${esc(s.id)}" data-tint="${esc(s.books[0].key)}"${tintStyle(s.books[0].key)}>
    <span class="file-covers">${peek.map((b, i) => `<span class="cv" data-k="${esc(b.key)}" style="--i:${i}"><span class="fb">${esc(b.p.label)}</span></span>`).reverse().join("")}</span>
    <span class="file-card"><span class="file-tab">${esc(s.title)}</span>
      <span class="file-meta">${esc([s.years, plural(st.total, "comic", "comics")].filter(Boolean).join(" · "))}</span>
      <span class="meter" aria-label="${st.read} of ${st.total} read"><i style="width:${pct}%"></i></span>
      <span class="file-meta">${st.read === st.total ? "finished" : st.read ? `${st.read} of ${st.total} read` : st.started ? "started" : "not started"}${fresh ? ` <span class="nw inline">${fresh} new</span>` : ""}</span>
    </span></button>`;
}

const hideRead = () => localStorage.getItem("lb_hideRead") === "on";
function shelfGapLines(s) {
  return s.sections.flatMap((sec) => [
    ...(sec.gaps.length ? [`missing numbers ${sec.gaps.slice(0, 6).join(", ")}${sec.gaps.length > 6 ? "…" : ""}${sec.title ? ` in ${sec.title}` : ""}`] : []),
    ...sec.issueGaps.filter((g) => g.missing.length).map((g) => `${g.series}: ${plural(g.missing.length, "issue", "issues")} missing between #${g.from} and #${g.to}`),
  ]);
}

// Set reading order: tap the comics in the order you want; Save keeps it (in this browser,
// and in backups). Comics you don't tap go after the ones you did, in their current order.
let arrange = null; // { id: shelf id, keys: [tapped, in order] }
function startArrange(s) { arrange = { id: s.id, keys: [] }; render(); }
function arrangeTap(e) {
  const i = arrange.keys.indexOf(e.key);
  if (i >= 0) arrange.keys.splice(i, 1); else arrange.keys.push(e.key);
  refresh();
}
function saveArrange(s) {
  const before = savedOrder(s.id), keys = [...arrange.keys, ...s.books.map((b) => b.key).filter((k) => !arrange.keys.includes(k))];
  arrange = null;
  setOrder(s.id, keys);
  toast("Reading order saved.", () => setOrder(s.id, before));
}
function arrangeHero(s) {
  const n = arrange.keys.length, all = n === s.books.length;
  return `<section class="hero arrange"><div class="hero-in">
    <h1>${esc(s.title)}</h1>
    <p class="hero-m"><b>Set reading order:</b> tap the comics in the order to read them. Tap a numbered one again to take it out.
      ${n && !all ? ` Any you don't tap go after the rest.` : ""}</p>
    <p class="hero-m arrange-count">${n} of ${s.books.length} placed</p>
    <div class="hero-acts"><button class="btn" id="arrSave"${n ? "" : " disabled"}>Save order</button>
    <button class="chip" id="arrUndo"${n ? "" : " disabled"}>Undo last</button>
    <button class="chip" id="arrCancel">Cancel</button></div>
  </div></section>`;
}
function renderShelf(s) {
  if (!s) { go({ v: "home" }, false); return; }
  if (arrange && arrange.id === s.id) {
    let html = arrangeHero(s);
    for (const sec of s.sections) {
      if (!sec.books.length) continue;
      if (sec.title) html += `<h3 class="sech">${sec.crumbs.length ? `<span class="crumb">${esc(sec.crumbs.join(" › "))}</span>` : ""}${esc(sec.title)}</h3>`;
      html += `<div class="grid">${sec.books.map((b) => { const i = arrange.keys.indexOf(b.key); return tile(b, { num: i >= 0 ? i + 1 : null, dim: i < 0 && arrange.keys.length > 0 }); }).join("")}</div>`;
    }
    main.innerHTML = html;
    $("#arrSave").onclick = () => saveArrange(s);
    $("#arrUndo").onclick = () => { arrange.keys.pop(); refresh(); };
    $("#arrCancel").onclick = () => { arrange = null; refresh(); };
    if (!view.keepScroll) window.scrollTo(0, 0);
    return;
  }
  const st = shelfStats(s), next = firstUnread(s), gaps = shelfGapLines(s), hide = hideRead();
  const lead = next || s.books[0];
  let html = `<section class="hero" data-tint="${esc(lead.key)}"${tintStyle(lead.key)}><div class="hero-bg cv" data-k="${esc(lead.key)}"></div><div class="hero-in">
    <div class="hero-top"><button class="back" id="back" aria-label="Back to library">‹ ${esc(s.publisher)}</button>
    <button class="back" id="shelfMenu" aria-label="Shelf options">⋯ Options</button></div>
    <h1>${esc(s.title)}</h1><p class="hero-m">${esc([s.years, plural(st.total, "comic", "comics"), st.read ? `${st.read} read` : ""].filter(Boolean).join(" · "))}${readsRtl(s) ? " · right to left" : ""}${s.custom ? " · your reading order" : ""}</p>
    <span class="meter wide"><i style="width:${Math.round(st.read / st.total * 100)}%"></i></span>
    <div class="hero-acts">${next ? `<button class="btn" id="cont">${st.read || st.started ? "Continue" : "Start"}: ${esc(next.p.label)}</button>` : '<p class="hero-m">All read.</p>'}
    <button class="chip${hide ? " on" : ""}" id="hideRead" aria-pressed="${hide}">Hide read</button></div>
    ${gaps.length ? `<details class="gaps"><summary>${plural(gaps.length, "gap", "gaps")} in this shelf</summary><ul>${gaps.map((g) => `<li>${esc(g)}</li>`).join("")}</ul></details>` : ""}
  </div></section>`;
  let shown = 0;
  for (const sec of s.sections) {
    const books = hide ? sec.books.filter((b) => !isRead(b)) : sec.books;
    if (!books.length) continue;
    shown += books.length;
    if (sec.title) html += `<h3 class="sech">${sec.crumbs.length ? `<span class="crumb">${esc(sec.crumbs.join(" › "))}</span>` : ""}${sec.order != null ? `<span class="step">${esc(sec.order)}</span>` : ""}${esc(sec.title)}</h3>`;
    html += `<div class="grid">${books.map((b) => tile(b, { order: sec.ordered, num: s.custom ? b.seq + 1 : null })).join("")}</div>`;
  }
  if (!shown) html += `<section class="band"><p class="empty">Everything on this shelf is read. <button class="link" id="showRead">Show read books</button></p></section>`;
  main.innerHTML = html;
  $("#back").onclick = () => history.back();
  $("#cont")?.addEventListener("click", () => openReader(next));
  $("#shelfMenu").onclick = () => shelfMenu(s);
  const toggleHide = () => { localStorage.setItem("lb_hideRead", hideRead() ? "off" : "on"); render(); };
  $("#hideRead").onclick = toggleHide;
  $("#showRead")?.addEventListener("click", toggleHide);
  if (!view.keepScroll) window.scrollTo(0, 0);
}

function renderSearch(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = lib.entries.filter((e) => {
    const hay = `${e.p.label} ${e.name} ${e.shelf?.title || ""} ${e.path.join(" ")}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }).slice(0, 150);
  main.innerHTML = `<section class="band"><h2 class="h">${hits.length ? `${hits.length >= 150 ? "150+" : hits.length} matches for “${esc(q)}”` : `Nothing matches “${esc(q)}”`}</h2><div class="grid">${hits.map((e) => tile(e)).join("")}</div></section>`;
}

// Every gap in every shelf, as a shopping list
function missingText() {
  const lines = [];
  for (const pub of lib.publishers) {
    const shelves = lib.shelves.filter((s) => s.publisher === pub).map((s) => [s, shelfGapLines(s)]).filter(([, g]) => g.length);
    if (!shelves.length) continue;
    lines.push(pub.toUpperCase());
    for (const [s, g] of shelves) { lines.push(`  ${s.title}`); for (const l of g) lines.push(`    - ${l}`); }
  }
  return lines.join("\n");
}
function renderMissing() {
  let html = `<section class="band"><button class="back plain" id="back">‹ Library</button><h2 class="h">Missing issues</h2>
    <p class="empty">Gaps Longbox found in your shelves: skipped reading-order numbers and missing issues in a run. Some may be left out on purpose.</p>`;
  let any = false;
  for (const pub of lib.publishers) {
    const shelves = lib.shelves.filter((s) => s.publisher === pub).map((s) => [s, shelfGapLines(s)]).filter(([, g]) => g.length);
    if (!shelves.length) continue;
    any = true;
    html += `<h3 class="pub small">${esc(pub)}</h3><div class="missing">${shelves.map(([s, g]) =>
      `<div class="miss"><button class="link" data-shelf-link="${esc(s.id)}">${esc(s.title)}</button><ul>${g.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>`).join("")}</div>`;
  }
  html += any ? `<p><button class="btn" id="copyMissing">Copy the list</button></p>` : `<p class="empty">No gaps found.</p>`;
  main.innerHTML = html + "</section>";
  $("#back").onclick = () => history.back();
  $("#copyMissing")?.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(missingText()); toast("Copied the missing-issues list."); }
    catch { toast("Couldn’t copy here."); }
  });
  window.scrollTo(0, 0);
}

async function chooseFolder() {
  try { await pickRoot(); }
  catch (e) { if (e.name !== "AbortError") note(`Couldn’t open that folder (${e.name}).`); return; }
  render();
  await rescan(true);
}
async function rescan(first) {
  note(first ? "Looking through your folders…" : "Checking for new comics…");
  try {
    const r = await scanFolders((t) => note(t));
    note(`${plural(r.count, "comic", "comics")} found.${r.added ? ` ${r.added} new.` : ""}${r.fresh ? " Covers and details fill in as you browse." : ""}`);
    setTimeout(() => { if ($("#noteText").textContent.includes("found")) note(""); }, 5000);
    render();
    fillDetails().then(() => { if (view.v !== "reader") render(); });
  } catch (e) {
    note(`Scan stopped: ${e.message}`, { label: "Try again", run: () => rescan(first) });
  }
}
async function reconnect() {
  if (await ensurePermission()) { note(""); render(); fillDetails(); return true; }
  note("Chrome needs one tap to let Longbox read your comics again.", { label: "Reconnect", run: reconnect });
  return false;
}

/* ======================================================================
   7b. Reading paths (the data is in paths.js)
   ====================================================================== */

// Saved per path and step (all in localStorage, so backups include them):
//   lb_pathMode:<path>          "lean" or "full"
//   lb_pathLink:<path>:<step>   the shelves you linked by hand, as a JSON list ("[]" = not in your library)
//   lb_pathDone:<path>:<step>   "1" = you marked the step done yourself (e.g. read it elsewhere)
const TAGS = { core: "core", rec: "recommended", opt: "optional" };
const words = (s) => String(s).toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
const PATHS = (window.LB_PATHS || []).map((p) => {
  p.steps = [];
  p.eras.forEach((era, ei) => {
    const eraYear = +(era.title.match(/\b(19|20)\d\d\b/)?.[0] || 0);   // "2004–2010" -> 2004; none -> no check
    era.steps.forEach((s) => { s.id = s.id || words(s.t).join("-"); s.era = ei; s.from ??= eraYear; p.steps.push(s); });
  });
  p.byId = new Map(p.steps.map((s) => [s.id, s]));
  return p;
});
const pathById = (id) => PATHS.find((p) => p.id === id);
const linkKey = (p, s) => `lb_pathLink:${p.id}:${s.id}`;
const doneKey = (p, s) => `lb_pathDone:${p.id}:${s.id}`;
const isLinkedByHand = (p, s) => localStorage.getItem(linkKey(p, s)) != null;
const pathMode = (p) => localStorage.getItem(`lb_pathMode:${p.id}`) === "full" ? "full" : "lean";
// Lean: core and recommended steps, no full-runs-only steps. Full runs: everything.
const shownIn = (s, mode) => mode === "full" || (!s.full && s.tag !== "opt");

// does `phrase` appear word for word, in order, inside `hay`? (both are word lists)
function hasPhrase(hay, phrase) {
  outer: for (let i = 0; i + phrase.length <= hay.length; i++) {
    for (let j = 0; j < phrase.length; j++) if (hay[i + j] !== phrase[j]) continue outer;
    return true;
  }
  return false;
}
// Does a step's name rule (m, not, from in paths.js) pick a folder? hay = the folder's name
// as words, years = its "(2009-2011)" text, start = the year it starts (0 = unknown)
function nameHits(s, hay, years, start, book = false) {
  const items = (s.m ?? [s.t]).map((x) => typeof x === "string" ? { w: x } : x);
  if ((s.not || []).some((w) => hay.includes(w.toLowerCase()))) return [];
  // an older series with the same name (Secret War 1984 vs 2004): skip folders that start
  // more than 2 years before the step's era (a step's `from` overrides; 0 = no check)
  if (s.from && start && start < s.from - 2) return [];
  return items.filter((it) => {
    // a single comic carries one year, so a run's "^2009" also takes 2010-2011 issues
    const runYear = book && /^\^(\d{4})$/.exec(it.y || "");
    if (runYear ? !(start >= +runYear[1] && start <= +runYear[1] + 2) : it.y && !new RegExp(it.y).test(String(years || start || ""))) return false;
    const ph = words(it.w);
    return it.exact ? hay.join(" ") === ph.join(" ") : hasPhrase(hay, ph);
  });
}
const yearsOf = (books) => { const ys = books.map((b) => b.p.yearFrom || b.p.year).filter((n) => n && isYear(n)); return ys.length ? Math.min(...ys) : 0; };
const sectionStart = (sec) => sec.start ?? (sec.start = yearsOf(sec.books));

// Loose comics a path may use: those straight in the comics folder (any path) and those
// straight in the path's publisher folder (e.g. a file sitting in Marvel/ itself)
const isRootShelf = (sh) => sh.loose && sh.books[0]?.path.length === 0;
const looseFor = (p, sh) => sh.loose && (isRootShelf(sh) || sh.publisher.toLowerCase() === p.publisher.toLowerCase());
// Does a step name this loose comic? Its name before any brackets, e.g. "Secret War" from
// "Secret War (2009).cbr", checked like a folder name; issue ranges count here too.

// A single issue goes by its series ("Final Crisis" from "Final Crisis 001 - Superman Beyond");
// a trade or book with no issue number goes by its whole name, so "Forever Evil - Arkham War"
// is told apart from "Forever Evil" and "Justice League v5 - Forever Heroes" is found by its title.
function bookHits(s, b) {
  const y = b.p.yearFrom || b.p.year || 0;
  const name = b.p.issue == null ? b.p.head || b.p.series : b.p.series || b.p.head;
  const hits = nameHits(s, b.words || (b.words = words(name || "")), String(y || ""), y, true);
  return hits.length && (!hits.every((it) => it.r) || inRanges(b, hits.map((it) => it.r)));
}

// Sub-folders a step names, e.g. "06 - Batman & Robin" inside a Morrison folder, and loose
// comics it names: key -> step id (the first step in path order wins). Rebuilt when the library changes.
function sectionClaims(p) {
  if (p.claims?.of === lib.shelves) return p.claims.map;
  const map = new Map(), pub = p.publisher.toLowerCase();
  for (const s of p.steps) for (const sh of lib.shelves) {
    if (looseFor(p, sh)) {
      for (const b of sh.books) if (!map.has(b.key) && bookHits(s, b)) map.set(b.key, s.id);
      continue;
    }
    if (sh.loose || sh.publisher.toLowerCase() !== pub) continue;
    for (const sec of sh.sections) {
      if (!sec.title || map.has(sec.key)) continue;
      if (nameHits(s, sec.words || (sec.words = words(sec.title)), "", sectionStart(sec)).length) map.set(sec.key, s.id);
    }
  }
  // A step with no folder or sub-folder of its own looks for its comics by file name inside
  // other folders: "05 - Final Crisis 001.cbr" in a flat Morrison reading-order folder.
  // Steps that have their own folder never take comics out of others (no tie-ins pulled out of events),
  // and nothing is taken out of an event's own folder: The Flash #21 stays in "Batman - The Button",
  // while a run's folder (Morrison's Batman) can hand its events out.
  const owned = new Set(map.values());
  const shelfHit = (s, sh) => nameHits(s, sh.words || (sh.words = words(sh.title)), sh.years, shelfStart(sh)).length > 0;
  const mine = lib.shelves.filter((sh) => !sh.loose && sh.publisher.toLowerCase() === pub);
  const eventShelf = new Set(mine.filter((sh) => p.steps.some((s) => !s.run && shelfHit(s, sh))).map((sh) => sh.id));
  for (const s of p.steps) {
    if (owned.has(s.id)) continue;
    if (mine.some((sh) => shelfHit(s, sh))) continue;
    for (const sh of mine) {
      if (eventShelf.has(sh.id)) continue;
      for (const b of sh.books) if (!map.has(b.key) && !map.has(b.path.join(" › ")) && bookHits(s, b)) map.set(b.key, s.id);
    }
  }
  p.claims = { of: lib.shelves, map };
  return map;
}

// What a step finds by itself (see the notes at the top of paths.js): a list of
// { shelf, sections (null = all of it), ranges (issue ranges, null = all) }.
// A shelf the step names counts, minus sub-folders another step names; a shelf it doesn't
// name still gives it any sub-folders it names.
function autoParts(p, s) {
  const pub = p.publisher.toLowerCase(), claims = sectionClaims(p), parts = [];
  for (const sh of lib.shelves) {
    if (looseFor(p, sh)) {
      const mine = sh.books.filter((b) => claims.get(b.key) === s.id);
      if (mine.length) parts.push({ shelf: sh, books: mine, loose: true, sections: null, ranges: null });
      continue;
    }
    if (sh.loose || sh.publisher.toLowerCase() !== pub) continue;
    const hits = nameHits(s, sh.words || (sh.words = words(sh.title)), sh.years, shelfStart(sh));
    if (hits.length) {
      const keep = sh.sections.filter((sec) => !claims.has(sec.key) || claims.get(sec.key) === s.id);
      if (!keep.length) continue;
      const ranges = hits.every((it) => it.r) ? hits.map((it) => it.r) : null;
      const all = keep.flatMap((sec) => sec.books), books = all.filter((b) => !claims.has(b.key) || claims.get(b.key) === s.id);
      if (!books.length) continue;
      parts.push(books.length < all.length ? { shelf: sh, books, sections: null, ranges }
        : { shelf: sh, sections: keep.length === sh.sections.length ? null : keep, ranges });
    } else {
      const mine = sh.sections.filter((sec) => claims.get(sec.key) === s.id);
      if (mine.length) parts.push({ shelf: sh, sections: mine, ranges: null });
      const picked = sh.books.filter((b) => claims.get(b.key) === s.id);
      if (picked.length) parts.push({ shelf: sh, books: picked, picked: true, sections: null, ranges: null });
    }
  }
  return parts;
}
// The year a shelf starts: from its folder name "(2004)", else a year written in the name,
// else the earliest year in its file names (so a folder named just "Secret War" holding
// "Secret Wars 001 (1984).cbr" still counts as 1984). 0 = unknown.
function shelfStart(sh) {
  if (sh.start != null) return sh.start;
  return (sh.start = parseInt(sh.years, 10) || +(sh.title.match(/\b(19|20)\d\d\b/)?.[0] || 0) || yearsOf(sh.books));
}
const folderName = (sh) => sh.id.slice(sh.publisher.length + 1) || sh.title;
// "Grant Morrison's Batman › Final Crisis" for a part that is only some sub-folders
const partName = (x) => x.loose ? `${x.shelf.publisher} › loose: ${x.books.map((b) => b.p.label).slice(0, 3).join(", ")}${x.books.length > 3 ? "…" : ""}`
  : x.picked ? `${folderName(x.shelf)} › ${[...new Set(x.books.map((b) => b.p.series || b.p.label))].join(", ")} (${plural(x.books.length, "comic", "comics")})`
  : folderName(x.shelf) + (x.sections && x.sections.every((sec) => sec.title) ? ` › ${x.sections.map((sec) => sec.title).join(", ")}` : "");
// shelves you linked by hand always count whole
function stepParts(p, s) {
  const saved = localStorage.getItem(linkKey(p, s));
  if (saved != null) {
    try { return JSON.parse(saved).map((id) => lib.shelves.find((x) => x.id === id)).filter(Boolean).map((shelf) => ({ shelf, sections: null, ranges: null })); } catch { /* fall through */ }
  }
  return autoParts(p, s);
}
const stepShelves = (p, s) => stepParts(p, s).map((x) => x.shelf);
const inRanges = (b, ranges) => !ranges || (b.p.issue != null && ranges.some(([from, to]) => b.p.issue >= from && b.p.issue <= to));
function setLinks(p, s, ids) { localStorage.setItem(linkKey(p, s), JSON.stringify(ids)); }

// Where a step stands. A step is done when every comic on its shelves is read, when you
// marked it done, or (for an event told inside a run) when that run is done.
function stepState(p, s, depth = 0) {
  const parts = stepParts(p, s);
  const shelves = parts.map((x) => x.shelf);
  const books = parts.flatMap((x) => (x.books || (x.sections ? x.sections.flatMap((sec) => sec.books) : x.shelf.books)).filter((b) => inRanges(b, x.ranges)));
  const read = books.filter(isRead).length;
  const marked = localStorage.getItem(doneKey(p, s)) === "1";
  const run = s.in ? p.byId.get(s.in) : null;
  const coveredBy = run && depth < 3 && stepState(p, run, depth + 1).done ? run : null;
  const done = marked || (books.length > 0 && read === books.length) || !!coveredBy;
  return { parts, shelves, books, read, total: books.length, owned: books.length > 0, marked, coveredBy, done,
    started: !done && (read > 0 || books.some(isStarted)), nextBook: books.find((b) => !isRead(b)) || null };
}
function pathSummary(p) {
  const mode = pathMode(p), steps = p.steps.filter((s) => shownIn(s, mode));
  const states = new Map(steps.map((s) => [s.id, stepState(p, s)]));
  const done = steps.filter((s) => states.get(s.id).done).length;
  const next = steps.find((s) => !states.get(s.id).done) || null;
  // when the next step isn't in your library, the first one you can actually read
  const nextOwned = next && !states.get(next.id).owned ? steps.find((s) => !states.get(s.id).done && states.get(s.id).nextBook) || null : null;
  return { mode, steps, states, done, next, nextOwned };
}

// The "Reading paths" band on the home page
function pathCards() {
  if (!PATHS.length || !lib.shelves.length) return "";
  return `<section class="band"><h2 class="h">Reading paths</h2><div class="pcards">${PATHS.map((p) => {
    const sm = pathSummary(p), st = sm.next ? sm.states.get(sm.next.id) : null;
    const lead = st?.nextBook || st?.books[0] || (sm.nextOwned && sm.states.get(sm.nextOwned.id).nextBook);
    const pct = Math.round(sm.done / Math.max(1, sm.steps.length) * 100);
    return `<button class="pcard" data-path="${esc(p.id)}"${lead ? ` data-tint="${esc(lead.key)}"${tintStyle(lead.key)}` : ""}>
      ${lead ? `<span class="cv" data-k="${esc(lead.key)}"><span class="fb">${esc(lead.p.label)}</span></span>` : '<span class="cv pc-none"><span class="fb">?</span></span>'}
      <span class="pc-text"><span class="pc-t">${esc(p.title)}</span>
        <span class="pc-next">${sm.next ? `Next: ${esc(sm.next.t)}` : "Path complete"}</span>
        ${sm.nextOwned ? `<span class="pc-m">Next you own: ${esc(sm.nextOwned.t)}</span>` : ""}
        <span class="pc-m">${st && !st.owned ? "not in your library · " : ""}${sm.done} of ${sm.steps.length} steps · ${sm.mode === "full" ? "Full runs" : "Lean"}</span>
        <span class="meter"><i style="width:${pct}%"></i></span></span></button>`;
  }).join("")}</div></section>`;
}

function stepStatus(p, s, st) {
  if (st.coveredBy && !st.marked && !(st.owned && st.read === st.total)) return `covered by ${st.coveredBy.t}`;
  if (st.done) return st.marked && !(st.owned && st.read === st.total) ? "marked done" : "done";
  if (!st.owned) return "not in your library";
  if (st.read) return `${st.read} of ${st.total} read`;
  return st.started ? "started" : plural(st.total, "comic", "comics");
}
function stepRow(p, s, st, n, isNext) {
  const lead = st.nextBook || st.books[0];
  const run = s.in ? p.byId.get(s.in) : null;
  const pct = st.total ? Math.round(st.read / st.total * 100) : 0;
  return `<li><button class="pstep${st.done ? " done" : ""}${isNext ? " next" : ""}${!st.owned && !st.done ? " missing" : ""}" data-step="${esc(s.id)}"${lead ? ` data-tint="${esc(lead.key)}"${tintStyle(lead.key)}` : ""}>
    <span class="ps-n">${n}</span>
    ${lead ? `<span class="cv" data-k="${esc(lead.key)}"><span class="fb">${esc(lead.p.label)}</span></span>` : '<span class="cv ps-none"><span class="fb">not owned</span></span>'}
    <span class="ps-text"><span class="ps-t">${esc(s.t)}</span>
      <span class="ps-tags"><span class="tag tag-${s.tag}">${TAGS[s.tag]}</span>${s.run ? '<span class="tag">run</span>' : ""}${s.add ? '<span class="tag tag-add">suggested</span>' : ""}${run ? `<span class="tag">inside ${esc(run.t)}</span>` : ""}${isLinkedByHand(p, s) ? '<span class="tag">linked by you</span>' : ""}</span>
      ${s.note ? `<span class="ps-note">${esc(s.note)}</span>` : ""}
      ${st.owned ? `<span class="meter"><i style="width:${pct}%"></i></span>` : ""}
      <span class="ps-m">${isNext ? "<b>Next up</b> · " : ""}${esc(stepStatus(p, s, st))}</span></span>
    ${st.done ? '<span class="ps-tick" aria-label="done"></span>' : ""}</button></li>`;
}

function renderPath(p) {
  if (!p) { go({ v: "home" }, false); return; }
  const sm = pathSummary(p), mode = sm.mode;
  const nst = sm.next ? sm.states.get(sm.next.id) : null;
  const lead = nst?.nextBook || nst?.books[0] || null;
  const hidden = p.steps.length - sm.steps.length;
  let html = `<section class="hero"${lead ? ` data-tint="${esc(lead.key)}"${tintStyle(lead.key)}` : ""}>${lead ? `<div class="hero-bg cv" data-k="${esc(lead.key)}"></div>` : ""}<div class="hero-in">
    <div class="hero-top"><button class="back" id="back" aria-label="Back to library">‹ Library</button></div>
    <h1>${esc(p.title)}</h1><p class="hero-m">${esc(p.blurb || "")} ${sm.done} of ${sm.steps.length} steps done.</p>
    <span class="meter wide"><i style="width:${Math.round(sm.done / Math.max(1, sm.steps.length) * 100)}%"></i></span>
    <div class="hero-acts">${sm.next
      ? nst.nextBook ? `<button class="btn" data-open="${esc(nst.nextBook.key)}">${nst.started ? "Continue" : "Next"}: ${esc(sm.next.t)} · ${esc(nst.nextBook.p.label)}</button>`
                     : `<button class="btn" data-step="${esc(sm.next.id)}">Next: ${esc(sm.next.t)} (not in your library)</button>`
      : '<p class="hero-m">Path complete.</p>'}
    ${sm.nextOwned ? `<button class="btn alt" data-open="${esc(sm.states.get(sm.nextOwned.id).nextBook.key)}">Next you own: ${esc(sm.nextOwned.t)}</button>` : ""}
    <span class="modes" role="group" aria-label="Path mode">${[["lean", "Lean"], ["full", "Full runs"]].map(([k, l]) =>
      `<button class="chip${mode === k ? " on" : ""}" data-mode="${k}" aria-pressed="${mode === k}">${l}</button>`).join("")}</span></div>
    <p class="hero-m mode-note">${mode === "lean" ? `Lean: core and recommended steps.${hidden ? ` ${plural(hidden, "optional step or run", "optional steps and runs")} hidden.` : ""}` : "Full runs: every step, including the whole runs and optional reads. An event told inside a run ticks off when you finish that run."}
      Long-press a step to link a shelf or mark it done.</p>
  </div></section>`;
  let n = 0;
  p.eras.forEach((era, ei) => {
    const steps = sm.steps.filter((s) => s.era === ei);
    if (!steps.length) return;
    const eraDone = steps.filter((s) => sm.states.get(s.id).done).length;
    html += `<section class="band"><h2 class="h">${esc(era.title)}</h2><p class="era-m">${eraDone} of ${steps.length} done</p><ol class="psteps">${steps.map((s) => stepRow(p, s, sm.states.get(s.id), ++n, s === sm.next)).join("")}</ol></section>`;
  });
  main.innerHTML = html;
  $("#back").onclick = () => history.back();
  if (!view.keepScroll) window.scrollTo(0, 0);
}

// Tap a step: a step that is one whole shelf opens that shelf; a step that is part of a
// shelf (Final Crisis inside a Morrison folder), an issue range or several shelves opens a
// page with just its own comics. With no comics, its menu.
function openStep(p, s) {
  const st = stepState(p, s);
  if (!st.books.length) stepMenu(p, s);
  else if (st.shelves.length === 1 && st.books.length === st.shelves[0].books.length) go({ v: "shelf", id: st.shelves[0].id });
  else go({ v: "step", path: p.id, step: s.id });
}
// The step's own comics, in their shelves' order, under their sub-folder headings
function renderStep(p, s) {
  if (!p || !s) { go({ v: "home" }, false); return; }
  const st = stepState(p, s), hide = hideRead();
  if (!st.books.length) { go({ v: "path", id: p.id }, false); return; }
  const mine = new Set(st.books.map((b) => b.key)), next = st.nextBook, lead = next || st.books[0];
  const shelves = [...new Set(st.shelves)];
  let html = `<section class="hero" data-tint="${esc(lead.key)}"${tintStyle(lead.key)}><div class="hero-bg cv" data-k="${esc(lead.key)}"></div><div class="hero-in">
    <div class="hero-top"><button class="back" id="back" aria-label="Back to the path">‹ ${esc(p.title)}</button>
    <button class="back" id="stepOpts" aria-label="Step options">⋯ Options</button></div>
    <h1>${esc(s.t)}</h1><p class="hero-m">${esc([s.note, plural(st.total, "comic", "comics"), st.read ? `${st.read} read` : ""].filter(Boolean).join(" · "))}</p>
    <span class="meter wide"><i style="width:${Math.round(st.read / st.total * 100)}%"></i></span>
    <div class="hero-acts">${next ? `<button class="btn" id="cont">${st.read || st.started ? "Continue" : "Start"}: ${esc(next.p.label)}</button>` : '<p class="hero-m">All read.</p>'}
    <button class="chip${hide ? " on" : ""}" id="hideRead" aria-pressed="${hide}">Hide read</button>
    ${shelves.map((sh) => `<button class="chip" data-shelf-link="${esc(sh.id)}">Whole shelf: ${esc(folderName(sh))}</button>`).join("")}</div>
  </div></section>`;
  let shown = 0;
  for (const sh of shelves) {
    if (shelves.length > 1) html += `<h3 class="sech">${esc(folderName(sh))}</h3>`;
    for (const sec of sh.sections) {
      const books = sec.books.filter((b) => mine.has(b.key) && !(hide && isRead(b)));
      if (!books.length) continue;
      shown += books.length;
      if (sec.title) html += `<h3 class="sech">${sec.crumbs.length ? `<span class="crumb">${esc(sec.crumbs.join(" › "))}</span>` : ""}${sec.order != null ? `<span class="step">${esc(sec.order)}</span>` : ""}${esc(sec.title)}</h3>`;
      html += `<div class="grid">${books.map((b) => tile(b, { order: sec.ordered && !sh.custom })).join("")}</div>`;
    }
  }
  if (!shown) html += `<section class="band"><p class="empty">Everything in this step is read. <button class="link" id="showRead">Show read books</button></p></section>`;
  main.innerHTML = html;
  $("#back").onclick = () => history.back();
  $("#cont")?.addEventListener("click", () => openReader(next));
  $("#stepOpts").onclick = () => stepMenu(p, s);
  const toggleHide = () => { localStorage.setItem("lb_hideRead", hideRead() ? "off" : "on"); render(); };
  $("#hideRead").onclick = toggleHide;
  $("#showRead")?.addEventListener("click", toggleHide);
  if (!view.keepScroll) window.scrollTo(0, 0);
}
function stepMenu(p, s) {
  const st = stepState(p, s);
  const unread = st.books.filter((b) => !isRead(b));
  openSheet(s.t, [TAGS[s.tag], stepStatus(p, s, st), isLinkedByHand(p, s) ? "linked by you" : ""].filter(Boolean).join(" · "), [
    ...st.parts.map((x) => ({ label: `Open shelf: ${partName(x)}`, run: () => go({ v: "shelf", id: x.shelf.id }) })),
    { label: st.shelves.length ? "Link a different shelf…" : "Link a shelf…", run: () => pickShelf(p, s, false) },
    st.shelves.length ? { label: "Add another shelf to this step…", run: () => pickShelf(p, s, true) } : null,
    isLinkedByHand(p, s) ? { label: "Go back to the automatic match", run: () => { localStorage.removeItem(linkKey(p, s)); refresh(); toast("Back to the automatic match."); } } : null,
    st.shelves.length ? { label: "Not in my library (unlink)", danger: true, run: () => { setLinks(p, s, []); refresh(); toast(`${s.t}: marked as not in your library.`); } } : null,
    unread.length ? { label: `Mark all ${plural(unread.length, "comic", "comics")} read`, run: () => changeBooks(unread, "read", `Marked ${s.t} read.`) } : null,
    st.marked ? { label: "Unmark as done", run: () => markStep(p, s, false) }
              : !st.done ? { label: "Mark this step done (read elsewhere)", run: () => markStep(p, s, true) } : null,
  ]);
}
function markStep(p, s, on) {
  const before = localStorage.getItem(doneKey(p, s));
  if (on) localStorage.setItem(doneKey(p, s), "1"); else localStorage.removeItem(doneKey(p, s));
  refresh();
  toast(on ? `Marked ${s.t} done.` : `${s.t} is no longer marked done.`, () => {
    if (before == null) localStorage.removeItem(doneKey(p, s)); else localStorage.setItem(doneKey(p, s), before);
    refresh();
  });
}
// Choose a shelf for a step: shelves from the path's publisher first, the closest names on top
function pickShelf(p, s, add) {
  const current = stepShelves(p, s).map((x) => x.id);
  const want = words(s.t);
  const score = (sh) => (sh.words || (sh.words = words(sh.title))).filter((w) => want.includes(w)).length;
  const pub = p.publisher.toLowerCase();
  const list = lib.shelves.filter((sh) => !sh.loose && (add ? !current.includes(sh.id) : true))
    .sort((a, b) => (b.publisher.toLowerCase() === pub) - (a.publisher.toLowerCase() === pub) || score(b) - score(a) || byName(a.title, b.title));
  openSheet(add ? `Add a shelf to ${s.t}` : `Link a shelf to ${s.t}`, "Closest names first.", list.map((sh) => ({
    label: `${current.includes(sh.id) ? "✓ " : ""}${sh.title}${sh.years ? ` (${sh.years})` : ""}${sh.publisher.toLowerCase() !== pub ? ` · ${sh.publisher}` : ""}`,
    run: () => { setLinks(p, s, add ? [...current, sh.id] : [sh.id]); refresh(); toast(`Linked ${sh.title} to ${s.t}.`); },
  })));
}

/* ======================================================================
   8. Book and shelf menus, undo
   ====================================================================== */

const sheet = $("#sheet");
function openSheet(title, sub, actions) {
  $("#sheetTitle").textContent = title;
  $("#sheetSub").textContent = sub || "";
  const list = $("#sheetActs");
  list.innerHTML = "";
  for (const a of actions) {
    if (!a) continue;
    const b = document.createElement("button");
    b.className = "sheet-act" + (a.danger ? " danger" : "");
    b.textContent = a.label;
    b.onclick = () => { closeSheet(); a.run(); };
    list.append(b);
  }
  sheet.hidden = false;
  requestAnimationFrame(() => sheet.classList.add("up"));
  list.querySelector("button")?.focus();
}
function closeSheet() { sheet.classList.remove("up"); sheet.hidden = true; }

// Redraw the current screen without jumping back to the top
function refresh() { view.keepScroll = true; render(); view.keepScroll = false; }

// Change one or more books, with an undo. A single book marked read counts as finished
// today (for the stats); a whole shelf marked read doesn't.
function changeBooks(books, change, message) {
  const before = books.map((b) => [b.key, progress[b.key] ? { ...progress[b.key] } : null]);
  for (const b of books) {
    if (change === "read") setProgress(b.key, { read: true, readAt: books.length === 1 ? Date.now() : undefined });
    else if (change === "unread") setProgress(b.key, { read: false, page: 0, readAt: undefined });
  }
  refresh();
  toast(message, () => {
    for (const [k, p] of before) { if (p) progress[k] = p; else delete progress[k]; }
    saveProgress();
    refresh();
  });
}

function bookMenu(e) {
  const p = progress[e.key], read = p?.read, started = isStarted(e);
  const shelf = e.shelf, before = shelf ? shelf.books.slice(0, e.seq) : [];
  openSheet(e.p.label, [shelf?.title, read ? "Read" : started ? `Page ${p.page + 1} of ${p.pages}` : "Unread"].filter(Boolean).join(" · "), [
    { label: started ? "Continue reading" : read ? "Read again" : "Read", run: () => { if (read) setProgress(e.key, { page: 0 }); openReader(e); } },
    read ? { label: "Mark as unread", run: () => changeBooks([e], "unread", `Marked ${e.p.label} unread.`) }
         : { label: "Mark as read", run: () => changeBooks([e], "read", `Marked ${e.p.label} read.`) },
    started ? { label: "Reset progress", run: () => changeBooks([e], "unread", `Reset ${e.p.label}.`) } : null,
    before.some((b) => !isRead(b)) ? { label: `Mark everything before this read (${before.filter((b) => !isRead(b)).length})`, run: () => changeBooks(before.filter((b) => !isRead(b)), "read", `Marked ${plural(before.filter((b) => !isRead(b)).length, "book", "books")} read.`) } : null,
    shelf && view.v !== "shelf" ? { label: `Go to shelf: ${shelf.title}`, run: () => go({ v: "shelf", id: shelf.id }) } : null,
  ]);
}

// Right to left: your choice for the shelf if you made one, else on for any shelf in a
// folder with "manga" in its name (Comics/Manga/Akira, or a shelf called "Akira (Manga)")
const MANGA_FOLDER = /\bmanga\b/i;
const readsRtl = (s) => {
  if (!s) return false;
  const set = localStorage.getItem("lb_rtl:" + s.id);
  return set ? set === "on" : MANGA_FOLDER.test(s.id);
};
function shelfMenu(s) {
  const unread = s.books.filter((b) => !isRead(b)), read = s.books.filter(isRead);
  openSheet(s.title, s.publisher, [
    unread.length ? { label: `Mark the whole shelf read (${unread.length})`, run: () => changeBooks(unread, "read", `Marked ${s.title} read.`) } : null,
    read.length ? { label: `Mark the whole shelf unread (${read.length})`, danger: true, run: () => changeBooks(s.books, "unread", `Marked ${s.title} unread.`) } : null,
    { label: readsRtl(s) ? "Read left to right (normal)" : "Read right to left (manga)", run: () => { localStorage.setItem("lb_rtl:" + s.id, readsRtl(s) ? "off" : "on"); render(); toast(readsRtl(s) ? "This shelf now reads right to left." : "This shelf now reads left to right."); } },
    { label: hideRead() ? "Show read books" : "Hide read books", run: () => { localStorage.setItem("lb_hideRead", hideRead() ? "off" : "on"); render(); } },
    s.books.length > 1 ? { label: s.custom ? "Set reading order again…" : "Set reading order…", run: () => startArrange(s) } : null,
    s.custom ? { label: "Go back to file-name order", run: () => { const before = savedOrder(s.id); setOrder(s.id, null); toast("Back to file-name order.", () => setOrder(s.id, before)); } } : null,
  ]);
}

let toastTimer = 0;
function toast(text, undo) {
  const t = $("#toast");
  $("#toastText").textContent = text;
  const b = $("#toastUndo");
  b.hidden = !undo;
  b.onclick = () => { t.hidden = true; undo(); };
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidden = true, undo ? 6000 : 3000);
}

// Long-press (or right-click) a book or shelf for its menu
function setupLongPress() {
  let timer = 0, startX = 0, startY = 0, fired = false;
  const target = (ev) => ev.target.closest(".bk, .shelf, .pstep");
  const fire = (el) => {
    fired = true;
    setTimeout(() => { fired = false; }, 800);   // only the click that ends this press is ignored
    navigator.vibrate?.(12);
    if (el.classList.contains("pstep")) { const p = pathById(view.id), s = p?.byId.get(el.dataset.step); if (s) stepMenu(p, s); }
    else if (el.classList.contains("shelf")) { const s = lib.shelves.find((x) => x.id === el.dataset.shelf); if (s) shelfMenu(s); }
    else { const e = lib.byKey.get(el.dataset.k); if (e) bookMenu(e); }
  };
  main.addEventListener("pointerdown", (ev) => {
    const el = target(ev);
    fired = false;
    if (!el || ev.button > 0) return;
    startX = ev.clientX; startY = ev.clientY;
    clearTimeout(timer);
    timer = setTimeout(() => fire(el), 480);
  });
  const cancel = () => clearTimeout(timer);
  main.addEventListener("pointermove", (ev) => { if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 10) cancel(); });
  main.addEventListener("pointerup", cancel);
  main.addEventListener("pointercancel", cancel);
  main.addEventListener("contextmenu", (ev) => {
    const el = target(ev);
    if (!el) return;
    ev.preventDefault();
    clearTimeout(timer);
    if (!fired) fire(el);
  });
  // the click that ends a long-press must not also open the book
  main.addEventListener("click", (ev) => { if (fired) { ev.stopImmediatePropagation(); ev.preventDefault(); fired = false; } }, true);
}

/* ======================================================================
   9. The reader
   ====================================================================== */

const R = {
  e: null, book: null, i: 0, span: 1, urls: new Map(), dims: new Map(),
  fit: "page", spread: localStorage.getItem("lb_spread") !== "off", tok: 0, endShown: false,
  rtl: false, zoom: 1, zx: 0, zy: 0, wake: null,
};
const rd = $("#rd"), stage = $("#rdStage"), pagesEl = $("#rdPages");
const landscape = () => innerWidth > innerHeight * 1.05;
const twoUp = () => R.spread && R.fit === "page" && landscape();

function closeBook() {
  R.tok++;
  R.book?.close(); R.book = null;
  for (const u of R.urls.values()) u.then((x) => URL.revokeObjectURL(x)).catch(() => {});
  R.urls.clear(); R.dims.clear();
  closeGrid(true);
}

async function openReader(e, { replace = false } = {}) {
  if (!e || (!lib.granted && !(await reconnect()))) return;
  fill.paused = true;
  closeBook();
  R.e = e; R.i = 0; R.endShown = false;
  R.rtl = readsRtl(e.shelf);
  rd.classList.toggle("rtl", R.rtl);
  resetZoom();
  const state = { ...view, reader: e.key };
  replace ? history.replaceState(state, "") : history.pushState(state, "");
  rd.hidden = false;
  document.body.classList.add("reading");
  rd.classList.add("hud");
  rd.requestFullscreen?.({ navigationUI: "hide" }).catch(() => {});
  keepAwake(true);
  $("#rdTitle").textContent = e.p.label;
  $("#rdShelf").textContent = e.shelf ? e.shelf.title : "";
  $("#rdEnd").hidden = true;
  finishTurn();
  pagesEl.replaceChildren();
  $("#rdPage").textContent = "Opening…";
  $("#rdDir").textContent = R.rtl ? "Right to left" : "Left to right";
  updateReadButton();
  try {
    const book = await openBook(e);
    if (R.e !== e) { book.close(); return; }
    R.book = book;
    book.onUpdate = () => { if (R.book === book) syncSlider(); };
    const p = progress[e.key];
    const start = p && !p.read && p.page > 0 ? p.page : 0;
    if (start >= book.pages.length) await book.ready.catch(() => {});
    syncSlider();
    await showPage(Math.min(start, Math.max(0, book.pages.length - 1)));
    book.ready.then(syncSlider, () => {});
    setTimeout(() => rd.classList.remove("hud"), 1800);
  } catch (err) {
    $("#rdPage").textContent = err.message === "reconnect" ? "Reconnect to your folder first." : `Couldn’t open this one: ${err.message}`;
  }
}

function syncSlider() {
  const b = R.book;
  if (!b) return;
  $("#rdSlider").max = Math.max(0, b.pages.length - 1);
  $("#rdSlider").value = R.i;
  pageLabel();
}
function pageLabel() {
  const b = R.book;
  if (!b) return;
  const first = R.i + 1, last = R.i + R.span;
  $("#rdPage").textContent = `${R.span === 2 ? `${first}–${last}` : first} of ${b.pages.length}${b.complete ? "" : "+"}`;
}
function updateReadButton() {
  const read = !!progress[R.e?.key]?.read;
  $("#rdRead").textContent = read ? "Read ✓ (mark unread)" : "Mark as read";
}

function pageUrl(i) {
  if (!R.urls.has(i)) {
    R.urls.set(i, R.book.getPage(i).then(async (blob) => {
      const url = URL.createObjectURL(blob), im = new Image();
      im.src = url;
      await im.decode().catch(() => {});        // decoded ahead, so the turn itself is instant
      R.dims.set(i, { w: im.naturalWidth, h: im.naturalHeight });
      return url;
    }));
  }
  return R.urls.get(i);
}
const isWide = (i) => { const d = R.dims.get(i); return d && d.w > d.h; };

async function showPage(i, dir = 0) {
  const b = R.book;
  if (!b || !b.pages.length) return;
  i = Math.max(0, Math.min(b.pages.length - 1, i));
  const tok = ++R.tok;
  const moved = i !== R.i;
  R.i = i;
  $("#rdEnd").hidden = true; R.endShown = false;
  try {
    const a = await pageUrl(i);
    let second = null;
    if (twoUp() && i > 0 && !isWide(i) && i + 1 < b.pages.length) {
      const u = await pageUrl(i + 1);
      if (!isWide(i + 1)) second = u;
    }
    if (tok !== R.tok) return;
    if (!(await swapPages(a, second, dir, tok))) return;
  } catch (err) {
    if (tok === R.tok) $("#rdPage").textContent = `Page ${i + 1} failed: ${err.message}`;
    return;
  }
  $("#rdSlider").value = i;
  pageLabel();
  if (moved) notePageTurn();
  const atEnd = i + R.span >= b.pages.length && b.complete;
  setProgress(R.e.key, { page: i, pages: b.pages.length, ...(atEnd ? { read: true, readAt: progress[R.e.key]?.readAt || Date.now() } : {}) });
  updateReadButton();
  // keep the next 4 and the previous 1 ready; let go of far-away pages
  for (let n = i + R.span; n < Math.min(b.pages.length, i + R.span + 4); n++) pageUrl(n).catch(() => {});
  if (i > 0) pageUrl(i - 1).catch(() => {});
  for (const [n, u] of R.urls) if (Math.abs(n - i) > 8) { u.then((x) => URL.revokeObjectURL(x)).catch(() => {}); R.urls.delete(n); b.forget?.(n); }
}

// Page-turn feel. The new page slides in over the old one, which drifts back and dims.
const TURN_MS = 260;          // how long a turn takes
const TURN_DRIFT = 30;        // how far (%) the old page drifts the other way
const TURN_EASE = "cubic-bezier(.22,.8,.24,1)";

// Put new pictures on screen. They are decoded before they're shown, so a turn never
// flashes an empty frame; the old pages stay on screen (as a copy) until the new ones cover them.
async function swapPages(a, second, dir, tok) {
  const imgs = [a, second].filter(Boolean).map((url) => {
    const im = new Image();
    im.alt = "Comic page"; im.draggable = false; im.src = url;
    return im;
  });
  await Promise.all(imgs.map((im) => im.decode().catch(() => {})));
  if (tok !== R.tok) return false;
  finishTurn();
  resetZoom();
  const animate = dir && R.fit === "page" && pagesEl.querySelector("img[src]") && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  let old = null;
  if (animate) {
    // freeze the old pictures at their current size, then copy them behind the new ones
    old = pagesEl.cloneNode(true);
    [...pagesEl.querySelectorAll("img")].forEach((im, n) => {
      const r = im.getBoundingClientRect(), c = old.querySelectorAll("img")[n];
      if (c) Object.assign(c.style, { width: r.width + "px", height: r.height + "px", maxWidth: "none", maxHeight: "none" });
    });
    old.removeAttribute("id");
    old.querySelectorAll("[id]").forEach((x) => x.removeAttribute("id"));
    old.className = "rd-old";
    old.style.flexDirection = getComputedStyle(pagesEl).flexDirection;
    stage.insertBefore(old, pagesEl);
  }
  imgs[0].id = "rdA";
  if (imgs[1]) imgs[1].id = "rdB";
  pagesEl.replaceChildren(...imgs);
  R.span = second ? 2 : 1;
  rd.classList.toggle("two", !!second);
  stage.scrollTop = 0;
  if (old) {
    const s = (R.rtl ? -1 : 1) * Math.sign(dir);      // +1: the new page comes in from the right
    const opts = { duration: TURN_MS, easing: TURN_EASE };
    old.animate([{ transform: "none", opacity: 1 }, { transform: `translateX(${-s * TURN_DRIFT}%)`, opacity: 0.35 }], opts);
    // the edge shadow fades as the page settles, so nothing pops at the end
    const slide = pagesEl.animate([{ transform: `translateX(${s * 100}%)`, boxShadow: `${-s * 30}px 0 50px rgba(0,0,0,.75)` }, { transform: "none", boxShadow: "0 0 0 rgba(0,0,0,0)" }], opts);
    // once the new page covers the screen, the old copy can go
    const drop = () => old.remove();
    slide.finished.then(drop, drop);
    setTimeout(drop, TURN_MS + 150);
  }
  return true;
}
// A new turn while one is still moving: jump the old one to its end
function finishTurn() {
  pagesEl.getAnimations().forEach((an) => an.finish());
  stage.querySelectorAll(".rd-old").forEach((x) => x.remove());
}

function nextPage() {
  const b = R.book;
  if (!b) return;
  if (R.i + R.span < b.pages.length) return showPage(R.i + R.span, 1);
  if (!b.complete) { $("#rdPage").textContent = "Getting more pages…"; return b.ready.then(() => showPage(R.i + R.span, 1)).catch(() => {}); }
  showEnd();
}
function prevPage() {
  if (R.endShown) { $("#rdEnd").hidden = true; R.endShown = false; return; }
  let i = R.i - 1;
  if (twoUp() && i - 1 >= 1 && R.dims.has(i) && R.dims.has(i - 1) && !isWide(i) && !isWide(i - 1)) i -= 1;
  if (i >= 0) showPage(i, -1);
}
// "forward" in the reading direction: in manga mode the left side moves on
const goLeft = () => R.rtl ? nextPage() : prevPage();
const goRight = () => R.rtl ? prevPage() : nextPage();

function showEnd() {
  const e = R.e, next = nextInShelf(e);
  setProgress(e.key, { read: true, readAt: progress[e.key]?.readAt || Date.now() });
  updateReadButton();
  R.endShown = true;
  $("#rdEnd").hidden = false;
  $("#rdEndNext").hidden = !next;
  if (next) { $("#rdEndNext").textContent = `Next: ${next.p.label}`; $("#rdEndNext").onclick = () => openReader(next, { replace: true }); }
  $("#rdEndMsg").textContent = next ? `Finished ${e.p.label}.` : `Finished ${e.p.label}. That’s the end of ${e.shelf?.title || "this shelf"}.`;
}

function closeReader(fromButton) {
  closeBook();
  R.e = null;
  rd.hidden = true;
  document.body.classList.remove("reading");
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  keepAwake(false);
  fill.paused = false;
  pumpCovers();
  if (fromButton && history.state?.reader) history.back();
  else render();
}

// Keep the screen on while a book is open
async function keepAwake(on) {
  try {
    if (on && !R.wake && navigator.wakeLock && document.visibilityState === "visible") {
      R.wake = await navigator.wakeLock.request("screen");
      R.wake.addEventListener("release", () => { R.wake = null; });
    } else if (!on && R.wake) { await R.wake.release(); R.wake = null; }
  } catch { R.wake = null; }
}

// ---- zoom: pinch, double-tap, drag to look around (fit-page mode) ----
function applyZoom() {
  pagesEl.style.transform = R.zoom > 1 ? `translate(${R.zx}px, ${R.zy}px) scale(${R.zoom})` : "";
  rd.classList.toggle("zoomed", R.zoom > 1);
}
function resetZoom() { R.zoom = 1; R.zx = 0; R.zy = 0; applyZoom(); }
function clampZoom() {
  const w = stage.clientWidth, h = stage.clientHeight;
  R.zoom = Math.min(5, Math.max(1, R.zoom));
  R.zx = Math.min(0, Math.max(w - w * R.zoom, R.zx));
  R.zy = Math.min(0, Math.max(h - h * R.zoom, R.zy));
  if (R.zoom === 1) { R.zx = 0; R.zy = 0; }
}
// zoom to a new level keeping the point (px, py) of the screen still
function zoomAt(level, px, py) {
  const r = stage.getBoundingClientRect(), x = px - r.left, y = py - r.top;
  const k = level / R.zoom;
  R.zx = x - (x - R.zx) * k; R.zy = y - (y - R.zy) * k; R.zoom = level;
  clampZoom(); applyZoom();
}

function setupReaderGestures() {
  const pts = new Map();
  let start = null, pinch = null, lastTap = { t: 0, x: 0, y: 0 }, tapTimer = 0;
  stage.addEventListener("pointerdown", (ev) => {
    pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pts.size === 1) start = { x: ev.clientX, y: ev.clientY, t: Date.now(), zx: R.zx, zy: R.zy, moved: false };
    if (pts.size === 2 && R.fit === "page") {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: R.zoom };
      if (start) start.moved = true;
    }
  });
  stage.addEventListener("pointermove", (ev) => {
    if (!pts.has(ev.pointerId)) return;
    pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()];
      zoomAt(pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d, (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    if (start && pts.size === 1) {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) start.moved = true;
      if (R.zoom > 1) { R.zx = start.zx + dx; R.zy = start.zy + dy; clampZoom(); applyZoom(); }
    }
  });
  const end = (ev) => {
    if (!pts.has(ev.pointerId)) return;
    pts.delete(ev.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size || !start) return;
    const s = start; start = null;
    if (ev.type === "pointercancel") return;
    const dx = ev.clientX - s.x, dy = ev.clientY - s.y;
    if (R.zoom > 1) {
      if (!s.moved && Date.now() - s.t < 400) tapAt(ev.clientX, ev.clientY, true);
      return;
    }
    // a swipe turns the page (in fit-page mode)
    if (R.fit === "page" && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) return dx < 0 ? goRight() : goLeft();
    if (s.moved || Date.now() - s.t > 500) return;
    tapAt(ev.clientX, ev.clientY, false);
  };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);

  function tapAt(x, y, zoomed) {
    const t = Date.now(), dbl = t - lastTap.t < 300 && Math.hypot(x - lastTap.x, y - lastTap.y) < 40;
    lastTap = { t, x, y };
    const frac = x / innerWidth;
    if (dbl) {
      clearTimeout(tapTimer); lastTap.t = 0;
      if (R.fit !== "page") return;
      if (R.zoom > 1) resetZoom(); else zoomAt(2.5, x, y);
      return;
    }
    // edges turn at once (no wait); the middle waits briefly to see if it's a double-tap
    if (!zoomed && frac < 0.3) return goLeft();
    if (!zoomed && frac > 0.7) return goRight();
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => { rd.classList.toggle("hud"); updateReadButton(); }, 280);
  }
  stage.addEventListener("wheel", (ev) => {
    if (!ev.ctrlKey || R.fit !== "page") return;
    ev.preventDefault();
    zoomAt(R.zoom * (ev.deltaY < 0 ? 1.15 : 1 / 1.15), ev.clientX, ev.clientY);
  }, { passive: false });
}

// ---- page grid: every page as a small picture ----
const thumbs = new Map();
let thumbBusy = 0;
const thumbQueue = [];
const thumbWatch = new IntersectionObserver((list) => {
  for (const it of list) if (it.isIntersecting) { thumbWatch.unobserve(it.target); thumbQueue.push(it.target); pumpThumbs(); }
}, { root: $("#rdGrid"), rootMargin: "300px" });
async function pumpThumbs() {
  if (thumbBusy >= 2) return;
  const el = thumbQueue.shift();
  if (!el || !R.book) return;
  thumbBusy++;
  const i = +el.dataset.p, book = R.book;
  try {
    if (!thumbs.has(i)) thumbs.set(i, URL.createObjectURL(await shrink(await book.getPage(i), 200)));
    if (R.book === book) el.style.backgroundImage = `url("${thumbs.get(i)}")`;
    if (Math.abs(i - R.i) > 8) book.forget?.(i);
  } catch {}
  thumbBusy--;
  pumpThumbs();
}
function openGrid() {
  const b = R.book;
  if (!b) return;
  const g = $("#rdGrid");
  g.innerHTML = `<div class="grid-head"><b>Pages</b><button class="hb" id="gridClose">Close</button></div><div class="pgrid">${b.pages.map((_, i) =>
    `<button class="pthumb${i === R.i ? " here" : ""}" data-p="${i}" style="${thumbs.has(i) ? `background-image:url('${thumbs.get(i)}')` : ""}"><span>${i + 1}</span></button>`).join("")}</div>`;
  g.hidden = false;
  $("#gridClose").onclick = () => closeGrid();
  g.querySelectorAll(".pthumb").forEach((el) => { if (!thumbs.has(+el.dataset.p)) thumbWatch.observe(el); });
  g.querySelector(".here")?.scrollIntoView({ block: "center" });
}
function closeGrid(clearAll) {
  const g = $("#rdGrid");
  g.hidden = true;
  thumbQueue.length = 0;
  g.querySelectorAll(".pthumb").forEach((el) => thumbWatch.unobserve(el));
  if (clearAll) { for (const u of thumbs.values()) URL.revokeObjectURL(u); thumbs.clear(); g.innerHTML = ""; }
}

/* ======================================================================
   10. Backup and restore
   ====================================================================== */

function exportBackup() {
  const settings = {};
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith("lb_")) settings[k] = localStorage.getItem(k); }
  const data = { app: "longbox", version: 1, exported: new Date().toISOString(), root: lib.root, progress, activity, settings };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url; a.download = `longbox-backup-${dayKey()}.json`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  localStorage.setItem("lb_lastBackup", String(Date.now()));
  toast("Backup saved to your Downloads.");
}
async function importBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast("That file isn’t a Longbox backup."); return; }
  if (data?.app !== "longbox" || typeof data.progress !== "object") { toast("That file isn’t a Longbox backup."); return; }
  // merge: for each book keep whichever record changed last
  let n = 0;
  for (const [k, p] of Object.entries(data.progress)) {
    if (!p || typeof p !== "object") continue;
    if (!progress[k] || (p.at || 0) > (progress[k].at || 0)) { progress[k] = p; n++; }
  }
  for (const [d, c] of Object.entries(data.activity || {})) activity[d] = Math.max(activity[d] || 0, +c || 0);
  for (const [k, v] of Object.entries(data.settings || {})) if (k.startsWith("lb_") && k !== "lb_lastBackup") localStorage.setItem(k, v);
  await db.set("kv", "progress", progress);
  await db.set("kv", "activity", activity);
  R.spread = localStorage.getItem("lb_spread") !== "off";
  shelfFilter = localStorage.getItem("lb_shelfFilter") || "all";
  applyLook();
  if (lib.entries?.length) buildShelves();
  render();
  toast(`Restored: ${plural(n, "book", "books")} updated.`);
}

/* ======================================================================
   11. Start-up and wiring
   ====================================================================== */

async function start() {
  setupLongPress();
  main.addEventListener("click", (ev) => {
    const open = ev.target.closest("[data-open]");
    if (open) { openReader(lib.byKey.get(open.dataset.open)); return; }
    const bk = ev.target.closest(".bk");
    if (bk && arrange && view.v === "shelf") { const e = lib.byKey.get(bk.dataset.k); if (e) arrangeTap(e); return; }
    if (bk) { openReader(lib.byKey.get(bk.dataset.k)); return; }
    const step = ev.target.closest("[data-step]");
    if (step && view.v === "path") { const p = pathById(view.id), s = p?.byId.get(step.dataset.step); if (s) openStep(p, s); return; }
    const path = ev.target.closest("[data-path]");
    if (path) { go({ v: "path", id: path.dataset.path }); return; }
    const mode = ev.target.closest("[data-mode]");
    if (mode && view.v === "path") { localStorage.setItem(`lb_pathMode:${view.id}`, mode.dataset.mode); refresh(); return; }
    const shelf = ev.target.closest(".shelf, [data-shelf-link]");
    if (shelf) { go({ v: "shelf", id: shelf.dataset.shelf || shelf.dataset.shelfLink }); return; }
    const chip = ev.target.closest("[data-filter]");
    if (chip) { shelfFilter = chip.dataset.filter; localStorage.setItem("lb_shelfFilter", shelfFilter); refresh(); }
  });
  $("#home").onclick = () => { if (view.v !== "home") go({ v: "home" }); };
  let searchTimer = 0;
  $("#q").oninput = (ev) => {
    clearTimeout(searchTimer);
    const q = ev.target.value.trim();
    searchTimer = setTimeout(() => {
      if (q) { if (view.v === "search") { view = { v: "search", q }; history.replaceState(view, ""); render(); } else go({ v: "search", q }); }
      else if (view.v === "search") history.back();
    }, 250);
  };
  const menu = $("#menu");
  $("#menuBtn").onclick = () => { menu.hidden = !menu.hidden; };
  $("#mRescan").onclick = async () => { menu.hidden = true; (await ensurePermission()) ? rescan(false) : reconnect(); };
  $("#mFolder").onclick = () => { menu.hidden = true; chooseFolder(); };
  $("#mMissing").onclick = () => { menu.hidden = true; go({ v: "missing" }); };
  $("#mLook").onclick = () => { menu.hidden = true; lookMenu(); };
  applyLook();
  $("#mBackup").onclick = () => { menu.hidden = true; exportBackup(); };
  $("#mReset").onclick = () => { menu.hidden = true; resetMenu(); };
  $("#mRestore").onclick = () => { menu.hidden = true; $("#restoreFile").click(); };
  $("#restoreFile").onchange = (ev) => { const f = ev.target.files[0]; ev.target.value = ""; if (f) importBackup(f); };
  addEventListener("click", (ev) => { if (!ev.target.closest("#menu,#menuBtn")) menu.hidden = true; });
  sheet.addEventListener("click", (ev) => { if (ev.target === sheet) closeSheet(); });
  $("#sheetCancel").onclick = closeSheet;
  addEventListener("popstate", (ev) => {
    if (!sheet.hidden) closeSheet();
    if (!rd.hidden && !ev.state?.reader) { closeReader(false); return; }
    view = ev.state && ev.state.v ? { v: ev.state.v, id: ev.state.id, q: ev.state.q, path: ev.state.path, step: ev.state.step } : { v: "home" };
    render();
  });

  // reader buttons
  $("#rdClose").onclick = () => closeReader(true);
  $("#rdBack").onclick = () => closeReader(true);
  $("#rdFit").onclick = () => {
    R.fit = R.fit === "page" ? "width" : "page";
    rd.dataset.fit = R.fit;
    $("#rdFit").textContent = R.fit === "page" ? "Fit width" : "Fit page";
    resetZoom();
    showPage(R.i);
  };
  const spreadLabel = () => $("#rdSpread").textContent = R.spread ? "Two pages: on" : "Two pages: off";
  $("#rdSpread").onclick = () => { R.spread = !R.spread; localStorage.setItem("lb_spread", R.spread ? "on" : "off"); spreadLabel(); showPage(R.i); };
  spreadLabel();
  $("#rdRead").onclick = () => {
    const k = R.e?.key;
    if (!k) return;
    const read = !progress[k]?.read;
    setProgress(k, read ? { read: true, readAt: Date.now() } : { read: false, readAt: undefined });
    updateReadButton();
  };
  $("#rdDir").onclick = () => {
    const s = R.e?.shelf;
    R.rtl = !R.rtl;
    if (s) localStorage.setItem("lb_rtl:" + s.id, R.rtl ? "on" : "off");
    rd.classList.toggle("rtl", R.rtl);
    $("#rdDir").textContent = R.rtl ? "Right to left" : "Left to right";
  };
  // the page on screen becomes this comic's cover
  $("#rdCover").onclick = async () => {
    const e = R.e;
    if (!e || !R.book) return;
    try {
      const small = await shrink(await R.book.getPage(R.i), 360);
      await db.set("covers", "cm:" + e.key, small);
      const old = coverUrls.get(e.key);
      const url = URL.createObjectURL(small);
      coverUrls.set(e.key, url);
      if (old) URL.revokeObjectURL(old);
      blobColor(small).then((c) => c && rememberColor(e.key, c)).catch(() => {});
      toast(`Page ${R.i + 1} is now the cover of ${e.p.label}.`);
    } catch { toast("Couldn’t use that page as the cover."); }
  };
  $("#rdPagesBtn").onclick = openGrid;
  $("#rdGrid").addEventListener("click", (ev) => {
    const t = ev.target.closest(".pthumb");
    if (t) { closeGrid(); showPage(+t.dataset.p); }
  });
  $("#rdSlider").oninput = (ev) => showPage(+ev.target.value);
  $("#rdEndShelf").onclick = () => {
    const s = R.e?.shelf;
    closeReader(true);
    if (s) setTimeout(() => go({ v: "shelf", id: s.id }), 60);
  };
  $("#rdEndStay").onclick = () => { $("#rdEnd").hidden = true; R.endShown = false; };
  setupReaderGestures();
  addEventListener("keydown", (ev) => {
    if (!sheet.hidden && ev.key === "Escape") { closeSheet(); return; }
    if (rd.hidden) return;
    if (ev.key === "ArrowRight" || ev.key === " " || ev.key === "PageDown") { ev.preventDefault(); ev.key === "ArrowRight" ? goRight() : nextPage(); }
    else if (ev.key === "ArrowLeft" || ev.key === "PageUp") { ev.preventDefault(); ev.key === "ArrowLeft" ? goLeft() : prevPage(); }
    else if (ev.key === "Escape" && !$("#rdGrid").hidden) closeGrid();
  });
  addEventListener("resize", () => { if (!rd.hidden && R.book) showPage(R.i); });
  document.addEventListener("visibilitychange", () => { if (!rd.hidden && document.visibilityState === "visible") keepAwake(true); });

  history.replaceState(view, "");
  await Promise.all([loadProgress(), loadActivity(), loadColors()]);
  if (!(await loadRoot())) { render(); return; }
  const hadIndex = await loadIndex();
  render();
  if (db.broken) note(`Saving is blocked here (${db.broken}). Open Longbox from its web address so it can remember your library.`);
  if (!lib.granted) { reconnect(); return; }
  hadIndex ? fillDetails() : await rescan(true);
}

start().catch((e) => {
  const n = document.getElementById("note");
  n.hidden = false;
  document.getElementById("noteText").textContent = `Something went wrong starting up: ${e.message}`;
});
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("./sw.js").catch(() => {});
})();
