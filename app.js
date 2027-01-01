/* deadjams app, version 2026.12.31.23 */
// Page scrolling goes through these, since iPhone browsers scroll an inner frame instead of the window
const innerScroll = () => document.documentElement.classList.contains('inner-scroll');
const getY = () => innerScroll() ? document.getElementById('page').scrollTop : window.scrollY;
function setY(y, smooth){ const o = { top: y, behavior: smooth ? 'smooth' : 'auto' }; if (innerScroll()) document.getElementById('page').scrollTo(o); else window.scrollTo(o); }
(() => {
'use strict';
const API = 'https://archive.org';
const FIRST = 1965, LAST = 1995;
const FIELDS = ['identifier','title','date','venue','coverage','avg_rating','num_reviews','source','downloads'];

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const one = v => Array.isArray(v) ? v[0] : v;
const store = {
  get(k, d){ try { const v = localStorage.getItem('taperoom:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v){ try { localStorage.setItem('taperoom:' + k, JSON.stringify(v)); } catch {} }
};

const state = {
  mode: 'year', year: store.get('year', 1977), label: '',
  shows: [], loading: false, error: null,
  verLen: {}, sort: 'rating', song: null, recOpen: false,
  current: null, sourceId: null, meta: null, metaError: null, tab: 'setlist', allReviews: false,
  queue: null
};
const yearCache = new Map(), metaCache = new Map(), songCache = new Map();
const norm = x => String(x || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();

/* ---------- helpers ---------- */
async function fetchJSON(url, ms = 20000){
  const c = new AbortController(); const t = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, { signal: c.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
// Fallback: archive.org also answers JSONP, which works even where fetch() is blocked (e.g. a file opened from disk).
function jsonp(url, ms = 20000){
  return new Promise((res, rej) => {
    const cb = '__tr' + Math.random().toString(36).slice(2);
    const s = document.createElement('script');
    const t = setTimeout(() => { done(); rej(new Error('timeout')); }, ms);
    function done(){ clearTimeout(t); window[cb] = () => {}; s.remove(); }
    window[cb] = d => { done(); res(d); };
    s.onerror = () => { done(); rej(new Error('jsonp failed')); };
    s.src = url + (url.includes('?') ? '&' : '?') + 'callback=' + cb;
    document.head.appendChild(s);
  });
}
async function getJSON(url){
  try { return await fetchJSON(url); }
  catch (e) { console.warn('fetch failed, trying JSONP', e); return await jsonp(url); }
}
// Lists and set lists come through our own small, trimmed, shared copy (api/archive.js) first, and straight from archive.org if that fails
const viaShared = (what, direct) => fetchJSON('api/archive?' + what, 12000).catch(e => { if (!direct) throw e; return direct(); });
async function search(q, rows = 3000, sort = 'date asc'){
  const p = new URLSearchParams({ q, rows: String(rows), page: '1', output: 'json' });
  FIELDS.forEach(f => p.append('fl[]', f));
  p.append('sort[]', sort);
  const data = await getJSON(`${API}/advancedsearch.php?${p}`);
  return data.response?.docs || [];
}
function parts(d){ const [y, m, dd] = d.slice(0, 10).split('-').map(Number); return { y, m, d: dd }; }
function validDate(d){ const p = parts(d); return p.m >= 1 && p.m <= 12 && p.d >= 1; }
function toDate(d){ const p = parts(d); return new Date(Date.UTC(p.y, p.m - 1, p.d)); }
function fmt(d, opts){ return validDate(d) ? toDate(d).toLocaleDateString(undefined, { timeZone: 'UTC', ...opts }) : d.slice(0, 10); }
// Dates the way tapers write them: 5/8/77
const fmtNum = d => validDate(d) ? `${+d.slice(5, 7)}/${+d.slice(8, 10)}/${d.slice(2, 4)}` : d.slice(0, 10);
const fmtDow = d => validDate(d) ? fmt(d, { weekday: 'short' }) : '';
function clock(s){ s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2,'0')}:${x}` : `${m}:${x}`; }
function parseLen(v){ if (v == null) return 0; v = String(v); if (v.includes(':')) return v.split(':').map(Number).reduce((a, n) => a * 60 + n, 0); return parseFloat(v) || 0; }
function starHTML(r){ return `<span class="stars" role="img" aria-label="${r ? r.toFixed(1) + ' out of 5 stars' : 'No ratings'}"><span style="width:${(r / 5) * 100}%"></span></span>`; }
function htmlToText(h){
  if (!h) return '';
  if (Array.isArray(h)) h = h.join('\n');
  const prepped = String(h).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d|tr)>/gi, '\n');
  const doc = new DOMParser().parseFromString(prepped, 'text/html');
  return (doc.body.textContent || '').replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function kind(s){
  const t = `${one(s.source) || ''} ${s.identifier}`.toLowerCase();
  if (/matrix|\bmtx\b/.test(t)) return 'Matrix';
  if (/sbd|soundboard/.test(t)) return 'Soundboard';
  if (/\baud\b|audience|\bfob\b|\bmics?\b|schoeps|nakamichi|neumann|sennheiser|\bakg\b|beyer|sony ecm|\becm-?\d/.test(t)) return 'Audience';
  return 'Recording';
}
const score = s => s.rating * Math.min(1, Math.log10(s.reviews + 1) / 1.2) + Math.log10(s.dl + 1) * 0.05;

// Some nights had two shows. Uploads marked "early" or "late" (in the item name or title) are kept apart.
function slotOf(d){
  const t = `${d.identifier || ''} ${one(d.title) || ''}`.toLowerCase();
  if (/\bearly\b|[._-]early|early[ _-]?show/.test(t)) return 'early';
  if (/\blate\b|[._-]late|late[ _-]?show/.test(t)) return 'late';
  return '';
}
const keyOf = g => g.key || g.date;
const slotLabel = g => g.slot === 'early' ? 'Early show' : g.slot === 'late' ? 'Late show' : '';
function groupDocs(docs){
  const map = new Map();
  for (const d of docs){
    const date = String(one(d.date) || '').slice(0, 10);
    if (!date) continue;
    const slot = slotOf(d), key = slot ? `${date}|${slot}` : date;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(d);
  }
  return [...map].map(([key, srcs]) => {
    const [date, slot = ''] = key.split('|');
    srcs.forEach(s => {
      s.venue = one(s.venue); s.coverage = one(s.coverage); s.kind = s.kind || kind(s);
      s.rating = +s.avg_rating || 0; s.reviews = +s.num_reviews || 0; s.dl = +s.downloads || 0;
    });
    const br = s => (s.rating * s.reviews + 3.5 * 3) / (s.reviews + 3); // highest rated, tempered by review count
    srcs.sort((a, b) => br(b) - br(a) || b.dl - a.dl);
    const n = srcs.reduce((a, s) => a + s.reviews, 0);
    const rating = n ? srcs.reduce((a, s) => a + s.rating * s.reviews, 0) / n : 0;
    return {
      date, key, slot, sources: srcs, rating, reviews: n,
      venue: fixText((srcs.find(s => s.venue) || {}).venue) || 'Venue not listed',
      coverage: fixText((srcs.find(s => s.coverage) || {}).coverage),
      hasSbd: srcs.some(s => s.kind === 'Soundboard'),
      downloads: srcs.reduce((a, s) => a + s.dl, 0)
    };
  });
}

// Saved on this device so revisits are instant (oldest entries are dropped when space runs out)
const LS = {
  get(k, maxAge){ try { const v = JSON.parse(localStorage.getItem('dj:' + k)); return v && Date.now() - v.t < maxAge ? v.d : null; } catch { return null; } },
  age(k){ try { return Date.now() - JSON.parse(localStorage.getItem('dj:' + k)).t; } catch { return Infinity; } },
  set(k, d){
    const put = () => localStorage.setItem('dj:' + k, JSON.stringify({ t: Date.now(), d }));
    try { put(); } catch { try { pruneLS(); put(); } catch {} }
  }
};
function pruneLS(){
  const items = [];
  for (let i = 0; i < localStorage.length; i++){
    const k = localStorage.key(i);
    if (k && k.startsWith('dj:')){ let t = 0; try { t = JSON.parse(localStorage.getItem(k)).t; } catch {} items.push([k, t]); }
  }
  items.sort((a, b) => a[1] - b[1]).slice(0, Math.ceil(items.length / 2)).forEach(([k]) => localStorage.removeItem(k));
}
const metaPending = new Map();
function fetchMeta(id){
  if (metaCache.has(id)) return Promise.resolve(metaCache.get(id));
  if (metaPending.has(id)) return metaPending.get(id);
  const saved = LS.get('m:' + id, 30 * 864e5);
  if (saved){ metaCache.set(id, saved); return Promise.resolve(saved); }
  const pr = viaShared('show=' + encodeURIComponent(id), () => getJSON(`${API}/metadata/${encodeURIComponent(id)}`))
    .then(d => { const m = parseMeta(id, d); metaCache.set(id, m); LS.set('m:' + id, m); return m; })
    .finally(() => metaPending.delete(id));
  metaPending.set(id, pr);
  return pr;
}
const warmHosts = new Set();
function preconnect(host){
  if (!host || warmHosts.has(host)) return; warmHosts.add(host);
  const l = document.createElement('link'); l.rel = 'preconnect'; l.href = 'https://' + host; l.crossOrigin = 'anonymous'; document.head.appendChild(l);
}
// Tidy text from the archive: decode HTML entities, repair garbled accents, drop taper footnote symbols and file-number prefixes
const entityBox = document.createElement('textarea');
function fixText(x){
  let t = String(x || '');
  if (/&[#a-z0-9]+;/i.test(t)){ entityBox.innerHTML = t; t = entityBox.value; }
  if (/Ã.|â€/.test(t)){ try { t = decodeURIComponent(escape(t)); } catch {} }
  return t.replace(/[\u0000-\u001f\u007f\ufffd]/g, '').replace(/\s+/g, ' ').trim();
}
function cleanTitle(raw){
  let t = fixText(raw)
    .replace(/^\s*(gd\d{2,4}-\d{2}-\d{2}\S*\s*)/i, '')                // file-name prefixes
    .replace(/^\s*(d\d+\s*)?t?\d{1,3}\s*[.):\-–]\s+/i, '')             // "d1t01 - ", "01. "
    .replace(/[*#%^@~†‡§¤]+/g, '')                                     // taper footnote marks
    .replace(/\s*\[[^\]]*\]\s*$/,'')                                    // trailing [notes]
    .trim();
  return t || fixText(raw) || null;   // tuning, crowd, banter and the like stay in the set list
}
function parseMeta(id, data){
  if (!data || !data.files) throw new Error('No files');
  const files = data.files;
  const byName = new Map(files.map(f => [f.name, f]));
  const prefs = ['VBR MP3', 'MP3', '128Kbps MP3', '64Kbps MP3', 'Ogg Vorbis'];
  const fmt = prefs.find(p => files.some(f => f.format === p));
  let tracks = fmt ? files.filter(f => f.format === fmt) : [];
  const num = f => { const t = parseInt(String(f.track || '').split('/')[0], 10); return isNaN(t) ? null : t; };
  tracks.sort((a, b) => {
    const ta = num(a), tb = num(b);
    if (ta != null && tb != null && ta !== tb) return ta - tb;
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });
  const host = data.server || data.d1 || '', dir = data.dir || '';
  tracks = tracks.map(f => {
    const orig = f.original ? byName.get(f.original) : null;
    const clean = f.name.replace(/\.[^.]+$/, '').replace(/^.*\//, '').replace(/[_]+/g, ' ');
    return {
      title: cleanTitle(f.title || orig?.title || clean),
      len: parseLen(f.length || orig?.length),
      url: host && dir ? `https://${host}${dir.split('/').map(encodeURIComponent).join('/')}/${f.name.split('/').map(encodeURIComponent).join('/')}`
        : `${API}/download/${encodeURIComponent(id)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
      alt: `${API}/download/${encodeURIComponent(id)}/${f.name.split('/').map(encodeURIComponent).join('/')}`
    };
  });
  const full = data.metadata || {};
  tracks = tracks.filter(t => t.title);
  const md = {}; ['date', 'source', 'lineage', 'taper', 'transferer', 'addeddate', 'notes'].forEach(k => { if (full[k]) md[k] = full[k]; });
  return {
    id, tracks, md, server: host,
    notes: htmlToText(full.description),
    reviewCount: data.reviewCount || (data.reviews || []).length,
    reviews: (data.reviews || []).slice().sort((a, b) => String(b.reviewdate || '').localeCompare(String(a.reviewdate || '')))
  };
}

/* ---------- dial ---------- */
function buildDial(){
  const el = $('#dial');
  let html = '';
  for (let y = FIRST; y <= LAST; y++){
    html += `<button class="yr${y % 10 === 0 ? ' decade' : ''}" data-year="${y}" aria-pressed="false"><span class="lbl">${y}</span><span class="ticks" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span></button>`;
  }
  el.innerHTML = html;
  el.addEventListener('click', e => { const b = e.target.closest('.yr'); if (b){ haptic(); loadYear(+b.dataset.year); } });
  // A tick each time a new year passes the middle while you swipe, like a picker wheel.
  // Only for your own scrolling, not when the dial re-centers itself or plays its demo.
  let touching = false, userUntil = 0, lastYear = null, rafPending = false;
  const mine = () => touching || performance.now() < userUntil;
  el.addEventListener('pointerdown', () => { touching = true; }, { passive: true });
  el.addEventListener('touchstart', () => { touching = true; }, { passive: true });
  ['pointerup', 'pointercancel', 'touchend', 'touchcancel'].forEach(ev => el.addEventListener(ev, () => { touching = false; userUntil = performance.now() + 900; }, { passive: true }));
  el.addEventListener('wheel', () => { userUntil = performance.now() + 400; }, { passive: true });
  el.addEventListener('scroll', () => {
    if (rafPending) return; rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      const mid = el.getBoundingClientRect().left + el.clientWidth / 2;
      let best = null, bd = 1e9;
      el.querySelectorAll('.yr').forEach(b => { const r = b.getBoundingClientRect(), d = Math.abs(r.left + r.width / 2 - mid); if (d < bd){ bd = d; best = b.dataset.year; } });
      if (best !== lastYear){ if (lastYear !== null && mine()) haptic(); lastYear = best; }
    });
  }, { passive: true });
  el.addEventListener('keydown', e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const y = Math.min(LAST, Math.max(FIRST, (state.year || 1977) + (e.key === 'ArrowRight' ? 1 : -1)));
    loadYear(y); el.querySelector(`[data-year="${y}"]`).focus();
  });
}
function markDial(){
  document.querySelectorAll('.yr').forEach(b => {
    const on = state.mode === 'year' && +b.dataset.year === state.year;
    b.setAttribute('aria-pressed', on);
    if (on) centerYear(b);
  });
}
function centerYear(b){
  const track = $('#dial');
  requestAnimationFrame(() => {
    track.scrollLeft = b.offsetLeft - track.clientWidth / 2 + b.offsetWidth / 2;
  });
}

/* ---------- list ---------- */
async function loadYear(y, keepDetail){
  state.mode = 'year'; state.year = y; store.set('year', y); leaveSong(); if ($('#sotdMobile')) $('#sotdMobile').innerHTML = '';
  state.label = String(y);
  markDial();
  const q = `collection:GratefulDead AND year:${y}`;
  if (yearCache.has(y)) return loadList(() => yearCache.get(y));
  const fetchFull = () => viaShared('year=' + y, () => search(q)).then(docs => { LS.set('y:' + y, docs); const g = groupDocs(docs); yearCache.set(y, g); return g; });
  const saved = LS.get('y:' + y, Infinity);   // a saved list always opens right away
  if (saved){
    const g = groupDocs(saved); yearCache.set(y, g);
    await loadList(() => g);
    if (LS.age('y:' + y) < 7 * 864e5) return;   // and is only downloaded again after a week
    fetchFull().then(g2 => {
      if (state.mode !== 'year' || state.year !== y) return;
      if (state.current){ const same = g2.find(x => keyOf(x) === keyOf(state.current)); if (same) state.current = same; }
      state.shows = g2; renderList();
    }).catch(() => {});
    return;
  }
  // the short first page is only worth its data if the full list is slow to arrive
  await loadList(fetchFull, () => new Promise(r => setTimeout(r, 5000)).then(() => state.loading && state.mode === 'year' && state.year === y ? quickPage(q) : []));
}
async function searchSong(q, year = null){
  if ($('#sotdMobile')) $('#sotdMobile').innerHTML = '';
  state.mode = 'song'; state.song = q; state.label = year ? `${q}, ${year}` : q; state.verLen = {}; state.noMatch = {};
  state.sort = 'rating'; $('#sort').value = 'rating';
  markDial();
  if (document.body.classList.contains('viewing') && mq.matches) closeDetail();
  const phrase = q.replace(/["\\]/g, '');
  const key = norm(phrase) + (year ? '|' + year : '');
  const yq = year ? ` AND year:${year}` : '';
  const sq = `collection:GratefulDead AND ("${phrase}")${yq}`;
  const words = phrase.split(/\s+/).map(w => w.replace(/[^\w]/g, '')).filter(w => w.length > 1);
  const loose = words.length ? `collection:GratefulDead AND (${words.join(' AND ')})${yq}` : sq;
  await loadList(() => songCache.get(key) || search(sq).then(d => d.length ? d : search(loose))
    .then(groupDocs).then(g => year ? g.filter(x => +x.date.slice(0, 4) === year) : g).then(g => (songCache.set(key, g), g)), songCache.has(key) ? null : () => quickPage(sq));
}
async function loadOnThisDay(){
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0'), dd = String(now.getDate()).padStart(2, '0');
  state.mode = 'otd'; leaveSong();
  state.label = 'On this day, ' + `${now.getMonth() + 1}/${now.getDate()}`;
  fillSotd(); if (!sotd) loadSotd();
  markDial();
  await loadList(async () => {
    const docs = await search(`collection:GratefulDead AND identifier:gd*-${mm}-${dd}*`);
    return groupDocs(docs.filter(d => String(one(d.date) || '').slice(5, 10) === `${mm}-${dd}`));
  });
}
// A first page of the best-rated (or earliest) recordings comes back faster; the full list replaces it when it lands.
function quickPage(q){ return search(q, 120, state.sort === 'date' ? 'date asc' : 'avg_rating desc').then(groupDocs); }
async function loadList(getter, preview){
  const token = (state.listToken = (state.listToken || 0) + 1);
  state.loading = true; state.partial = false; state.error = null; state.retry = getter;
  renderList();
  const full = Promise.resolve().then(getter);
  if (preview){
    preview().then(g => {
      if (token !== state.listToken || !state.loading || !g.length) return;
      state.shows = g; state.loading = false; state.partial = true; renderList();
    }).catch(() => {});
  }
  try {
    const g = await full;
    if (token !== state.listToken) return;
    state.shows = g;
    if (state.current){ const same = g.find(x => keyOf(x) === keyOf(state.current)); if (same) state.current = same; }
  } catch (e) { if (token !== state.listToken) return; if (!state.partial){ state.error = e; state.shows = []; } }
  state.loading = false; state.partial = false;
  renderList();
}
function leaveSong(){
  state.song = null; $('#songq').value = '';
  $('#songStats').hidden = true;
}
function visible(){
  let list = state.shows;
  if (state.mode === 'library') return list;
  if (state.mode === 'song' && state.noMatch) list = list.filter(g => !state.noMatch[keyOf(g)]);
  const bayes = g => (g.rating * g.reviews + 3.6 * 4) / (g.reviews + 4);
  const sorters = {
    date: (a, b) => a.date.localeCompare(b.date),
    rating: (a, b) => bayes(b) - bayes(a),
    reviews: (a, b) => b.reviews - a.reviews
  };
  return list.slice().sort(sorters[state.sort]);
}
function renderList(){
  [['otd', '#otd'], ['top50', '#top50Btn'], ['library', '#libBtn']].forEach(([m, id]) => state.mode === m ? $(id).setAttribute('aria-current', 'page') : $(id).removeAttribute('aria-current'));
  $('#listTitle').textContent = state.label;
  const sub = $('#listSub');
  const hintPick = mq.matches && !state.current;
  sub.hidden = state.mode !== 'song' && !hintPick;
  renderStats();
  if (hintPick && state.mode !== 'song'){ sub.hidden = true; }
  sub.textContent = state.mode === 'song' ? 'Shows whose set list mentions this song. Sort by rating to find the best versions.' : 'Select a show to see its set list and play it.';
  const ul = $('#list');
  if (state.loading){ $('#count').textContent = ''; ul.innerHTML = '<li class="skel"></li>'.repeat(8); return; }
  if (state.error){
    $('#count').textContent = '';
    ul.innerHTML = `<li class="msg">Couldn't reach archive.org. If you're viewing this inside Claude's preview, open the file in your browser or host it instead. Otherwise, check your connection and try again.<br><button class="btn" id="retry">Try again</button></li>`;
    $('#retry').onclick = () => loadList(state.retry);
    return;
  }
  if (state.mode === 'library') return renderLibrary(ul);
  const list = visible();
  $('#count').textContent = state.partial ? 'loading the rest…' : list.length ? `${list.length} show${list.length === 1 ? '' : 's'}` : '';
  if (!list.length){
    ul.innerHTML = `<li class="empty-list">${state.mode === 'song' ? 'No set lists mention that song. Check the spelling, or pick a title from the suggestions.' : state.mode === 'search' ? 'Nothing matched. Try a song, venue, city, state, year, or a date like 5/8/77.' : 'No recordings found here. Try another year.'}</li>`;
    return;
  }
  const showYear = state.mode !== 'year';
  if (state.mode === 'library') return renderLibrary(ul);
  ul.innerHTML = list.map(g => itemHTML(g, showYear)).join('');
  if (state.mode === 'song') queueVersionLengths(list);
}
function itemHTML(g, showYear){
  const vl = state.mode === 'song' ? state.verLen[keyOf(g)] : null;
  const btn = `<button class="show" data-date="${keyOf(g)}" aria-current="${!!state.current && keyOf(state.current) === keyOf(g)}">
      <span class="s-date"><b>${esc(fmtNum(g.date))}</b><small>${esc(fmtDow(g.date))}</small>${slotLabel(g) ? `<small class="slot">${slotLabel(g)}</small>` : ''}</span>
      <span><span class="s-venue">${esc(g.venue)}</span><span class="s-city">${esc(g.coverage)}</span></span>
      <span class="s-meta">
        ${g.reviews ? `<span class="r1" role="img" aria-label="Rated ${g.rating.toFixed(1)} out of 5"><i>★</i>${g.rating.toFixed(1)}</span>` : '<span class="r1 none">Unrated</span>'}
        ${vl > 0 ? `<span class="vlen">${clock(vl)}</span>` : state.sort === 'reviews' && g.reviews ? `<span>${g.reviews.toLocaleString()} review${g.reviews === 1 ? '' : 's'}</span>` : `<span>${g.sources.length} tape${g.sources.length === 1 ? '' : 's'}</span>`}
      </span>
    </button>`;
  return `<li>${btn}</li>`;
}
function renderLibrary(ul){
  const f = favs(), saved = Object.values(f.shows).sort((a, b) => b.at - a.at), hist = store.get('history', []);
  const sec = (t, body) => `<li class="sec-h">${t}</li>${body}`;
  let html = '';
  html += sec('Saved shows', saved.length ? saved.map(g => `<li>${itemHTML(g, true).replace(/^<li>|<\/li>$/g, '')}</li>`).join('') : '<li class="empty-list">Tap Save on any show to keep it here.</li>');
  html += sec('Saved songs', f.songs.length ? f.songs.map((x, i) => `<li><button class="fsong" data-fs="${i}"><b>${esc(x.title)}</b><small>${esc(fmtNum(x.g.date))}, ${esc(x.g.venue)}</small><span>Play</span></button></li>`).join('') : '<li class="empty-list">Tap the heart next to a song to save that version.</li>');
  html += sec('Recently played', hist.length ? hist.map(g => `<li>${itemHTML(g, true).replace(/^<li>|<\/li>$/g, '')}</li>`).join('') : '<li class="empty-list">Shows you play will show up here.</li>');
  ul.innerHTML = html;
  $('#count').textContent = '';
}
const warmShow = e => { if (e.pointerType !== 'mouse') return;   // a finger brushing past a show shouldn't download it
  const b = e.target.closest && e.target.closest('.show'); if (!b) return; const g = state.shows.find(x => keyOf(x) === b.dataset.date); if (g) fetchMeta(g.sources[0].identifier).then(m => preconnect(m.server)).catch(() => {}); };
$('#list').addEventListener('pointerover', warmShow);
$('#list').addEventListener('click', e => {
  const fs = e.target.closest('.fsong'); if (fs){ playSavedSong(favs().songs[+fs.dataset.fs]); return; }
  const b = e.target.closest('.show'); if (!b) return;
  const g = state.shows.find(x => keyOf(x) === b.dataset.date);
  if (!g) return;
  openShow(g);
  if (state.mode === 'song'){   // a song search plays that show's version of the song right away
    fetchMeta(g.sources[0].identifier).then(m => {
      if (state.current !== g) return;
      const i = matchIndex(m); state.queue = { id: m.id, tracks: m.tracks, show: g, index: Math.max(0, i) };   // then the rest of that show
      loadTrack(state.queue.index);
    }).catch(() => {});
  }
});

// Song stats from the list itself: how many shows mention it, first and last, and a bar per year
function renderStats(){
  const el = $('#songStats');
  if (state.mode !== 'song' || state.loading || !state.shows.length){ el.hidden = true; return; }
  const ds = state.shows.map(g => g.date).sort(), counts = {};
  ds.forEach(d => { const y = +d.slice(0, 4); counts[y] = (counts[y] || 0) + 1; });
  const ys = Object.keys(counts).map(Number), peak = ys.reduce((a, y) => counts[y] > counts[a] ? y : a, ys[0]);
  const max = Math.max(...Object.values(counts));
  let bars = ''; for (let y = FIRST; y <= LAST; y++) bars += `<i style="height:${((counts[y] || 0) / max) * 100}%" title="${y}: ${counts[y] || 0}"></i>`;
  el.innerHTML = `<p>${state.shows.length} shows mention it. First ${esc(fmtNum(ds[0]))}, last ${esc(fmtNum(ds[ds.length - 1]))}, most in ${peak}${state.partial ? ' (still counting)' : ''}.</p>
    <div class="bars">${bars}</div><div class="bars-x"><span>${FIRST}</span><span>1980</span><span>${LAST}</span></div>`;
  el.hidden = false;
}
// Version explorer: look up how long each show's version runs, a few at a time
let verQueue = [], verBusy = 0, verRender = 0;
function queueVersionLengths(list){
  const song = state.song;
  verQueue = list.slice(0, 120).filter(g => !(g.date in state.verLen)).map(g => ({ g, song }));
  for (let i = verBusy; i < 3; i++) pumpVersions();
}
function pumpVersions(){
  const job = verQueue.shift(); if (!job) return;
  verBusy++;
  fetchMeta(job.g.sources[0].identifier).then(m => {
    if (state.song !== job.song) return;
    const i = matchIndex(m); state.verLen[keyOf(job.g)] = i >= 0 ? m.tracks[i].len : 0;
    if (i < 0 && m.tracks.length){ state.noMatch = state.noMatch || {}; state.noMatch[keyOf(job.g)] = true; }   // not actually in this set list
    clearTimeout(verRender); verRender = setTimeout(() => { if (state.mode === 'song') { const y = getY(); renderList(); setY(y); } }, 600);
  }).catch(() => {}).finally(() => { verBusy--; pumpVersions(); });
}
async function playSavedSong(f){
  if (!f) return;
  const g = f.g;
  openShow(g, f.id);
  try { const m = await fetchMeta(f.id); state.queue = { id: m.id, tracks: m.tracks, show: g, index: Math.min(f.index, m.tracks.length - 1) }; loadTrack(state.queue.index); }
  catch { toast("That show didn't load."); }
}
function openLibrary(){
  state.mode = 'library'; leaveSong(); state.label = 'Library';
  const f = favs(), all = [...Object.values(f.shows), ...store.get('history', [])];
  const seen = new Set(); state.shows = all.filter(g => !seen.has(keyOf(g)) && seen.add(keyOf(g)));
  state.loading = false; state.partial = false; state.error = null;
  markDial(); renderList();
  if (document.body.classList.contains('viewing') && mq.matches) closeDetail();
}
// Show of the day: the best-loved show played on today's date
let sotd = null;
async function loadSotd(){
  const now = new Date(), mm = String(now.getMonth() + 1).padStart(2, '0'), dd = String(now.getDate()).padStart(2, '0');
  let g = LS.get('sotd:' + mm + dd, 864e5);
  if (!g){
    try {
      const docs = (await search(`collection:GratefulDead AND identifier:gd*-${mm}-${dd}*`)).filter(d => String(one(d.date) || '').slice(5, 10) === `${mm}-${dd}`);
      const groups = groupDocs(docs), bayes = x => (x.rating * x.reviews + 3.6 * 4) / (x.reviews + 4);
      groups.sort((a, b) => bayes(b) - bayes(a));
      if (groups[0]){ g = gmin(groups[0]); LS.set('sotd:' + mm + dd, g); }
    } catch {}
  }
  if (!g) return;
  sotd = g; fillSotd();
}
function sotdHTML(){
  if (!sotd) return '';
  const ago = new Date().getFullYear() - +sotd.date.slice(0, 4);
  return `<div class="sotd"><p class="k">Show of the day</p><h3>${esc(fmtNum(sotd.date))}</h3>
    <p>${ago} years ago today, ${esc(sotd.venue)}${sotd.coverage ? ', ' + esc(sotd.coverage) : ''}</p>
    <div class="row"><button class="btn primary" data-sotd="play">Play</button><button class="btn" data-sotd="open">Open</button></div></div>`;
}
function fillSotd(){
  const m = $('#sotdMobile'); if (m) m.innerHTML = state.mode === 'otd' ? sotdHTML() : '';
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-sotd]'); if (!b || !sotd) return;
  openShow(sotd, sotd.sources[0].identifier);
  if (b.dataset.sotd === 'play'){
    try { const m = await fetchMeta(sotd.sources[0].identifier); state.queue = { id: m.id, tracks: m.tracks, show: sotd, index: 0 }; loadTrack(0); } catch {}
  }
});

/* ---------- detail ---------- */
function openShow(g, sourceId, auto = false){
  state.current = g; state.tab = 'setlist'; state.allReviews = false; state.recOpen = false;
  if (auto){ document.querySelectorAll('.show').forEach(b => b.setAttribute('aria-current', b.dataset.date === keyOf(g))); loadSource(sourceId || g.sources[0].identifier); return; }
  if (mq.matches && !document.body.classList.contains('viewing')){ listScroll = getY(); history.pushState({ tr: 'show' }, ''); nav.show = true; }
  document.body.classList.remove('returning'); document.body.classList.add('viewing'); applyShrink(); window.relayoutWord && window.relayoutWord();
  document.querySelectorAll('.show').forEach(b => b.setAttribute('aria-current', b.dataset.date === keyOf(g)));
  if (matchMedia('(max-width: 900px)').matches){ slim.hold = performance.now() + 400; setY(0); }   // the player stays as it was, slim or full
  return loadSource(sourceId && g.sources.some(s => s.identifier === sourceId) ? sourceId : g.sources[0].identifier);
}
async function loadSource(id){
  state.sourceId = id; state.meta = null; state.metaError = null;
  renderDetail();
  try {
    let m = metaCache.get(id);
    if (!m) m = await fetchMeta(id);
    if (state.sourceId !== id) return;
    state.meta = m;
    preconnect(m.server);
    primeFirst(m);
    if (location.hash) history.replaceState(history.state, '', location.pathname);   // the address never holds a show, so reopening or reloading starts at home
  } catch (e) {
    if (state.sourceId !== id) return;
    state.metaError = e;
  }
  renderDetail();
}
// Six random picks from the 50 best-loved shows on archive.org (rating weighted by how many people reviewed it)
let top50 = null, loved = [];
async function loadTop50(){
  top50 = LS.get('top50', 7 * 864e5);
  if (!top50){
    try {
      const docs = await viaShared('top=1', () => search('collection:GratefulDead AND num_reviews:[12 TO 100000]', 600, 'avg_rating desc'));
      const groups = groupDocs(docs).filter(g => validDate(g.date));
      const bayes = g => (g.rating * g.reviews + 4.2 * 25) / (g.reviews + 25);
      top50 = groups.sort((x, y) => bayes(y) - bayes(x)).slice(0, 50).map(gmin);
      if (top50.length) LS.set('top50', top50);
    } catch { top50 = []; }
  }
  pickLoved();
}
function pickLoved(){
  const pool = (top50 || []).slice();
  for (let i = pool.length - 1; i > 0; i--){ const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  loved = pool.slice(0, 6).map(g => ({ g, why: null }));
  if (!state.current) renderDetail();
  fillLovedMobile();
  // what listeners say about each one: a short line from its most helpful review
  loved.forEach(item => {
    const id = item.g.sources[0].identifier, saved = LS.get('why:' + id, 90 * 864e5);
    (saved ? Promise.resolve(saved) : viaShared('why=' + encodeURIComponent(id)).then(w => { if (w) LS.set('why:' + id, w); return w; })).then(w => {
      if (!w) return; item.why = w;
      document.querySelectorAll(`[data-loved="${keyOf(item.g)}"] .lv-w`).forEach(el => { el.innerHTML = `“${esc(w.text)}” <span class="lv-who">${esc(w.who)}</span>`; });
    }).catch(() => {});
  });
}
function fillLovedMobile(){
  const el = $('#lovedM'); if (!el) return;
  if (!loved.length){ el.hidden = true; return; }
  el.innerHTML = lovedHTML().replace('<div class="loved-top">', '<div class="loved-top">').replace(/id="lovedMore"/, 'id="lovedMoreM"');
  el.hidden = false;
}
function lovedHTML(){
  const head = `<div class="loved-top"><h2 class="loved-h">From the top 50</h2>${loved.length ? '<button class="btn" id="lovedMore">Show others</button>' : ''}</div>`;
  if (!top50) return head + '<div class="skel"></div>'.repeat(3);
  if (!loved.length) return head + '<p class="pick-hint">The top-rated shows didn’t load from archive.org.</p>';
  return head + `<div class="loved">${loved.map(({ g, why }) => `<button class="lv" data-loved="${keyOf(g)}">
      <span class="lv-d">${esc(fmtNum(g.date))}</span>
      <span class="lv-v">${esc(g.venue)}${g.coverage ? ', ' + esc(g.coverage) : ''}</span>
      <span class="lv-r">${starHTML(g.rating)} ${g.rating.toFixed(1)} from ${g.reviews.toLocaleString()} reviews</span>
      <span class="lv-w">${why ? `“${esc(why.text)}” <span class="lv-who">${esc(why.who)}</span>` : ''}</span></button>`).join('')}</div>`;
}
document.addEventListener('click', async e => {
  if (e.target.closest('#lovedMore, #lovedMoreM')){ pickLoved(); haptic(); return; }
  const b = e.target.closest('[data-loved]'); if (!b) return;
  const item = loved.find(x => keyOf(x.g) === b.dataset.loved); if (!item) return;
  const g = item.g;
  openShow(g, g.sources[0].identifier);
  try { const m = await fetchMeta(g.sources[0].identifier); if (state.current === g){ state.queue = { id: m.id, tracks: m.tracks, show: g, index: 0 }; loadTrack(0); } } catch {}
});
function renderDetail(){
  const el = $('#detail');
  const g = state.current;
  if (!g){ el.innerHTML = lovedHTML(); return; }
  const m = state.meta;
  const src = g.sources.find(s => s.identifier === state.sourceId) || g.sources[0];
  const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
  const recs = g.sources.map((s, i) => {
    const lineage = htmlToText(one(s.source) || '').replace(/\s+/g, ' ');
    return `<button class="rec" role="radio" aria-checked="${s.identifier === state.sourceId}" data-id="${esc(s.identifier)}">
      <span class="rec-top"><b>${s.kind}</b>${i === 0 ? '<span class="tag">Highest rated</span>' : ''}</span>
      <span class="rec-meta">${s.reviews ? `${starHTML(s.rating)} ${s.rating.toFixed(1)} from ${plural(s.reviews, 'review')}` : 'No reviews yet'}${s.dl ? `, ${plural(s.dl, 'play')}` : ''}</span>
      <span class="rec-src" title="${esc(lineage || s.identifier)}">${esc(lineage || s.identifier)}</span>
    </button>`;
  }).join('');
  const matchI = m && state.song ? matchIndex(m) : -1;
  const playingThis = state.queue && m && state.queue.id === m.id;
  let body;
  if (state.metaError) body = `<p class="msg">This recording's details didn't load from archive.org.<br><button class="btn" id="mRetry">Try again</button></p>`;
  else if (!m) body = '<div class="skel"></div>'.repeat(6);
  else body = tabBody(m, playingThis);

  el.innerHTML = `
    <h2 class="d-date">${esc(fmt(g.date, { month: 'long', day: 'numeric', year: 'numeric' }))}</h2>
    <p class="d-venue">${esc(g.venue)}</p>
    <p class="d-city">${esc(g.coverage)}${slotLabel(g) ? ` · ${slotLabel(g)}` : ''}${src.kind !== 'Recording' ? ` <span class="badge kind">${src.kind}</span>` : ''}</p>
    <div class="d-row">
      ${matchI >= 0 ? `<button class="btn primary" id="playMatch">Play ${esc(m.tracks[matchI].title.replace(/\s*-*>\s*$/, ''))}</button>` : ''}
      <button class="btn${matchI >= 0 ? '' : ' primary'}" id="playShow" aria-label="${playingThis ? 'Restart this show' : 'Play this show'}" ${m && m.tracks.length ? '' : 'disabled'}><svg viewBox="0 0 24 24" class="stroke" aria-hidden="true">${playingThis && matchI < 0 ? '<path d="M5 12a7 7 0 1 0 2.2-5.1"/><path d="M7.5 3v4.2h4.2"/>' : '<path d="M8 5.5v13l10.5-6.5z"/>'}</svg><span>${matchI >= 0 ? 'Whole show' : playingThis ? 'Restart' : 'Play'}</span></button>
      <button class="btn heartbtn" id="shareShow" aria-label="Share this show"><svg viewBox="0 0 24 24" class="stroke"><path d="M12 15V4M8 8l4-4 4 4"/><path d="M6 12v6a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-6"/></svg><span>Share</span></button>
      <button class="btn heartbtn" id="favShow" aria-label="Save this show" aria-pressed="${isFavShow(keyOf(g))}"><svg viewBox="0 0 24 24" class="stroke"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg><span>${isFavShow(keyOf(g)) ? 'Saved' : 'Save'}</span></button>
    </div>
    <div class="tabs" role="tablist">
      ${['setlist', 'reviews'].map(t => `<button class="tab" role="tab" data-tab="${t}" aria-selected="${state.tab === t}">${{ setlist: 'Set list', reviews: `Reviews${m ? ` (${m.reviewCount || m.reviews.length})` : ''}` }[t]}</button>`).join('')}
    </div>
    <div role="tabpanel">${body}</div>
    <details class="recs" id="recs"${state.recOpen ? ' open' : ''}>
      <summary><span class="k">Recording</span><b>${src.kind}${src.reviews ? `, ${src.rating.toFixed(1)}★` : ''}</b><span class="chg">${g.sources.length > 1 ? `Choose from ${g.sources.length}` : 'Details'}</span></summary>
      <div class="rec-list" role="radiogroup" aria-label="Recordings of this show, highest rated first">${recs}</div>
    </details>`;

  $('#recs').addEventListener('toggle', e => { state.recOpen = e.target.open; });
  el.querySelectorAll('.rec').forEach(b => b.onclick = () => { if (b.dataset.id !== state.sourceId){ state.recOpen = false; loadSource(b.dataset.id); } });
  const pm = $('#playMatch'); if (pm) pm.onclick = () => playFrom(matchI);
  const pr = $('#mRetry'); if (pr) pr.onclick = () => { metaCache.delete(state.sourceId); loadSource(state.sourceId); };
  $('#playShow').onclick = () => playFrom(0);
  el.querySelectorAll('.tab').forEach(b => b.onclick = () => { state.tab = b.dataset.tab; renderDetail(); });
  el.querySelectorAll('.trk').forEach(b => b.onclick = () => {
    const i = +b.dataset.i;
    if (playingThis && state.queue.index === i) togglePlay(); else playFrom(i);
  });
  const more = $('#moreRev'); if (more) more.onclick = async () => {
    const m = state.meta;
    if (m && m.reviewCount > m.reviews.length){
      more.disabled = true; more.textContent = 'Loading reviews…';
      try { const d = await getJSON(`${API}/metadata/${encodeURIComponent(m.id)}/reviews`); m.reviews = (d.result || []).slice().sort((a, b) => String(b.reviewdate || '').localeCompare(String(a.reviewdate || ''))); m.reviewCount = m.reviews.length || m.reviewCount; }
      catch { more.disabled = false; more.textContent = 'Couldn’t load them. Try again'; return; }
      if (state.meta !== m) return;
    }
    state.allReviews = true; renderDetail();
  };
  $('#favShow').onclick = () => { toggleFavShow(g); haptic(); renderDetail(); };
  $('#shareShow').onclick = () => shareShow(g);
  el.querySelectorAll('.heart[data-fi]').forEach(b => b.onclick = e => { e.stopPropagation(); if (m){ toggleFavSong(g, m, +b.dataset.fi); haptic(); b.setAttribute('aria-pressed', isFavSong(m.id, +b.dataset.fi)); } });
}
// Read set breaks and segues: "->" at the end of a title, and Set 1 / Set 2 / Encore headings in the notes
function prepTracks(m){
  if (m.prepped) return; m.prepped = true;
  m.tracks = m.tracks.map(t => { const c = cleanTitle(t.title); return c ? { ...t, title: c } : null; }).filter(Boolean);
  m.tracks.forEach(t => {
    if (/\s*(-+>|>|\u2192)\s*$/.test(t.title)){ t.segue = true; t.title = t.title.replace(/\s*(-+>|>|\u2192)\s*$/, ''); }
    t.set = null;
  });
  const text = m.notes || ''; if (!text) return;
  const nameOf = w => /enc/i.test(w) ? 'Encore' : /(3|three|iii)/i.test(w) ? 'Set 3' : /(2|two|ii)/i.test(w) ? 'Set 2' : 'Set 1';
  let label = null, ptr = 0, found = 0;
  const take = str => str.split(/,|->|>|\u2192|;|\//).map(x => norm(x.replace(/^\s*(d\d+)?t?\d+[.):\-\s]+/i, ''))).filter(x => x.length > 2).forEach(nm => {
    for (let k = ptr; k < m.tracks.length; k++){
      const tn = norm(m.tracks[k].title);
      if (tn && (tn.includes(nm) || nm.includes(tn))){ m.tracks[k].set = label; ptr = k + 1; found++; break; }
    }
  });
  for (const raw of text.split(/\n+/)){
    const line = raw.trim(); if (!line) continue;
    const h = line.match(/^(set\s*(?:one|two|three|[1-3]|i{1,3})\b|encore|e:)[:.\-\s]*/i);
    if (h){ label = nameOf(h[1]); const rest = line.slice(h[0].length); if (rest) take(rest); continue; }
    if (label) take(line);
  }
  if (!found) { m.tracks.forEach(t => t.set = null); return; }
  let cur = null; const first = (m.tracks.find(t => t.set) || {}).set;
  m.tracks.forEach(t => { if (t.set) cur = t.set; else t.set = cur || first; });
  if (new Set(m.tracks.map(t => t.set)).size < 2) m.tracks.forEach(t => t.set = null);
}
function matchIndex(m){
  const q = songKey(state.song); if (!q) return -1;
  return m.tracks.findIndex(t => songKey(t.title).includes(q) || norm(t.title).includes(norm(state.song)));
}
function tabBody(m, playingThis){
  if (state.tab === 'setlist'){
    if (!m.tracks.length) return '<p class="msg">This recording has no streamable audio. Choose another recording above.</p>';
    const total = m.tracks.reduce((a, t) => a + t.len, 0);
    const paused = audio.paused ? ' paused' : '';
    prepTracks(m);
    const mi = state.song ? matchIndex(m) : -1;
    return `<ol class="tracks">${m.tracks.map((t, i) => {
      const on = playingThis && state.queue.index === i;
      const head = t.set && (i === 0 || m.tracks[i - 1].set !== t.set) ? `<li class="set-h">${t.set}</li>` : '';
      const suite = i > 0 && m.tracks[i - 1].segue;
      return `${head}<li><button class="trk${on ? ' playing' + paused : ''}${i === mi ? ' match' : ''}${suite ? ' suite' : ''}" data-i="${i}" aria-label="Play ${esc(t.title)}">
        <span class="n">${on && state.started && !audio.paused ? '<span class="eqbars" aria-hidden="true"><i></i><i></i><i></i></span>' : i + 1}</span>
        <span class="t">${esc(t.title)}${t.segue ? '<span class="seg-arrow" aria-label="segues into the next song">→</span>' : ''}${i === mi ? '<span class="yours">Your song</span>' : ''}</span><span class="len">${t.len ? clock(t.len) : ''}</span></button><button class="heart" data-fi="${i}" aria-pressed="${isFavSong(m.id, i)}" aria-label="Save this version of ${esc(t.title)}"><svg viewBox="0 0 24 24" class="stroke"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg></button></li>`;
    }).join('')}</ol>${total ? `<p class="total">${m.tracks.length} tracks, ${clock(total)} total</p>` : ''}`;
  }
  if (!m.reviews.length) return '<p style="color:var(--muted)">No one has reviewed this recording yet.</p>';
  // archive.org has no likes or votes, so: most stars first, and among those the ones with the most to say
  const said = r => Math.min(String(r.reviewbody || '').length, 1500), ranked = m.reviews.slice().sort((a, b) => (+b.stars || 0) - (+a.stars || 0) || said(b) - said(a));
  const list = state.allReviews ? ranked : ranked.slice(0, 5);
  return list.map(r => `<article class="review">
      ${starHTML(+r.stars || 0)}
      <h4>${esc(r.reviewtitle || 'Untitled review')}</h4>
      <p>${esc(htmlToText(r.reviewbody))}</p>
      <small>${esc(r.reviewer || 'Anonymous')}${r.reviewdate ? ', ' + esc(fmtNum(String(r.reviewdate))) : ''}</small>
    </article>`).join('') + (!state.allReviews && (m.reviewCount || m.reviews.length) > 5 ? `<p><button class="btn" id="moreRev">Show all ${m.reviewCount || m.reviews.length} reviews</button></p>` : '');
}

// Desktop: hand off to the preloaded next song a hair before this one ends, for gapless segues
function gaplessWatch(){
  requestAnimationFrame(gaplessWatch);
  const q = state.queue; if (!q || audio.paused || !spare || state.remote) return;
  const n = q.tracks[q.index + 1]; if (!n || spare.url !== n.url) return;
  const left = audio.duration - audio.currentTime;
  if (isFinite(left) && left <= .045 && spare.el.readyState >= 3) loadTrack(q.index + 1);
}
setTimeout(() => { if (!IOS) requestAnimationFrame(gaplessWatch); }, 0);
async function restoreSession(){
  const r = store.get('resume', null); if (!r || !r.g || state.queue) return;
  try {
    const m = await fetchMeta(r.id); if (state.queue) return;
    const i = Math.min(r.index || 0, m.tracks.length - 1);
    state.queue = { id: m.id, tracks: m.tracks, show: r.g, index: i, histFor: keyOf(r.g) };
    audio.preload = 'metadata'; audio.src = m.tracks[i].url;
    if (r.t > 1) audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = r.t; } catch {} }, { once: true });
    ['#play', '#seek', '#back15', '#fwd15'].forEach(s => $(s).disabled = false);
    updateNowPlaying();
  } catch {}
}
// Light tap feedback: vibration on Android; iPhone gets a tick from a hidden switch control
const hapticEl = (() => { const l = document.createElement('label'); l.style.display = 'none'; const i = document.createElement('input'); i.type = 'checkbox'; i.setAttribute('switch', ''); l.appendChild(i); document.body.appendChild(l); return l; })();
function haptic(){ try { if (navigator.vibrate) navigator.vibrate(8); else if (IOS) hapticEl.click(); } catch {} }

// Share: a link to the show, or to the exact song and moment when it's the show that's playing
async function shareShow(g){
  const id = state.sourceId || g.sources[0].identifier, q = state.queue;
  let hash = id, moment = '';
  if (q && q.id === id){ const t = Math.floor(playTime() || 0); hash += `@${q.index + 1}:${t}`; moment = ` — ${q.tracks[q.index].title} at ${clock(t)}`; }
  const url = location.origin + location.pathname + '#' + hash;
  const text = `Grateful Dead, ${fmtNum(g.date)}, ${g.venue}${moment}`;
  haptic();
  try { if (navigator.share){ await navigator.share({ title: 'deadjams', text, url }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { prompt('Copy this link', url); }
  track('share', { ...showParams(g), with_moment: moment ? 1 : 0 });
}

/* ---------- favorites and history (kept on this device) ---------- */
const gmin = g => ({ date: g.date, key: keyOf(g), slot: g.slot || '', venue: g.venue, coverage: g.coverage, rating: g.rating, reviews: g.reviews, hasSbd: g.hasSbd, downloads: g.downloads,
  sources: g.sources.map(x => ({ identifier: x.identifier, kind: x.kind, rating: x.rating, reviews: x.reviews, dl: x.dl, source: one(x.source) })) });
const favs = () => store.get('favs', { shows: {}, songs: [] });
const isFavShow = d => !!favs().shows[d];
const isFavSong = (id, i) => favs().songs.some(f => f.id === id && f.index === i);
function toggleFavShow(g){ const f = favs(), k = keyOf(g); if (f.shows[k]) delete f.shows[k]; else f.shows[k] = { ...gmin(g), at: Date.now() }; store.set('favs', f); }
function toggleFavSong(g, m, i){
  const f = favs(), k = f.songs.findIndex(x => x.id === m.id && x.index === i);
  if (k >= 0) f.songs.splice(k, 1); else f.songs.unshift({ id: m.id, index: i, title: m.tracks[i].title, g: gmin(g), at: Date.now() });
  store.set('favs', f);
  if (k < 0) toast('Saved to your Library');
}
function addHistory(q){
  const h = store.get('history', []).filter(x => keyOf(x) !== keyOf(q.show));
  h.unshift({ ...gmin(q.show), id: q.id, at: Date.now() });
  store.set('history', h.slice(0, 40));
}

/* ---------- random ---------- */

/* ---------- audio + EQ ---------- */
const BANDS = [
  { f: 60, t: 'lowshelf', l: '60' }, { f: 170, t: 'peaking', l: '170' }, { f: 400, t: 'peaking', l: '400' },
  { f: 1000, t: 'peaking', l: '1k' }, { f: 2500, t: 'peaking', l: '2.5k' }, { f: 6000, t: 'peaking', l: '6k' }, { f: 12000, t: 'highshelf', l: '12k' }
];
const PRESETS = {
  'Flat': [0, 0, 0, 0, 0, 0, 0],
  'Warm': [3, 2, 0, -1, -1, -2, -3],
  'Bright': [-1, 0, 0, 1, 3, 4, 4],
  'Bass': [6, 4, 1, 0, 0, 0, 0],
  'Vocals': [-2, -1, 1, 3, 3, 1, 0],
  'Hiss cut': [0, 0, 0, 0, 0, -3, -7],
  'Audience tape': [-3, -1, -1, 1, 3, 1, -4]
};
const eq = store.get('eq', { on: true, gains: PRESETS.Flat.slice(), preset: 'Flat' });
let audio, ctx = null, graph = null, corsMode = true, eqAvailable = true, errCount = 0, dragging = null;
const SEEKS = [['#seek', '#cur', '#dur']];
let volume = store.get('vol', 0.9), lastVol = volume || 0.9;

function createAudio(cors){
  const a = new Audio();
  if (cors) a.crossOrigin = 'anonymous';
  a.preload = 'auto';
  a.volume = volume;
  a.addEventListener('timeupdate', onTime);
  a.addEventListener('durationchange', onTime);
  a.addEventListener('play', syncPlay);
  a.addEventListener('pause', syncPlay);
  a.addEventListener('waiting', () => { if (a !== audio) return; setLoading(true); document.querySelectorAll('.trk.playing .n').forEach(n => { if (n.querySelector('.eqbars')) n.textContent = +n.closest('.trk').dataset.i + 1; }); });
  a.addEventListener('playing', () => { if (a !== audio) return; setLoading(false); errCount = 0; state.started = true; markPlayingRow(); syncPlay(); onTime(); });
  a.addEventListener('pause', () => { if (a !== audio) return; setLoading(false); if (pendingUnroute && !wantRouted() && tapped()) setTimeout(() => { if (audio.paused && audio.routed && !wantRouted()){ pendingUnroute = false; swapAudio(false); } }, 50); });
  a.addEventListener('ended', () => { if (a === audio) onEnded(); });
  a.addEventListener('error', onAudioError);
  if (window.WebKitPlaybackTargetAvailabilityEvent){
    a.addEventListener('webkitplaybacktargetavailabilitychanged', e => setCastAvail(e.availability === 'available'));
    a.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', () => setRemote(a.webkitCurrentPlaybackTargetIsWireless));
  } else if (a.remote && a.remote.watchAvailability){
    a.remote.watchAvailability(v => setCastAvail(v)).catch(() => setCastAvail(true));
    a.remote.addEventListener('connect', () => setRemote(true));
    a.remote.addEventListener('disconnect', () => setRemote(false));
  }
  return a;
}
audio = createAudio(true);

const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const eqActive = () => eq.on && eq.gains.some(g => Math.abs(g) > .01);
/* iPhone EQ. Shaped sound has to run through the page. From iOS 17.5 that keeps playing with the screen locked, if the page asks
   for a "playback" audio session. It still can't be trusted on every car and speaker, so:
   - it's only in the path while the EQ is really shaping something, because iPhones can crackle there. Off and Flat play the untouched file:
     leaveEq lines up a plain player with the music, then trades places with it, so there's no gap
   - a second, plain player stands by, and eqWatch hands the music to it if the sound stalls, goes silent or runs at the wrong speed */
const iosVer = IOS ? Math.max(0, ...[...navigator.userAgent.matchAll(/(?:OS |Version\/)(\d+)[_.](\d+)/g)].map(m => +m[1] + +m[2] / 100)) : 0;
const eqPhone = IOS && 'audioSession' in navigator && iosVer >= 17.05;
if (IOS && !store.get('eqPhone', false)){ eq.on = false; eq.gains = PRESETS.Flat.slice(); eq.preset = 'Flat'; }   // nothing set before this existed kicks in by surprise
if (eq.gains.every(g => !g)) eq.on = false;   // Flat is Off
let eqRest = false, eqFails = 0, backup = null;
const tapped = () => !IOS || !navigator.userActivation || navigator.userActivation.isActive;
const wantRouted = () => corsMode && eqAvailable && !state.remote && !state.casting && (!IOS || (eqPhone && !eqRest && eq.on && (eqActive() || !!audio.routed)));
document.addEventListener('visibilitychange', () => { if (!document.hidden && ctx && ctx.state !== 'running') ctx.resume(); });
let pendingSwap = false, pendingUnroute = false;
function tripIsOpen(){ try { return trip.open; } catch { return false; } }
// Speakers and TVs: AirPlay in Safari, Cast in Chrome. The sound goes straight to the device, so the EQ and visuals rest meanwhile.
let castAvail = false;
function setCastAvail(v){ castAvail = castAvail || v; }
function setRemote(on){
  if (!!state.remote === !!on) return;
  state.remote = on; setTimeout(syncTwin, 300);
  if (on && IOS && audio.routed) swapAudio(false);
  $('#castBtn').classList.toggle('on', !!on);
  toast(on ? (IOS && eq.on && eqActive() ? 'Playing on your speaker. The EQ rests while connected.' : 'Playing on your speaker') : 'Back to this device');
  if (!on && state.queue) ensureGraph();
}
function speakerHelp(){
  toast(IOS ? 'Open Control Center, press and hold the music controls, and tap the AirPlay icon to pick a speaker.'
            : 'No speakers found here. You can also pick one in your computer’s sound or Bluetooth settings.');
}
function openSpeakers(){
  haptic();
  if (!state.queue){ toast('Start a show first, then pick a speaker.'); return; }
  if (audio.webkitShowPlaybackTargetPicker){ if (audio.routed) swapAudio(false); try { audio.webkitShowPlaybackTargetPicker(); } catch { speakerHelp(); } return; }   // AirPlay
  if (castReady){ cast.framework.CastContext.getInstance().requestSession().catch(() => {}); return; }   // Chrome: Cast
  if (audio.remote){ if (audio.routed) swapAudio(false); audio.remote.prompt().catch(err => { if (err && err.name !== 'NotAllowedError') speakerHelp(); }); return; }
  speakerHelp();
}
// Google Cast (Chrome on desktop and Android): the speaker streams the song itself; the app becomes the remote
let castReady = false, remotePlayer = null, remoteCtl = null;
function castSession(){ try { return cast.framework.CastContext.getInstance().getCurrentSession(); } catch { return null; } }
function castLoad(i, t = 0){
  const ses = castSession(), q = state.queue; if (!ses || !q) return;
  const tr = q.tracks[i], mi = new chrome.cast.media.MediaInfo(tr.url, 'audio/mpeg');
  const md = new chrome.cast.media.MusicTrackMediaMetadata(); md.title = tr.title; md.artist = 'Grateful Dead';
  md.albumName = `${fmtNum(q.show.date)}, ${q.show.venue}`; mi.metadata = md;
  const rq = new chrome.cast.media.LoadRequest(mi); rq.currentTime = t; rq.autoplay = true;
  ses.loadMedia(rq).catch(() => toast('That song didn’t load on your speaker.'));
}
function castStart(){
  if (state.casting) return;
  state.casting = true; $('#castBtn').classList.add('on');
  const t = audio.currentTime; audio.pause();
  if (state.queue) castLoad(state.queue.index, t);
  toast('Playing on your speaker'); syncTwin();
}
function castStop(){
  if (!state.casting) return;
  const t = remotePlayer ? remotePlayer.currentTime : 0;
  state.casting = false; $('#castBtn').classList.remove('on');
  if (state.queue && t){ try { audio.currentTime = t; } catch {} }
  toast('Back to this device'); syncPlay(); syncTwin();
}
function castProgress(){
  if (!state.casting || !remotePlayer) return;
  const c = remotePlayer.currentTime, d = remotePlayer.duration || 0, pr = d ? c / d : 0;
  SEEKS.forEach(([sel, cur, dur]) => { const el = $(sel); $(dur).textContent = clock(d); if (dragging === el) return; $(cur).textContent = clock(c); el.value = pr * 1000; el.style.setProperty('--p', pr * 100 + '%'); });
}
if (window.chrome && !IOS && location.protocol === 'https:'){
  window.__onGCastApiAvailable = ok => {
    if (!ok) return;
    try {
      cast.framework.CastContext.getInstance().setOptions({ receiverApplicationId: chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID, autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED });
      remotePlayer = new cast.framework.RemotePlayer(); remoteCtl = new cast.framework.RemotePlayerController(remotePlayer);
      const E = cast.framework.RemotePlayerEventType;
      remoteCtl.addEventListener(E.IS_CONNECTED_CHANGED, () => remotePlayer.isConnected ? castStart() : castStop());
      remoteCtl.addEventListener(E.IS_PAUSED_CHANGED, () => { syncPlay(); syncTwin(); });
      remoteCtl.addEventListener(E.CURRENT_TIME_CHANGED, castProgress);
      remoteCtl.addEventListener(E.PLAYER_STATE_CHANGED, () => {
        const ms = castSession() && castSession().getMediaSession();
        if (state.casting && remotePlayer.playerState === 'IDLE' && ms && ms.idleReason === 'FINISHED') onEnded();
      });
      castReady = true;
    } catch {}
  };
  const sc = document.createElement('script'); sc.async = true;
  sc.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1'; document.head.appendChild(sc);
}
// While a speaker plays the music, a silent copy plays in the page so Trip out can still follow it
const twin = { el: null, an: null };
function remoteTime(){ return state.casting && remotePlayer ? remotePlayer.currentTime : audio.currentTime; }
function remotePlaying(){ return state.casting && remotePlayer ? !remotePlayer.isPaused : !audio.paused; }
function syncTwin(){
  const need = !IOS && tripIsOpen() && !pulseOk() && (state.remote || state.casting) && state.queue && corsMode;
  if (!need){ if (twin.el && !twin.el.paused) twin.el.pause(); return; }
  if (!ensureCtx()) return;
  if (!twin.el){
    twin.el = new Audio(); twin.el.crossOrigin = 'anonymous'; twin.el.preload = 'auto';
    const src = ctx.createMediaElementSource(twin.el); twin.an = ctx.createAnalyser(); twin.an.fftSize = 2048; twin.an.smoothingTimeConstant = .8;
    const mute = ctx.createGain(); mute.gain.value = 0; src.connect(twin.an); twin.an.connect(mute); mute.connect(ctx.destination);
  }
  const url = state.queue.tracks[state.queue.index].url;
  if (twin.el.src !== url) twin.el.src = url;
  if (Math.abs(twin.el.currentTime - remoteTime()) > .35){ try { twin.el.currentTime = remoteTime(); } catch {} }
  if (remotePlaying()){ if (twin.el.paused) twin.el.play().catch(() => {}); } else if (!twin.el.paused) twin.el.pause();
  if (ctx.state === 'suspended') ctx.resume();
}
setInterval(syncTwin, 1500);
// Which analyser is listening right now: the page's own sound, or the silent copy while a speaker plays
function getAn(){
  if (graph && audio.routed && !audio.paused && !state.remote && !state.casting) return graph.an;
  if (twin.el && twin.an && !twin.el.paused) return twin.an;
  return null;
}
function ensureCtx(){
  if (graph) return true;
  try {
    if (IOS) try { navigator.audioSession.type = 'playback'; } catch {}
    ctx = new (window.AudioContext || window.webkitAudioContext)(IOS ? { latencyHint: 'playback' } : {});   // bigger buffers on iPhones: steadier sound matters more than quick response
    const filters = BANDS.map(b => { const f = ctx.createBiquadFilter(); f.type = b.t; f.frequency.value = b.f; f.Q.value = 1.1; return f; });
    const pre = ctx.createGain();
    const an = ctx.createAnalyser(); an.fftSize = 2048; an.smoothingTimeConstant = 0.82;
    for (let i = 0; i < filters.length - 1; i++) filters[i].connect(filters[i + 1]);
    filters[filters.length - 1].connect(pre); pre.connect(an);
    an.connect(ctx.destination);
    graph = { filters, pre, an, input: filters[0] };
    applyEq();
    return true;
  } catch (e) { console.warn('EQ unavailable', e); eqAvailable = false; renderEqNote(); return false; }
}
function routeElement(el){
  if (!graph || el.routed || el.crossOrigin !== 'anonymous') return false;
  try {
    ctx.createMediaElementSource(el).connect(graph.input); el.routed = true;
    const v = eq.on ? eq.gains : eq.gains.map(() => 0), t = ctx.currentTime, g = graph.pre.gain;   // already set as it should sound, with a 12 ms fade so it doesn't click
    graph.filters.forEach((f, i) => { f.gain.cancelScheduledValues(t); f.gain.setValueAtTime(v[i], t); });
    g.cancelScheduledValues(t); g.setValueAtTime(0, t); g.linearRampToValueAtTime(Math.pow(10, -eqPeak(v) / 20), t + .012);
    return true;
  } catch (e) { return false; }
}
// Swap the playing element (to add or drop the EQ path) without losing your place.
function swapAudio(routed){
  const url = audio.getAttribute('src') ? audio.src : '', t = audio.currentTime, playing = !audio.paused;
  const old = audio; audio = (!routed && backup) || createAudio(routed || (IOS && corsMode)); if (!routed) backup = null;
  if (routed) routeElement(audio);
  old.pause(); old.removeAttribute('src'); old.load();
  if (!routed) eqShut();
  if (url){
    audio.src = url;
    if (t > 0){
      const el = audio, go = () => { if (el === audio && el.src === url && el.currentTime < t - 1) try { el.currentTime = t; } catch {} };
      el.addEventListener('loadedmetadata', go, { once: true }); el.addEventListener('playing', go, { once: true });   // the second is for a jump that came too early
    }
    if (playing) audio.play().catch(() => syncPlay());
  }
}
// Flat, mid-song: start a plain player silently, line it up with the one going through the EQ, then trade places
let leaving = false;
// iPhones: once nothing plays through the EQ, shut its engine down completely, so it can't disturb the plain player
function eqShut(){
  if (!IOS || !ctx || audio.routed || leaving) return;
  const old = ctx; ctx = graph = eqProbe = null; eqSeen = null; try { old.close(); } catch {}
  try { navigator.audioSession.type = 'auto'; } catch {}
}
function leaveEq(){
  if (leaving || !graph) return;
  leaving = true;
  const old = audio, url = old.src, el = backup || createAudio(true), t0 = performance.now(); backup = null;
  let lead = .25, tries = 0, seen = 0, ok = 0;
  const drop = e => { e.pause(); e.removeAttribute('src'); e.load(); };
  const stop = () => { clearInterval(timer); leaving = false; drop(el); };   // the music stays where it is; the next pause or tap tries again
  el.muted = true; el.src = url;
  el.addEventListener('loadedmetadata', () => { try { el.currentTime = old.currentTime + lead; } catch {} }, { once: true });
  const timer = setInterval(() => {
    if (audio !== old || old.src !== url || old.paused || wantRouted() || performance.now() - t0 > 15000) return stop();
    if (el.paused || el.seeking || old.seeking || el.readyState < 3 || el.currentTime === seen){ ok = 0; seen = el.currentTime; return; }
    seen = el.currentTime; if (++ok < 4) return;   // let it settle before measuring
    const off = el.currentTime - old.currentTime;
    if (Math.abs(off) > .03 && tries++ < 5){ lead = Math.max(0, Math.min(3, lead - off)); ok = 0; el.currentTime = old.currentTime + lead; return; }
    clearInterval(timer); el.muted = false;
    setTimeout(() => {
      if (audio !== old || old.src !== url || old.paused || el.paused || wantRouted()) return stop();
      const t = ctx.currentTime, g = graph.pre.gain; g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + .02);
      audio = el; pendingUnroute = pendingSwap = leaving = false; syncPlay(); onTime();
      setTimeout(() => { drop(old); eqShut(); }, 60);
    }, 30);
  }, 60);
  el.play().catch(() => { if (leaving && audio === old) stop(); });
}
function ensureGraph(){
  const canSwap = tapped();
  if (!wantRouted()){
    if (audio.routed){
      if (!audio.paused && !state.remote && !state.casting){ pendingUnroute = true; if (IOS){ if (canSwap) leaveEq(); else pendingSwap = true; } }
      else if (canSwap) swapAudio(false); else pendingSwap = true;
    }
    if (ctx && ctx.state === 'suspended' && audio.routed) ctx.resume();
    if (!audio.routed) eqShut();
    return;
  }
  pendingUnroute = false;
  if (IOS && !audio.routed){   // the switch needs a tap; load() during it lets the standby player start by itself later
    if (!canSwap){ pendingSwap = true; return; }
    if (!backup){ backup = createAudio(true); backup.load(); }
    eqSeen = null;
  }
  if (!ensureCtx()) return;
  if (ctx.state !== 'running'){
    const up = ctx.resume(), mine = ctx;
    if (IOS && !audio.routed && !audio.paused && audio.crossOrigin === 'anonymous'){   // let the EQ warm up first; the music keeps playing as it was until then
      Promise.resolve(up).then(() => { if (ctx === mine && ctx.state === 'running' && !audio.routed && wantRouted()) routeElement(audio); }).catch(() => {}); return;
    }
  }
  if (!audio.routed){ if (audio.crossOrigin === 'anonymous') routeElement(audio); else if (canSwap) swapAudio(true); }
}
['click', 'touchend'].forEach(ev => document.addEventListener(ev, () => { if (pendingSwap){ pendingSwap = false; if (state.queue) ensureGraph(); } }, { capture: true, passive: true }));
let eqSeen = null;
function eqFallBack(why){
  eqRest = true; eqFails++; eqSeen = null;
  swapAudio(false);
    renderEqNote(); toast('The EQ didn’t get along with this speaker or car, so the music is playing without it.');
  if (typeof track === 'function') track('eq_fallback', { reason: why });
}
function eqWatch(){
  if (!IOS || !graph || !audio.routed || audio.paused || audio.seeking || audio.readyState < 3){ eqSeen = null; return; }
  const now = performance.now(), ct = audio.currentTime, w = eqSeen;
  if (!w || ct < w.ct || now - w.last > 6000 || audio.src !== w.src){ eqSeen = { t: now, ct, last: now, src: audio.src, stop: 0, mute: 0, warp: 0 }; return; }
  w.last = now;
  if (ctx.state !== 'running'){ ctx.resume(); if (++w.stop >= 3) return eqFallBack('stopped'); return; }
  w.stop = 0;
  // speed: 1% off is about a sixth of a semitone, roughly where a listener starts to notice. Two 20-second checks in a row, off the same way, so a brief stall doesn't count
  const f = w.fine || (w.fine = { t: now, ct, off: 0 });
  if (now - f.t >= 20000){
    const off = (ct - f.ct) / ((now - f.t) / 1000) - 1; f.t = now; f.ct = ct;
    if (Math.abs(off) > .01 && f.off * off > 0) return eqFallBack('speed');
    f.off = Math.abs(off) > .01 ? off : 0;
  }
  const buf = eqWatch.buf || (eqWatch.buf = new Float32Array(2048)); graph.an.getFloatTimeDomainData(buf);
  w.mute = buf.some(x => x !== 0) ? 0 : w.mute + 1;
  if (w.mute >= 6) return eqFallBack('silent');   // a real tape always has some hiss
  if (now - w.t >= 4000){
    const pace = (ct - w.ct) / ((now - w.t) / 1000); w.t = now; w.ct = ct;
    w.warp = Math.abs(pace - 1) > .05 ? w.warp + 1 : 0;
    if (w.warp >= 2) return eqFallBack('speed');
  }
}
if (IOS) setInterval(eqWatch, 1000);
function applyEq(){
  if (!graph) return;
  const g = eq.on ? eq.gains : eq.gains.map(() => 0);
  const t = ctx.currentTime;
  graph.filters.forEach((f, i) => f.gain.setTargetAtTime(g[i], t, 0.03));
  // turn the level down by exactly as much as the loudest boosted spot is raised, so boosts can't distort
  graph.pre.gain.setTargetAtTime(Math.pow(10, -eqPeak(g) / 20), t, 0.03);
}
let eqProbe = null;
function eqPeak(g){   // highest point of the whole curve, in dB: neighboring bands add together
  if (!g.some(x => x > 0)) return 0;
  const N = 160;
  if (!eqProbe) eqProbe = { fs: BANDS.map(b => { const f = ctx.createBiquadFilter(); f.type = b.t; f.frequency.value = b.f; f.Q.value = 1.1; return f; }),
    hz: Float32Array.from({ length: N }, (_, i) => 20 * Math.pow(900, i / (N - 1))), mag: new Float32Array(N), ph: new Float32Array(N) };
  const sum = new Float32Array(N).fill(1);
  eqProbe.fs.forEach((f, i) => { f.gain.value = g[i]; f.getFrequencyResponse(eqProbe.hz, eqProbe.mag, eqProbe.ph); for (let k = 0; k < N; k++) sum[k] *= eqProbe.mag[k]; });
  const db = 20 * Math.log10(Math.max(...sum));
  return Number.isFinite(db) ? Math.max(0, db) : g.reduce((a, x) => a + Math.max(0, x), 0);
}
async function onAudioError(e){
  if (e.target !== audio || !state.queue || !audio.getAttribute('src')) return;
  const tr = state.queue.tracks[state.queue.index];
  if (tr && tr.alt && tr.url !== tr.alt){ tr.url = tr.alt; audio.src = tr.alt; audio.play().catch(() => syncPlay()); return; }
  const url = audio.src;
  if (corsMode){
    // Check whether this is a cross-origin block (then retry without the EQ) or a genuinely missing file.
    let corsOk = false;
    try { const r = await fetch(url, { method: 'HEAD', mode: 'cors' }); corsOk = r.ok; } catch {}
    if (!corsOk){
      corsMode = false; eqAvailable = false;
      const old = audio; audio = createAudio(false);
      old.removeAttribute('src'); old.load();
      audio.src = url; audio.play().catch(() => syncPlay());
      renderEqNote();
      toast('Playing without the equalizer: this browser blocked audio processing for archive.org streams.');
      return;
    }
  }
  errCount++;
  const q = state.queue;
  setLoading(false);
  if (errCount < 3 && q.index < q.tracks.length - 1){ toast("That track didn't load. Skipping ahead."); loadTrack(q.index + 1); }
  else { toast("Playback stopped: archive.org didn't return this track. Try another recording of the show."); syncPlay(); }
}

function playFrom(i){
  const m = state.meta; if (!m || !m.tracks.length) return;
  state.queue = { id: m.id, tracks: m.tracks, show: state.current, index: i };
  loadTrack(i);
}
// The next track loads quietly in a spare player, then takes over the moment the current one ends.
let spare = null;
function bufferNext(){
  const q = state.queue; if (!q || IOS || state.remote) return;
  const n = q.tracks[q.index + 1];
  if (!n){ if (spare){ spare.el.removeAttribute('src'); spare = null; } return; }
  if (spare && spare.url === n.url) return;
  const el = createAudio(wantRouted());
  el.preload = 'auto'; el.muted = false; el.src = n.url; el.load();
  spare = { url: n.url, el };
}
// When a show opens and nothing is playing, start loading its first track so Play is instant
function primeFirst(m){
  if (state.queue || !m.tracks.length) return;
  const i = state.song ? Math.max(0, matchIndex(m)) : 0;
  audio.preload = mq.matches ? 'metadata' : 'auto';   // on a phone, only look at the start of the file until Play is pressed
  if (audio.src !== m.tracks[i].url){ audio.src = m.tracks[i].url; audio.load(); }
}
let loadingT = 0;
function setLoading(on){ clearTimeout(loadingT); if (on) loadingT = setTimeout(() => document.body.classList.add('loading'), 350); else document.body.classList.remove('loading'); }
// the playing bars appear next to a song only once its music is actually coming out
function markPlayingRow(){
  document.querySelectorAll('.trk.playing .n').forEach(n => { if (!n.querySelector('.eqbars')) n.innerHTML = '<span class="eqbars" aria-hidden="true"><i></i><i></i><i></i></span>'; });
}
function loadTrack(i){
  const q = state.queue; if (!q || i < 0 || i >= q.tracks.length) return;
  q.index = i;
  if (pendingUnroute && tapped()){   // switch players between songs, where nobody hears it. iPhones only let a new player start after a tap
    pendingUnroute = false;
    if (audio.routed && !wantRouted()){ const old = audio; audio = backup || createAudio(IOS && corsMode); backup = null; old.pause(); old.removeAttribute('src'); old.load(); eqShut(); }
  }
  if (state.casting){ castLoad(i, 0); q.buffered = true; updateNowPlaying(); syncTwin(); ['#play', '#seek', '#back15', '#fwd15'].forEach(s => $(s).disabled = false); if (state.meta && state.meta.id === q.id && state.tab === 'setlist') renderDetail(); return; }
  ensureGraph();
  const url = q.tracks[i].url;
  if (!IOS && !state.remote && spare && spare.url === url && (spare.el.crossOrigin === 'anonymous') === wantRouted()){
    const old = audio; audio = spare.el; spare = null;
    audio.volume = volume;
    if (wantRouted()) routeElement(audio);
    old.pause(); old.removeAttribute('src'); old.load();
    audio.currentTime = 0;
  } else if (audio.src !== url) audio.src = url;
  else { try { audio.currentTime = 0; } catch {} }
  audio.play().catch(() => syncPlay());
  q.buffered = false; state.started = false; setLoading(true);
  if (q.histFor !== keyOf(q.show)){ q.histFor = keyOf(q.show); addHistory(q); }
  store.set('resume', { g: gmin(q.show), id: q.id, index: i, t: 0 });
  if (i > 0 && q.tracks[i - 1].segue && tripIsOpen()) segueShift();
  ['#play', '#seek', '#back15', '#fwd15'].forEach(s => $(s).disabled = false);
  updateNowPlaying();
  if (state.meta && state.meta.id === q.id && state.tab === 'setlist') renderDetail();
}
function togglePlay(){
  if (!state.queue){ if (state.meta) playFrom(0); return; }
  if (state.casting && remoteCtl){ remoteCtl.playOrPause(); return; }
  if (eqRest && audio.paused && eqFails < 2){ eqRest = false; renderEqNote(); }
  ensureGraph();
  if (audio.paused) audio.play().catch(() => syncPlay()); else audio.pause();
}
function skip(sec){ if (!state.queue) return;
  if (state.casting && remotePlayer){ remotePlayer.currentTime = Math.max(0, remotePlayer.currentTime + sec); remoteCtl.seek(); haptic(); return; } audio.currentTime = Math.max(0, Math.min((audio.duration || 0) - .5, audio.currentTime + sec)); haptic(); }
function next(){ const q = state.queue; if (q && q.index < q.tracks.length - 1) loadTrack(q.index + 1); }
function prev(){ const q = state.queue; if (!q) return;
  if (state.casting && remotePlayer){ if (remotePlayer.currentTime > 4 || q.index === 0){ remotePlayer.currentTime = 0; remoteCtl.seek(); } else loadTrack(q.index - 1); return; }
  if (audio.currentTime > 4 || q.index === 0) audio.currentTime = 0; else loadTrack(q.index - 1); }

function onEnded(){
  const q = state.queue; if (!q) return;
  if (q.index < q.tracks.length - 1) loadTrack(q.index + 1); else continueToNextShow();
}
// Keep the music going: the next show in your list, or in a song search, the next show's version of that song.
async function continueToNextShow(){
  const q = state.queue; if (!q) return;
  if (!store.get('autonext', true)){ syncPlay(); return; }
  const list = state.shows.length ? visible() : [];
  const i = list.findIndex(g => keyOf(g) === keyOf(q.show));
  const g = i >= 0 ? list[i + 1] : list.find(x => x.date > q.show.date);
  if (!g){ toast('That was the last show in this list.'); return; }
  try {
    const id = g.sources[0].identifier;
    let m = metaCache.get(id);
    if (!m) m = await fetchMeta(id);
    if (!m.tracks.length) throw new Error('no audio');
    state.queue = { id, tracks: m.tracks, show: g, index: 0 };
    toast(`Up next: ${fmtNum(g.date)}, ${g.venue}`);
    loadTrack(0);
  } catch (e) { toast("The next show didn't load from archive.org."); }
}
const PLAY = '<path d="M8 5v14l11-7z"/>', PAUSE = '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>';
function syncPlay(){
  const p = state.casting && remotePlayer ? !remotePlayer.isPaused : !audio.paused;
  document.body.classList.toggle('playing', p);
  if (!p) document.querySelectorAll('.trk.playing .n').forEach(n => { if (n.querySelector('.eqbars')) n.textContent = +n.closest('.trk').dataset.i + 1; });
  else if (state.started || state.casting) markPlayingRow();
  const pi = $('#playIcon'); if (pi.dataset.on !== String(p)){ pi.dataset.on = p; pi.innerHTML = p ? PAUSE : PLAY; }
  $('#play').setAttribute('aria-label', p ? 'Pause' : 'Play');
  document.querySelectorAll('.trk.playing').forEach(b => b.classList.toggle('paused', !p));
  if ('mediaSession' in navigator && !state.closing) navigator.mediaSession.playbackState = p ? 'playing' : 'paused';
  if (p && !$('#eqFull').hidden) drawSpectrum();
}
// Cover art for the lock screen and CarPlay, drawn per show
const artCache = new Map();
/* ---------- your color: two sliders recolor the whole app ----------
   Everything is worked out from the background in OKLCH, where the same numbers look equally bright in every color, so text stays readable. */
const ART = { a: '#2f5f80', b: '#132433', c: '#060c12', ring: '169,216,245', ink: '#fdf5ec', soft: '#90a8b8', name: '#a9d8f5' };
let tint = store.get('tint', null); if (tint && !(tint.v && tint.art)) tint = null;
function hueRGB(L, C, H){   // to 0-255 red, green, blue, easing off the strength until a screen can show it
  for (;; C -= .004){
    const a = C * Math.cos(H * Math.PI / 180), b = C * Math.sin(H * Math.PI / 180);
    const l = (L + .3963377774 * a + .2158037573 * b) ** 3, m = (L - .1055613458 * a - .0638541728 * b) ** 3, n = (L - .0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [4.0767416621 * l - 3.3077115913 * m + .2309699292 * n, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * n, -.0041960863 * l - .7034186147 * m + 1.707614701 * n];
    if (C <= 0 || rgb.every(v => v > -.0005 && v < 1.0005)) return rgb.map(v => { v = Math.min(1, Math.max(0, v)); return Math.round(255 * (v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055)); });
  }
}
// Color slider: plum, purple, blue, teal, green, and nothing warmer. [place on the slider, hue, strength]
const HUES = [[0, 345, .072], [.1, 318, .088], [.22, 300, .108], [.33, 284, .112], [.43, 270, .104], [.52, 262, .092], [.6, 246, .068], [.68, 236, .066], [.77, 215, .055], [.85, 195, .047], [.93, 168, .058], [1, 149, .067]];
const PALETTE = 5;   // goes up when the colors change, so saved picks can be matched to the new ones
// p is the place on the color slider; s is the shade, from 0 (all but black) to 1 (deep and rich)
function hueAt(p, s){
  let k = HUES.findIndex(x => x[0] >= p); if (k < 1) k = 1;
  const m = HUES[k - 1], n = HUES[k], f = Math.min(1, Math.max(0, (p - m[0]) / (n[0] - m[0]))), mix = q => m[q] + (n[q] - m[q]) * f;
  return [.095 + .205 * s, mix(2) * (.35 + .85 * s), mix(1)];
}
const hueHex = rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
function hueNear(css){   // the spot on the two sliders closest to a color
  const [r, g, b] = [1, 3, 5].map(i => { const v = parseInt(css.slice(i, i + 2), 16) / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b), m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b), n = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  const w = [.2104542553 * l + .793617785 * m - .0040720468 * n, 1.9779984951 * l - 2.428592205 * m + .4505937099 * n, .0259040371 * l + .7827717662 * m - .808675766 * n];
  let best = [0, 0], bd = 9;
  for (let i = 0; i <= 100; i++) for (let k = 0; k <= 40; k++){ const [L, C, H] = hueAt(i / 100, k / 40), d = Math.hypot(L - w[0], C * Math.cos(H * Math.PI / 180) - w[1], C * Math.sin(H * Math.PI / 180) - w[2]); if (d < bd){ bd = d; best = [i / 100, k / 40]; } }
  return best;
}
const HUE0 = hueNear('#0b1620');
function makeTint([p, s]){
  // ink, the main text, is white with a hint of the opposite color
  const [L, C, H] = hueAt(p, s), t = (l, k, d = 0) => hueRGB(l, k, H + d).join(','), x = (l, k, d = 0) => hueHex(hueRGB(l, k, H + d));
  const bg = x(L, C), ink = x(.972, .017, 180), c1 = x(.95, .025), c2 = x(.85, Math.min(.115, .025 + C)), c3 = x(.75, Math.min(.145, .03 + C * 1.4), 20), muted = x(.77, Math.min(.04, C * .7));
  const hi = t(.84, Math.min(.1, .015 + C)), g1 = x(L + .055, C * 1.25), g2 = x(L * .62, C * .7);
  return { p, s, pal: PALETTE, bg, v: { '--bg': bg, '--bg3': t(L, C), '--surface-solid': x(L + .055, C * 1.1), '--ink': ink, '--muted': muted, '--accent': c2, '--accent-ink': x(.2, .03),
      '--c1': c1, '--c2': c2, '--c3': c3, '--c4': c3, '--t-hi': hi, '--t-mid': t(.64, Math.min(.18, C * 2.2)), '--t-lo': t(.48, C * 1.5), '--t-deep': t(L + .05, C * 1.1), '--t-ink': t(.42, C),
      '--g1': g1, '--g2': g2, '--wm1': c1, '--wm2': c1, '--wm3': c2, '--wm4': c3, '--wm5': c3 },
    art: { a: x(.5, Math.min(.15, C * 1.8)), b: g1, c: g2, ring: hi, ink, soft: muted, name: c2 } };
}
function applyTint(at){   // null goes back to the original
  const r = document.documentElement.style;
  if (tint) for (const k in tint.v) r.removeProperty(k);
  tint = at ? makeTint(at) : null;
  if (tint) for (const k in tint.v) r.setProperty(k, tint.v[k]);
  clockStrip(false); artCache.clear(); hueUI();
}
const hueShow = p => { const [, C, H] = hueAt(p, 1); return hueHex(hueRGB(.45, C * 1.75, H)); };   // brighter than the page, so the hue is easy to recognise
function hueUI(){
  const [p, s] = tint ? [tint.p, tint.s] : HUE0, a = $('#setHue'), b = $('#setShade'), at = k => hueHex(hueRGB(...hueAt(p, k)));
  $('#hueReset').hidden = !tint; a.value = Math.round(p * 1000); b.value = Math.round(s * 100);
  a.style.setProperty('--spot', hueShow(p)); b.style.setProperty('--spot', at(s));
  b.style.setProperty('--track', `linear-gradient(90deg,${[0, .25, .5, .75, 1].map(at)})`);
}
if (tint && tint.pal !== PALETTE){ applyTint(/^#[0-9a-f]{6}$/.test(tint.bg) ? hueNear(tint.bg) : null); store.set('tint', tint); }   // picked on an earlier slider
{ let wait = 0; const now = () => applyTint([$('#setHue').value / 1000, $('#setShade').value / 100]);
  $('#setHue').style.setProperty('--track', `linear-gradient(90deg,${Array.from({ length: 41 }, (_, i) => hueShow(i / 40))})`);
  ['#setHue', '#setShade'].forEach(id => {
    $(id).addEventListener('input', () => { cancelAnimationFrame(wait); wait = requestAnimationFrame(now); });
    $(id).addEventListener('change', () => { cancelAnimationFrame(wait); now(); store.set('tint', tint); updateNowPlaying(); haptic(); }); });
  $('#hueReset').onclick = () => { applyTint(null); store.set('tint', null); updateNowPlaying(); haptic(); }; }
function coverArt(g){
  if (artCache.has(g.date)) return artCache.get(g.date);
  const c = document.createElement('canvas'); c.width = c.height = 512; const x = c.getContext('2d');
  const gr = x.createLinearGradient(0, 0, 512, 512); const A = tint ? tint.art : ART; gr.addColorStop(0, A.a); gr.addColorStop(.55, A.b); gr.addColorStop(1, A.c);
  x.fillStyle = gr; x.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 10; i++){ x.strokeStyle = `rgba(${A.ring},${.04 + i * .014})`; x.lineWidth = 2; x.beginPath(); x.arc(420, 96, 30 + i * 34, 0, Math.PI * 2); x.stroke(); }
  const p = parts(g.date), label = validDate(g.date) ? `${p.m}.${p.d}.${String(p.y).slice(2)}` : String(p.y);
  let fs = 150; x.font = `850 ${fs}px "Schibsted Grotesk", system-ui, sans-serif`;
  while (x.measureText(label).width > 440 && fs > 60){ fs -= 6; x.font = `850 ${fs}px "Schibsted Grotesk", system-ui, sans-serif`; }
  x.fillStyle = A.ink; x.fillText(label, 36, 320);
  x.font = '650 30px "Schibsted Grotesk", system-ui, sans-serif'; x.fillStyle = A.ink;
  const words = g.venue.split(' '); let line = '', y = 372, lines = 0;
  for (const w of words){ const tl = line ? line + ' ' + w : w; if (x.measureText(tl).width > 440 && line){ x.fillText(line, 36, y); y += 36; line = w; if (++lines === 2) break; } else line = tl; }
  if (lines < 2) x.fillText(line, 36, y);
  x.font = '500 22px "Schibsted Grotesk", system-ui, sans-serif'; x.fillStyle = A.soft; x.fillText(g.coverage || '', 36, y + 34);
  x.font = '900 30px "Unbounded", "Schibsted Grotesk", sans-serif'; x.fillStyle = A.name; x.fillText('deadjams', 36, 478);
  const url = c.toDataURL('image/png'); artCache.set(g.date, url); return url;
}
let posT = 0;
function onTime(){
  const q = state.queue;
  if (q && !q.buffered && audio.currentTime > 4){ q.buffered = true; bufferNext(); }
  if (q){
    if (performance.now() - (q.savedAt || 0) > 5000){ q.savedAt = performance.now(); store.set('resume', { g: gmin(q.show), id: q.id, index: q.index, t: audio.currentTime }); }
  }
  if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && isFinite(audio.duration) && audio.duration > 0 && performance.now() - posT > 1000){
    posT = performance.now();
    try { navigator.mediaSession.setPositionState({ duration: audio.duration, playbackRate: 1, position: Math.min(audio.currentTime, audio.duration) }); } catch {}
  }
  const d = audio.duration, c = audio.currentTime;
  const total = isFinite(d) && d > 0 ? d : (state.queue ? state.queue.tracks[state.queue.index].len : 0);
  const p = total ? Math.min(1, c / total) : 0;
  SEEKS.forEach(([sel, cur, dur]) => {
    const el = $(sel);
    $(dur).textContent = clock(total);
    if (dragging === el) return;
    $(cur).textContent = clock(c);
    el.value = p * 1000; el.style.setProperty('--p', p * 100 + '%');
  });
}
function updateNowPlaying(){
  const q = state.queue; if (!q) return;
  const t = q.tracks[q.index], g = q.show;
  const nt = $('#npTitle'), nd = $('#npSub'); nt.disabled = nd.disabled = false;
  nt.textContent = t.title; nt.setAttribute('aria-label', `${t.title}. Go to this song in the set list`);
  nd.textContent = fmtNum(g.date); nd.setAttribute('aria-label', `${fmtNum(g.date)}. Go to the top of this show`);
  document.body.classList.remove('idle'); measurePlayer();
  $('#prev').disabled = false;
  $('#next').disabled = q.index >= q.tracks.length - 1;
  syncTrip();
  // phones keep the plain name: Add to Home Screen copies the title
  if (!matchMedia('(pointer: coarse)').matches) document.title = `${t.title} — ${fmtNum(g.date)} | deadjams`;
  if ('mediaSession' in navigator){
    const nx = q.tracks[q.index + 1];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `${q.index + 1}. ${t.title}`,
      artist: `Grateful Dead, ${fmtNum(g.date)}`,
      album: nx ? `Next: ${q.index + 2}. ${nx.title}` : `Last song of ${g.venue}`,
      artwork: [{ src: coverArt(g), sizes: '512x512', type: 'image/png' }] });
  }
}
if ('mediaSession' in navigator){
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => audio.play());
  ms.setActionHandler('pause', () => audio.pause());
  ms.setActionHandler('nexttrack', () => { const q = state.queue; if (q && q.index >= q.tracks.length - 1) continueToNextShow(); else next(); });
  ms.setActionHandler('previoustrack', prev);
  try { ms.setActionHandler('seekto', d => { audio.currentTime = d.seekTime; }); } catch {}
}

/* player controls */
$('#play').onclick = () => { togglePlay(); haptic(); };
$('#back15').onclick = () => skip(-15); $('#fwd15').onclick = () => skip(15);
$('#next').onclick = () => { next(); haptic(); };
$('#prev').onclick = () => { prev(); haptic(); };
SEEKS.forEach(([sel, cur]) => {
  const el = $(sel);
  el.addEventListener('input', () => {
    dragging = el; el.style.setProperty('--p', el.value / 10 + '%');
    if (isFinite(audio.duration)) $(cur).textContent = clock(el.value / 1000 * audio.duration);
  });
  el.addEventListener('change', () => {
    if (state.casting && remotePlayer){ remotePlayer.currentTime = el.value / 1000 * (remotePlayer.duration || 0); remoteCtl.seek(); }
    else if (isFinite(audio.duration)) audio.currentTime = el.value / 1000 * audio.duration;
    dragging = null;
  });
});
const vol = $('#vol');
function setVol(v){ volume = v; audio.volume = v; vol.value = v * 100; vol.style.setProperty('--p', v * 100 + '%'); store.set('vol', v); }
vol.addEventListener('input', () => { setVol(vol.value / 100); if (volume > 0) lastVol = volume; });
$('#mute').onclick = () => setVol(volume > 0 ? 0 : lastVol || 0.9);
setVol(volume);
// the icon people know from their own device: AirPlay on Apple, Cast everywhere else
if (IOS || window.WebKitPlaybackTargetAvailabilityEvent) document.documentElement.classList.add('airplay');
$('#castBtn').onclick = openSpeakers;
$('#npTitle').onclick = () => goToPlayingShow();
$('#npSub').onclick = () => goToPlayingShow(true);
// Back to the show that's playing, gliding to the song itself, or to the top of the show
function goToPlayingShow(top){
  const q = state.queue; if (!q) return;
  const toSong = () => { slim.hold = performance.now() + 1100; const row = $('#detail .trk.playing'); if (row) row.scrollIntoView({ block: 'center', behavior: reduceMotion ? 'auto' : 'smooth' }); };
  if (state.current === q.show && state.sourceId === q.id && state.meta && document.body.classList.contains('viewing')){
    if (top){ slim.hold = performance.now() + 1100; setY(0, !reduceMotion); return; }
    if (state.tab !== 'setlist'){ state.tab = 'setlist'; renderDetail(); }
    toSong(); return;
  }
  const opened = openShow(q.show, q.id);
  if (opened && !top) opened.then(() => setTimeout(() => { if (state.sourceId === q.id && state.tab === 'setlist' && document.body.classList.contains('viewing')) toSong(); }, 180));   // a beat to see where you are first
}
(() => { // swipe sideways on the song title to change songs
  let x0 = null, sy = null;
  const t = $('#np');
  t.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  t.addEventListener('touchend', e => {
    if (x0 == null || !state.queue) return; const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - sy; x0 = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5){ dx < 0 ? next() : prev(); haptic(); }
  }, { passive: true });
})();

/* EQ UI */
function buildEq(){
  $('#presets').innerHTML = Object.keys(PRESETS).map(p => `<button class="chip" data-p="${p}" aria-pressed="${eq.preset === p}">${p}</button>`).join('');
  $('#bands').innerHTML = BANDS.map((b, i) => `<label class="band" data-i="${i}"><output></output><span class="fader"><i></i><b></b></span><span class="hz">${b.l}</span>
      <input type="range" min="-12" max="12" step="0.5" value="${eq.gains[i]}" data-i="${i}" aria-label="${b.l} hertz"></label>`).join('');
  eqDraw();
  $('#eqOn').checked = eq.on;
  $('#eqHost2').classList.toggle('off', !eq.on);
  $('#presets').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    eq.preset = b.dataset.p; eq.gains = PRESETS[eq.preset].slice();
    document.querySelectorAll('.band input').forEach((inp, i) => inp.value = eq.gains[i]); eqDraw();
    document.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', c === b));
    eqSwitch(eq.preset !== 'Flat');
  };
  $('#bands').addEventListener('input', e => {
    const inp = e.target.closest('input'); if (!inp) return;
    eq.gains[+inp.dataset.i] = +inp.value; eq.preset = 'Custom'; eqDraw();
    document.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', 'false'));
    if (!eq.on) eqSwitch(true); else saveEq(true);
  });
  $('#bands').addEventListener('change', () => {   // let go with every band at zero: that's Flat, so it's Off. Not while dragging, or it would flick on and off
    if (eq.gains.some(g => g)) return;
    eq.preset = 'Flat'; document.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', c.dataset.p === 'Flat')); eqSwitch(false);
  });
  $('#eqOn').onchange = e => eqSwitch(e.target.checked);
  // drag anywhere in a band's column. The slider underneath keeps working for keyboards and screen readers
  let grab = null;
  const drag = e => {
    const f = grab.querySelector('.fader').getBoundingClientRect(), inp = grab.querySelector('input'), was = +inp.value;
    let v = Math.round(Math.max(-12, Math.min(12, 12 - (e.clientY - f.top) / f.height * 24)) * 2) / 2; if (Math.abs(v) < 1) v = 0;   // settles on zero
    if (v === was) return; inp.value = v; if (!v || Math.abs(v) === 12) haptic(); inp.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const bands = $('#bands');
  bands.addEventListener('pointerdown', e => { const b = e.target.closest('.band'); if (!b || !eqAvailable) return; e.preventDefault(); grab = b; b.classList.add('held'); try { bands.setPointerCapture(e.pointerId); } catch {} drag(e); });
  bands.addEventListener('pointermove', e => { if (grab) drag(e); });
  const drop = () => { if (!grab) return; const b = grab; grab = null; b.classList.remove('held'); b.querySelector('input').dispatchEvent(new Event('change', { bubbles: true })); };
  bands.addEventListener('pointerup', drop); bands.addEventListener('pointercancel', drop);
  bands.addEventListener('click', e => e.preventDefault());
  renderEqNote();
}
function eqDraw(){
  document.querySelectorAll('.band').forEach((b, i) => { const v = eq.gains[i]; b.style.setProperty('--v', v / 12); b.querySelector('output').textContent = v ? (v > 0 ? '+' : '−') + Math.abs(v) : ''; });
}
// Off, and Flat, take the equalizer out of the path completely, right away
function eqSwitch(on){ eq.on = on; $('#eqOn').checked = on; $('#eqHost2').classList.toggle('off', !on); saveEq(true); }
function saveEq(byHand){ if (byHand && IOS){ store.set('eqPhone', true); if (eqRest){ eqRest = false; renderEqNote(); } } store.set('eq', eq); applyEq(); if (state.queue) ensureGraph(); const v = $('#setEqVal'); if (v) v.textContent = !eq.on ? 'Off' : eq.gains.every(g => !g) ? 'Flat' : eq.preset; }
function renderEqNote(){
  if (IOS){
    const row = $('#setEq').closest('.set-group'); row.hidden = !eqPhone; if (!eqPhone) return;
    $('#eqNote').textContent = !eqAvailable ? "This browser won't let the page shape archive.org audio, so the equalizer is off. Playback still works."
      : eqRest ? 'The EQ is resting because the sound broke up on this speaker or car. Change anything here to try again.'
      : 'The EQ rests while AirPlay is connected.';
    document.querySelectorAll('.band input, #eqOn, .chip').forEach(x => x.disabled = !eqAvailable);
    return;
  }
  if (typeof syncTrip === 'function') syncTrip();
  $('#eqNote').textContent = eqAvailable
    ? 'Drag a band to shape the sound. Settings are saved on this device.'
    : "This browser won't let the page process archive.org audio, so the equalizer is off. Playback still works.";
  document.querySelectorAll('.band input, #eqOn, .chip').forEach(i => i.disabled = !eqAvailable);
}
let rafId = 0;
// The meters behind the faders: three to a band, lined up so each fader stands in front of the part of the sound it changes. On iPhones they
// follow the song's map (bass, mids, highs), raised and lowered by the faders, so every preset moves alike and Flat can stay out of the EQ's path.
// Elsewhere they follow the sound itself.
function drawSpectrum(){
  cancelAnimationFrame(rafId);
  const cv = $('#specBig'), c2 = cv.getContext('2d'), cs = getComputedStyle(document.documentElement);
  const cols = ['--c3', '--c2', '--c1'].map(v => cs.getPropertyValue(v).trim() || '#7a9dff'), lf = BANDS.map(b => Math.log(b.f));
  let data = null, now = [], x0 = 0, step = 0, sized = '', last = performance.now();
  const loop = t => {
    if ($('#eqFull').hidden) return;
    rafId = requestAnimationFrame(loop);
    const w = cv.clientWidth, h = cv.clientHeight, dt = Math.min(.1, Math.max(0, (t || last) - last) / 1000); last = t || last;
    if (sized !== w + 'x' + h){ sized = w + 'x' + h; cv.width = w; cv.height = h;   // one dot per point is plenty behind frosted glass
      const r = [...document.querySelectorAll('.band')].map(b => b.getBoundingClientRect()); step = (r[6].left - r[0].left) / 6 / 3; x0 = r[0].left + r[0].width / 2; }
    c2.clearRect(0, 0, w, h);
    const live = getAn(), map = (IOS || !live) && (!audio.paused || state.casting) ? mapBars() : null, an = map ? null : live, from = Math.max(-2, -Math.ceil(x0 / step)), to = Math.min(20, Math.ceil((w - x0) / step));
    if (an){ if (!data || data.length !== an.frequencyBinCount) data = new Uint8Array(an.frequencyBinCount); an.getByteFrequencyData(data); }
    const hz = k => { const p = Math.max(-.6, Math.min(6.4, k / 3)), a = Math.max(0, Math.min(5, Math.floor(p))); return Math.exp(lf[a] + (lf[a + 1] - lf[a]) * (p - a)); };
    const gr = c2.createLinearGradient(0, h, 0, h * .12); cols.forEach((x, i) => gr.addColorStop(i / 2, x)); c2.fillStyle = gr;
    for (let k = from; k <= to; k++){
      let v = 0; const p = Math.max(0, Math.min(1, (k / 3 + .4) / 6.8));
      if (an){ const n = ctx.sampleRate / 2 / data.length, a = Math.max(1, Math.floor(hz(k - .5) / n)), b = Math.max(a + 1, Math.ceil(hz(k + .5) / n)); let m = 0; for (let q = a; q < b; q++) m = Math.max(m, data[q] || 0); v = Math.max(0, Math.min(1, (m / 255 - .3) / .62 + .12 * p)); }
      else if (map){ const q = p * 2, a = Math.min(1, Math.floor(q)), f = q - a, u = f * f * (3 - 2 * f); v = map[a] + (map[a + 1] - map[a]) * u;
        if (eq.on){ const b = Math.max(0, Math.min(6, k / 3)), j = Math.min(5, Math.floor(b)); v = Math.min(1, v * (1 + (eq.gains[j] + (eq.gains[j + 1] - eq.gains[j]) * (b - j)) * .05)); } }
      const i = k - from; now[i] = now[i] || 0; now[i] += (v - now[i]) * (1 - Math.exp(-dt / (v > now[i] ? .03 : .16)));
      const bh = 6 + now[i] * h * .8, bw = step * .72, x = x0 + k * step - bw / 2;
      c2.beginPath(); c2.roundRect ? c2.roundRect(x, h - bh, bw, bh + 12, bw / 2) : c2.rect(x, h - bh, bw, bh); c2.fill();
    }
  };
  rafId = requestAnimationFrame(loop);
}

/* ---------- misc UI ---------- */
let toastT;
function toast(msg){ const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 4200); }
$('#sort').onchange = e => { state.sort = e.target.value; renderList(); };
const SONGS = ["Alabama Getaway","Althea","Attics of My Life","Bertha","Big River","Bird Song","Black Peter","Black-Throated Wind","Box of Rain","Brokedown Palace","Brown-Eyed Women","Candyman","Casey Jones","Cassidy","China Cat Sunflower","China Doll","Cold Rain and Snow","Comes a Time","Cosmic Charlie","Crazy Fingers","Cumberland Blues","Dancing in the Street","Dark Star","Days Between","Deal","Dear Mr. Fantasy","Dire Wolf","Drums","Estimated Prophet","Eyes of the World","Fire on the Mountain","Foolish Heart","Franklin's Tower","Friend of the Devil","Good Lovin'","Greatest Story Ever Told","Hell in a Bucket","Help on the Way","He's Gone","Here Comes Sunshine","High Time","I Know You Rider","It Must Have Been the Roses","Jack Straw","Jack-A-Roe","Lazy Lightning","Let It Grow","Looks Like Rain","Loser","Lost Sailor","Me and My Uncle","Mississippi Half-Step Uptown Toodeloo","Morning Dew","New Speedway Boogie","Not Fade Away","One More Saturday Night","Playing in the Band","Ramble On Rose","Row Jimmy","Saint of Circumstance","Samson and Delilah","Scarlet Begonias","Shakedown Street","Ship of Fools","Slipknot!","Space","Stagger Lee","St. Stephen","Stella Blue","Sugar Magnolia","Sugaree","Sunshine Daydream","Supplication","Tennessee Jed","Terrapin Station","The Eleven","The Music Never Stopped","The Other One","The Wheel","They Love Each Other","Throwing Stones","Touch of Grey","Truckin'","Uncle John's Band","Viola Lee Blues","Wharf Rat","Weather Report Suite","West L.A. Fadeaway","Women Are Smarter"];
$('#songs').innerHTML = SONGS.map(t => `<option value="${esc(t)}">`).join('');
let lastSong = { q: '', t: 0 };
// One search box for everything: a year, a date, a song, or a venue or city
function parseShowDate(q){
  q = q.trim().toLowerCase();
  let m = q.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/); if (m) return ymd(+m[1], +m[2], +m[3]);
  m = q.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})$/); if (m) return ymd(+m[3] < 100 ? 1900 + +m[3] : +m[3], +m[1], +m[2]);
  const MON = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  m = q.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+'?(\d{2}|\d{4})$/); if (m && MON.includes(m[1])) return ymd(+m[3] < 100 ? 1900 + +m[3] : +m[3], MON.indexOf(m[1]) + 1, +m[2]);
  m = q.match(/^(\d{1,2})\s+([a-z]{3})[a-z]*\.?,?\s+'?(\d{2}|\d{4})$/); if (m && MON.includes(m[2])) return ymd(+m[3] < 100 ? 1900 + +m[3] : +m[3], MON.indexOf(m[2]) + 1, +m[1]);
  return null;
}
function ymd(y, mo, d){ if (y < FIRST || y > LAST || mo < 1 || mo > 12 || d < 1 || d > 31) return null; return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`; }
// Search understands: a year, a date, a song, a venue or city or state, or a mix like "Chicago 1977"
const STATES = { alabama:'AL', alaska:'AK', arizona:'AZ', arkansas:'AR', california:'CA', colorado:'CO', connecticut:'CT', delaware:'DE', florida:'FL', georgia:'GA',
  hawaii:'HI', idaho:'ID', illinois:'IL', indiana:'IN', iowa:'IA', kansas:'KS', kentucky:'KY', louisiana:'LA', maine:'ME', maryland:'MD', massachusetts:'MA',
  michigan:'MI', minnesota:'MN', mississippi:'MS', missouri:'MO', montana:'MT', nebraska:'NE', nevada:'NV', 'new hampshire':'NH', 'new jersey':'NJ', 'new mexico':'NM',
  'new york state':'NY', 'north carolina':'NC', 'north dakota':'ND', ohio:'OH', oklahoma:'OK', oregon:'OR', pennsylvania:'PA', 'rhode island':'RI', 'south carolina':'SC',
  'south dakota':'SD', tennessee:'TN', texas:'TX', utah:'UT', vermont:'VT', virginia:'VA', washington:'WA', 'west virginia':'WV', wisconsin:'WI', wyoming:'WY', 'washington dc':'DC' };
const ABBRS = new Set(Object.values(STATES));
const songKey = x => norm(x).replace(/^saint /, 'st ');
function findSong(q){
  const k = songKey(q); if (!k) return null;
  return SONGS.find(t => songKey(t) === k) || (k.length > 3 && SONGS.find(t => songKey(t).startsWith(k))) || null;
}
async function runSearch(raw){
  let q = raw.trim(); if (!q) return;
  document.body.classList.remove('searching'); $('#songq').blur(); applyShrink();
  // a bare year
  let y = q.match(/^'?(\d{2}|\d{4})$/); if (y){ let n = +y[1]; if (n < 100) n += 1900; if (n >= FIRST && n <= LAST) return loadYear(n); }
  // a full date opens that show
  const d = parseShowDate(q);
  if (d){
    await loadYear(+d.slice(0, 4));
    const g = state.shows.find(x => x.date === d);
    if (g) openShow(g); else toast('No recording of a show on that date.');
    return;
  }
  // a year mixed with other words narrows the rest, e.g. "Chicago 1977" or "Dark Star 72"
  let year = null;
  const parts = q.split(/\s+/).filter(w => {
    const m = w.match(/^'?(\d{2}|\d{4})$/); if (!m || year) return true;
    let n = +m[1]; if (n < 100) n += 1900;
    if (n >= FIRST && n <= LAST){ year = n; return false; }
    return true;
  });
  q = parts.join(' ').trim(); if (!q && year) return loadYear(year);
  const song = findSong(q);
  if (song){ $('#songq').value = year ? `${song} ${year}` : song; return searchSong(song, year); }
  return searchPlace(q, year, raw.trim());
}
// Venues, cities, and states: ask the archive only about the venue and location fields, then double-check every result
async function searchPlace(q, year, shown){
  if ($('#sotdMobile')) $('#sotdMobile').innerHTML = '';
  leaveSong(); state.mode = 'search'; state.label = `“${shown}”`; markDial();
  if (document.body.classList.contains('viewing') && mq.matches) closeDetail();
  const ph = q.replace(/["\\]/g, ''), k = norm(ph);
  const abbr = STATES[k] || STATES[k.replace(/ state$/, '')] || (ph.length === 2 && ABBRS.has(ph.toUpperCase()) ? ph.toUpperCase() : null);
  const fields = abbr ? `coverage:"${abbr}"` : `venue:"${ph}" OR coverage:"${ph}"`;
  const yq = year ? ` AND year:${year}` : '';
  const words = k.split(' ').filter(Boolean);
  const matches = g => {
    const places = [g.venue, g.coverage, ...g.sources.flatMap(s => [s.venue, s.coverage])].filter(Boolean);
    if (year && +g.date.slice(0, 4) !== year) return false;
    if (abbr) return places.some(p => new RegExp(`(,|\\s)${abbr}\\b`).test(String(p)));
    return places.some(p => { const h = norm(p); return words.every(w => new RegExp(`\\b${w}`).test(h)); });
  };
  let found = [];
  await loadList(async () => {
    const docs = await search(`collection:GratefulDead AND (${fields})${yq}`);
    found = groupDocs(docs).filter(matches);
    return found;
  });
  // nothing at a place by that name: treat it as a song title the suggestions don't know
  if (!found.length && !state.error){ $('#songq').value = shown; return searchSong(q, year); }
}
function submitSong(){
  const q = $('#songq').value.trim();
  if (!q || (q === lastSong.q && Date.now() - lastSong.t < 800)) return;
  lastSong = { q, t: Date.now() }; document.body.classList.remove('searching');
  $('#songq').blur();
  runSearch(q);
}
$('#songForm').addEventListener('submit', e => { e.preventDefault(); submitSong(); });
$('#songBtn').onclick = () => { document.body.classList.add('searching'); applyShrink(); haptic(); setTimeout(() => $('#songq').focus(), 30); };
$('#songCancel').onclick = () => { document.body.classList.remove('searching'); $('#songq').blur(); applyShrink(); };
$('#songq').addEventListener('change', () => { if (SONGS.includes($('#songq').value.trim())) submitSong(); });
$('#otd').onclick = loadOnThisDay;
// Top 50: the best-loved shows as a list, sorted by rating
async function openTop50(){
  if (!top50) await loadTop50();
  if ($('#sotdMobile')) $('#sotdMobile').innerHTML = '';
  leaveSong(); state.mode = 'top50'; state.label = 'Top 50';
  state.shows = (top50 || []).map(g => ({ ...g })); state.loading = false; state.partial = false; state.error = null;
  state.sort = 'rating'; $('#sort').value = 'rating';
  markDial(); renderList(); haptic();
  if (document.body.classList.contains('viewing') && mq.matches) closeDetail();
  setY(0);
  track('top50_list');
}
$('#top50Btn').onclick = () => openTop50();
document.addEventListener('keydown', e => {
  if (e.target.closest('input, select, textarea') && e.target.type !== 'range') return;
  if (e.key === ' ' && !e.target.closest('button')){ e.preventDefault(); togglePlay(); }
  else if (e.key === 'Escape'){ if (!$('#eqFull').hidden) closeEqFull(); else if (!$('#settings').hidden) closeSettings(); else if (trip.open) requestCloseTrip(); }
  else if (e.target.closest('.dial, input[type=range]')) return;
  else if (e.key === 'ArrowRight' && state.queue && !e.shiftKey) audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 10);
  else if (e.key === 'ArrowLeft' && state.queue && !e.shiftKey) audio.currentTime = Math.max(0, audio.currentTime - 10);
  else if (e.key === 'ArrowRight' && e.shiftKey) next();
  else if (e.key === 'ArrowLeft' && e.shiftKey) prev();
});

/* ---------- phone navigation ---------- */
const mq = matchMedia('(max-width: 900px)');
const nav = { show: false };
let listScroll = 0;
let backT = 0;
function hideDetail(plain){
  nav.show = false;
  if (!plain && !reduceMotion && mq.matches){ clearTimeout(backT); document.body.classList.add('returning'); backT = setTimeout(() => document.body.classList.remove('returning'), 420); }
  document.body.classList.remove('viewing'); applyShrink(); window.relayoutWord && window.relayoutWord();
  slim.hold = performance.now() + 500;
  requestAnimationFrame(() => { setY(listScroll); applyShrink(); markDial(); });
}
function closeDetail(){ if (nav.show) history.back(); else hideDetail(); }
window.addEventListener('popstate', e => {
  if (nav.skipPop){ nav.skipPop = false; return; }
  if (nav.eq){ nav.eq = false; hideEqFull(); return; }
  if (nav.settings){ nav.settings = false; hideSettings(); return; }
  if (nav.trip){ nav.trip = false; closeTrip(); return; }
  if (document.body.classList.contains('viewing')) hideDetail(e.hasUAVisualTransition); // the phone's own back swipe already slid the page
});
/* ---------- trip out: the Driftfield engine, driven by the music ---------- */
const trip = { open: false, raf: 0, last: 0, t: Math.random() * 100, wake: null, ok: false,
  L: { bass: 0, mid: 0, high: 0, energy: 0, long: 0, kick: 0, kickT: 0, note: 0, noteT: 0, lastBeat: -9, lastHit: -9, lastTurn: 0, turnLen: 12 }, P: null, T: null, cur: {}, side: 1, asp: 1, calm: false, quality: 1, paced: 0, frame: 0, z: 0 };
const fbuf = new Uint8Array(1024), fprev = new Uint8Array(1024);
const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const clamp01 = x => Math.min(1, Math.max(0, x));
function band(lo, hi){
  const hz = ctx.sampleRate / 2 / fbuf.length;
  const a = Math.max(1, Math.floor(lo / hz)), b = Math.min(fbuf.length - 1, Math.ceil(hi / hz));
  let sum = 0; for (let k = a; k <= b; k++) sum += fbuf[k];
  return sum / ((b - a + 1) * 255);
}
const hearing = () => !!getAn();
const canFollow = () => hearing() || aheadReady();
// Each level is measured against the loudest it has been lately, so a quiet tape moves the picture as much as a loud one
const peaks = [.2, .2, .2], lows = [0, 0, 0];
function readLevels(dt){
  const L = trip.L, t = performance.now() / 1000; let b, m, h, kick = false, hit = false;
  if (!aheadReady() && hearing()){   // only until the pulse arrives, or if it can't
    const an = getAn(); if (an.smoothingTimeConstant !== .35) an.smoothingTimeConstant = .35;   // quick ears, so kicks stand out; closeTrip puts it back
    an.getByteFrequencyData(fbuf);
    // the page hears itself after the volume slider, so add back what the slider took away
    const quiet = Math.min(40, -20 * Math.log10(Math.max(.01, audio.volume))) * 255 / (an.maxDecibels - an.minDecibels);
    if (quiet > .5) for (let k = 0; k < fbuf.length; k++) if (fbuf[k]) fbuf[k] = Math.min(255, fbuf[k] + quiet);
    b = band(25, 160); m = band(300, 2000); h = band(4000, 12000);
    // transients: how much the spectrum jumped since the last frame (snare hits, picked notes, cymbals)
    let fl = 0; const top = Math.floor(9000 / (ctx.sampleRate / 2 / fbuf.length));
    for (let k = 2; k < top; k++){ const d = fbuf[k] - fprev[k]; if (d > 0) fl += d; }
    fprev.set(fbuf); fl = fl / (top * 255) * 12;
    L.favg = (L.favg || .05) * .97 + fl * .03;
    hit = fl > L.favg * 1.55 + .012;
    L.bavg = (L.bavg || .1) * .96 + b * .04;
    kick = b > L.bavg * 1.2 + .02;
  } else if (aheadReady() && remotePlaying()){
    const e = nowPulse(), ct = playTime();
    // a steady clock: players only report their time now and then
    trip.clock = (trip.clock || 0) + dt;
    if (ct !== trip.ct){ trip.ct = ct; if (Math.abs(ct - trip.clock) > (state.casting ? .6 : .2)) trip.clock = ct; else trip.clock += (ct - trip.clock) * .08; }
    const i = Math.max(0, Math.min(e.n - 1, Math.floor((trip.clock + .03) * e.sps))), o = i * 4;
    b = e.d[o] / 255; m = e.d[o + 1] / 255; h = e.d[o + 2] / 255;
    if (trip.pe === e && i > trip.pi && i - trip.pi < 16) for (let k = trip.pi + 1; k <= i; k++){ const f = e.d[k * 4 + 3]; if (f & 1) kick = true; if (f & 2) hit = true; }
    trip.pe = e; trip.pi = i;
  } else { b = m = h = 0; }
  // measured between its recent quietest and loudest: a full band rarely goes silent, so it's the rise and fall that has to show
  const n = [b, m, h].map((x, i) => {
    peaks[i] = Math.max(.12, x, peaks[i] * Math.exp(-dt / 15)); lows[i] += (x - lows[i]) * (1 - Math.exp(-dt / (x < lows[i] ? .15 : 7)));
    const lo = Math.min(lows[i], peaks[i] * .85) * .9; return clamp01((x - lo) / (peaks[i] - lo));
  });
  // rise within a frame or two, fall over a third of a second: easy to see, never a flash
  const ease = (from, to, up, down) => from + (to - from) * (1 - Math.exp(-dt / (to > from ? up : down)));
  L.bass = ease(L.bass, n[0], .05, .3); L.mid = ease(L.mid, n[1], .07, .35); L.high = ease(L.high, n[2], .05, .28);
  L.kickT *= Math.exp(-dt / .2); L.noteT *= Math.exp(-dt / .17);
  L.kick = ease(L.kick, L.kickT, .035, .16); L.note = ease(L.note, L.noteT, .03, .14);
  const e = n[0] * .4 + n[1] * .4 + n[2] * .2;
  L.energy = ease(L.energy, e, 1.5, 2.5); L.long = ease(L.long, e, 14, 14);
  if (kick && t - L.lastBeat > .3){ L.lastBeat = t; L.kickT = .6 + .4 * n[0];
    pulse[pulseI] = { r: 0, s: L.kickT }; pulseI ^= 1; pluckString(5 - Math.floor(Math.random() * 2), .55 + .4 * n[0]); answer('beat', .55 + .45 * n[0]); }
  if (hit && t - L.lastHit > .13){ L.lastHit = t; L.noteT = .5 + .5 * Math.max(n[1], n[2]); pluckString(Math.floor(Math.random() * 5), .4 + .5 * n[1]); answer('hit', .5 + .5 * Math.max(n[1], n[2])); }
  // new passage: when the band clearly lifts or settles, or after a while anyway, change how the picture answers
  const since = t - L.lastTurn, lean = L.energy - L.long;
  if (e > .02 && (since > L.turnLen || (since > 7 && Math.abs(lean) > .16))) newPassage(lean, t);
}

/* How the picture answers the music. Every passage deals two answers to the beat and two to the picked notes and
   cymbals, from this list, never the ones just used. Each is a soft push that eases in and out. */
const M = {}, MT = {};   // current value and where it is heading
const CH = { pull: 1.3, turn: 1.6, windX: 1.5, windY: 1.5, ink: .9, ripple: 1.4, melt: 2.6, tint: 3, stir: 1.8, stars: .8, eddy: 1.2 };   // seconds to settle
Object.keys(CH).forEach(k => { M[k] = 0; MT[k] = 0; });
const push = (k, v, lim) => { MT[k] = Math.max(-lim, Math.min(lim, MT[k] + v)); };
const eddy = { x: 0, y: 0 };
const ANSWERS = {
  beat: {
    breatheIn: a => push('pull', 1.0 * a, 1.6), breatheOut: a => push('pull', -.8 * a, 1.3),
    turn: a => push('turn', .9 * a * trip.side, 1.5),
    sway: a => { trip.side = -trip.side; push('windX', 1.1 * a * trip.side, 1.5); },
    lift: a => push('windY', .9 * a, 1.4),
    deepen: a => push('ink', .5 * a, .8),
    melt: a => push('melt', .07 * a * trip.side, .16),
    stir: a => push('stir', .5 * a, .9)
  },
  hit: {
    bloom: () => spawnShape(0), ring: () => spawnShape(1), triangle: () => spawnShape(2), dots: () => spawnShape(3),
    shimmer: a => push('ripple', .4 * a, .7),
    eddy: a => { if (Math.abs(M.eddy) < .15){ eddy.x = rand(-.5, .5) * Math.min(1, trip.asp); eddy.y = rand(-.4, .4); } push('eddy', a * (eddy.x > 0 ? 1 : -1), 1.4); },
    tint: a => push('tint', .035 * a * trip.side, .08),
    stars: a => push('stars', .7 * a, 1.2)
  }
};
const hand = { beat: ['sway', 'deepen'], hit: ['bloom', 'shimmer'] }; 
function answer(kind, amt){
  // leave room: some beats and most notes pass without an answer
  if (Math.random() < (kind === 'beat' ? .1 : .5)) return;
  ANSWERS[kind][hand[kind][Math.random() < .65 ? 0 : 1]](amt * rand(1, 1.6) * (trip.calm ? .35 : 1));
}
const wander = { palette: 0, terrain: 0, dream: 0, gravity: 0, flow: 0 }, wanderT = { ...wander };
function newPassage(lean, t){
  const L = trip.L; L.lastTurn = t; L.turnLen = rand(14, 26); trip.side = Math.random() < .5 ? -1 : 1;
  for (const k of ['beat', 'hit']){
    const fresh = Object.keys(ANSWERS[k]).filter(x => !hand[k].includes(x)).sort(() => Math.random() - .5);
    hand[k] = [fresh[0], fresh[1]];
  }
  // a lift opens the picture up, a lull lets it settle; the colors move to a neighboring theme
  const w = lean > .08 ? 1 : lean < -.08 ? -1 : 0;
  wanderT.palette = rand(-.1, .1); wanderT.terrain = w * .1 + rand(-.14, .14); wanderT.dream = -w * .08 + rand(-.18, .18);
  wanderT.gravity = rand(-.16, .16); wanderT.flow = w * .12 + rand(-.1, .1);
}
function easeAnswers(dt){
  for (const k in CH){ MT[k] *= Math.exp(-dt / CH[k]); M[k] += (MT[k] - M[k]) * (1 - Math.exp(-dt / .1)); }
  const k = 1 - Math.exp(-dt / 5); for (const x in wander) wander[x] += (wanderT[x] - wander[x]) * k;
}

const spawnU = new Float32Array(16), spawnCol = new Float32Array(12); let spawnI = 0;
for (let i = 0; i < 4; i++) spawnU[i * 4 + 2] = 99;
function spawnShape(kind, at){
  if (!trip.T || (!at && spawnU[spawnI * 4 + 2] < 1.2)) return;   // all four are still blooming: let them finish
  const j = spawnI; spawnI = (spawnI + 1) % 4;
  spawnU.set([at ? at[0] : rand(-.45, .45) * trip.asp, at ? at[1] : rand(-.42, .42), at ? .25 : 0, kind === undefined ? Math.floor(Math.random() * 4) : kind], j * 4);
  spawnCol.set(at ? trip.cur.touch.map(v => v * 1.8) : trip.cur.pal[Math.floor(Math.random() * 4)], j * 3);
}
// Driftfield's themes, mixed deeper: no pastels and no neon, so overlapping light stays rich instead of going pale
const DF_PALETTES = [
  ['#a83a90', '#5f3fae', '#2d4fa6', '#8a3f86'], ['#0f8296', '#1f4f9c', '#137a62', '#2c7f94'], ['#23966a', '#1c7699', '#6a45a8', '#6f8f3c'],
  ['#b5802f', '#ab4f38', '#8f3450', '#a3693a'], ['#a62f26', '#b0601a', '#a07a1f', '#6f2552'], ['#a63f68', '#a8682f', '#348a62', '#5b4fa4'],
  ['#2c7b4a', '#6b8730', '#8f7638', '#3f6f64'], ['#2f7aa8', '#3a68a4', '#33509e', '#64559f'], ['#a65826', '#1b7f77', '#a3703c', '#2a687a'],
  ['#75891f', '#1c8a5c', '#92297a', '#1f6f9e'], ['#a87c2e', '#8c6526', '#774f22', '#a86432'], ['#a84545', '#a37e2c', '#523a9e', '#9c4f8c'],
  ['#8f2233', '#a84a2c', '#5b2672', '#96502f'],
].map(p => p.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255)));
const smooth3 = x => x * x * (3 - 2 * x);
/* Each roll gets its own color idea, not a rainbow: usually one main hue with a second for contrast, and a third that comes from your finger.
   Colors are mixed in OKLCH (lightness, strength, hue), where equal steps look equal, and kept below glare. */
function oklch(L, C, h){
  const a = h * Math.PI / 180, g = x => x <= .0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - .055;
  for (let c = C; ; c -= .012){
    const A = Math.max(0, c) * Math.cos(a), B = Math.max(0, c) * Math.sin(a), l = (L + .3963377774 * A + .2158037573 * B) ** 3, m = (L - .1055613458 * A - .0638541728 * B) ** 3, s = (L - .0894841775 * A - 1.291485548 * B) ** 3;
    const o = [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s];
    if (c <= 0 || o.every(v => v > -.002 && v < 1.002)) return o.map(v => g(clamp01(v)));
  }
}
const dealer = (list, apart = 1) => { let deck = [], last = []; return () => { if (deck.length <= apart) deck = deck.concat(list.slice().sort(() => Math.random() - .5)); let i = deck.findIndex(x => !last.includes(x)); if (i < 0) i = 0; const x = deck.splice(i, 1)[0]; last = [x, ...last].slice(0, apart); return x; }; };
const dealHue = dealer([0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330], 4), dealScheme = dealer(['duo', 'duo', 'split', 'mono', 'mono', 'accent', 'near', 'earth', 'night', 'theme'], 1);
const SCHEMES = {   // four stops the picture moves through, then the finger's color; sat and vivid say how strongly colors are held
  duo:    h => { const b = h + pick([140, 165, 180, 200, 225]); return { stops: [[.33, .10, h], [.50, .14, h + 6], [.52, .13, b], [.42, .12, h - 8]], touch: [.62, .15, h + pick([75, -75])], vivid: .5, sat: 1.12 }; },
  split:  h => { const b = h + pick([95, -95, 115]); return { stops: [[.30, .09, h], [.47, .14, h], [.36, .10, b], [.55, .13, b + 6]], touch: [.64, .15, h + pick([200, 230])], vivid: .5, sat: 1.12 }; },
  mono:   h => ({ stops: [[.25, .07, h - 4], [.42, .12, h], [.58, .10, h + 7], [.36, .12, h - 8]], touch: [.62, .15, h + pick([180, 150, 210])], vivid: .42, sat: 1.05 }),
  accent: h => ({ stops: [[.27, .018, h], [.41, .022, h], [.54, .02, h + 10], [.53, .15, h + pick([0, 180, 120, 240])]], touch: [.62, .15, h + pick([90, 180, 270])], vivid: .12, sat: 1 }),
  near:   h => ({ stops: [[.34, .11, h - 28], [.48, .13, h], [.50, .12, h + 26], [.38, .11, h + 48]], touch: [.62, .15, h + 190], vivid: .5, sat: 1.1 }),
  earth:  () => { const h = pick([32, 48, 66, 88, 112, 20]); return { stops: [[.27, .04, h], [.42, .075, h + 6], [.55, .07, h + 24], [.36, .055, h + pick([70, 95, -30])]], touch: [.60, .11, pick([195, 215, 285, 345])], vivid: .28, sat: 1 }; },
  night:  h => { const n = pick([235, 255, 275, 295, 205]); return { stops: [[.20, .06, n], [.31, .10, n + 8], [.60, .045, n - 20], [.26, .09, n + 24]], touch: [.66, .13, pick([55, 75, 30, 350])], vivid: .35, sat: 1.05 }; },
  theme:  () => { const i = Math.floor(Math.random() * DF_PALETTES.length); return { theme: i, touch: [.62, .14, rand(0, 360)], vivid: .55, sat: 1.15 }; }
};
function rollColors(){ const kind = dealScheme(), c = SCHEMES[kind](dealHue() + rand(-10, 10)); return { kind, ...c, tint: Math.random() < .3 ? .25 : rand(.6, .95) }; }
function easeColors(dt){
  const c = trip.cur, C = trip.T.colors, turn = wander.palette * 120;   // the music may lean the hues a few degrees
  if (!(trip.colorTick-- > 0) || trip.colorOf !== C){ trip.colorTick = 12; trip.colorOf = C; trip.goal = [...(C.stops ? C.stops.map(x => oklch(x[0], x[1], x[2] + turn)) : DF_PALETTES[C.theme]), oklch(...C.touch)]; }
  const k = c.pal ? 1 - Math.exp(-dt * 1.5) : 1, was = c.pal ? [...c.pal, c.touch] : trip.goal;
  const now = trip.goal.map((g, i) => g.map((v, j) => was[i][j] + (v - was[i][j]) * k));
  c.pal = now.slice(0, 4); c.touch = now[4];
  c.vivid = c.vivid === undefined ? C.vivid : c.vivid + (C.vivid - c.vivid) * k; c.satK = c.satK === undefined ? C.sat : c.satK + (C.sat - c.satK) * k;
}
const KEYS = ['terrain', 'backdrop', 'glow', 'gravity', 'dream', 'flow', 'turb', 'trails', 'ripples'];
// Each roll picks a character, like Driftfield's presets, then varies it, so rolls feel truly different
// What a finger does. keep and warm: seconds the push and the color last. melt: how much the picture loosens there. shape: what a tap leaves.
const TOUCHES = {
  taffy:   { mode: 0, keep: 1.3, warm: 1.1, heat: 2.6, melt: .6, paint: 0.25, tint: .7, size: 105, shape: 0 },
  whirl:   { mode: 1, keep: 1.7, warm: 1.2, heat: 2.2, melt: .5, paint: 0.3, tint: .7, size: 62, shape: 1 },
  bubble:  { mode: 2, keep: .8,  warm: .7,  heat: 1.8, melt: 0,  paint: 0.05, tint: .5, size: 55, shape: 1 },
  gather:  { mode: 3, keep: 1.0, warm: 1.0, heat: 2.2,   melt: .4, paint: 0.3, tint: .8, size: 48, shape: 0 },
  comb:    { mode: 4, keep: 2.2, warm: 1.5, heat: 2.2, melt: .4, paint: 0.2, tint: .6, size: 85, shape: 2 },
  tiles:   { mode: 5, keep: 1.5, warm: 1.1, heat: 2, melt: .2, paint: 0.1, tint: .75, size: 46, shape: 2 },
  smear:   { mode: 6, keep: 1.0, warm: 3.0, heat: 3.2,   melt: 1,  paint: 0.12, tint: .4, size: 80, shape: 0 },
  paint:   { mode: 7, keep: .9,  warm: 3.6, heat: 6,   melt: .9, paint: 0.55, tint: 1, size: 210, shape: 3 },
  water:   { mode: 8, keep: .7,  warm: .9,  heat: 1.8,   melt: .3, paint: 0.12, tint: .6, size: 34, shape: 1, rings: true }
};
const dealTouch = dealer(Object.keys(TOUCHES), 3);
const TRIP_CHARACTERS = [
  { name: 'Nebula',   terrain: [.03, .22], dream: [.55, .9],  gravity: [.1, .35], trails: [.75, .97], ripples: [.4, .9],  glow: [.5, .9],  flow: [.25, .5], turb: [.2, .5] },
  { name: 'Marble',   terrain: [.42, .6],  dream: [.05, .35], gravity: [.15, .5], trails: [.5, .8],   ripples: [.1, .4],  glow: [.4, .7],  flow: [.3, .6], turb: [.3, .7] },
  { name: 'Coral',    terrain: [.82, .97], dream: [0, .25],   gravity: [0, .3],   trails: [.35, .65], ripples: [.05, .3], glow: [.35, .65], flow: [.35, .7], turb: [.5, 1] },
  { name: 'Vortex',   terrain: [.2, .7],   dream: [.2, .5],   gravity: [.72, .95], trails: [.82, .97], ripples: [.1, .4], glow: [.5, .85], flow: [.4, .7], turb: [.3, .6] },
  { name: 'Mist',     terrain: [.08, .4],  dream: [.6, .9],   gravity: [.05, .3], trails: [.85, .97], ripples: [.5, .95], glow: [.25, .45], flow: [.2, .4], turb: [.15, .4] },
  { name: 'Storm',    terrain: [.3, .85],  dream: [0, .3],    gravity: [.3, .6],  trails: [.25, .55], ripples: [.05, .25], glow: [.55, .95], flow: [.55, .85], turb: [.8, 1] },
  { name: 'Drift',    terrain: [.1, .9],   dream: [0, .9],    gravity: [0, .9],   trails: [.2, .97],  ripples: [.05, .95], glow: [.3, .95], flow: [.25, .9], turb: [.15, 1] }
];
// Rolls work through a shuffled deck of every look, never two of the same kind in a row, and the colors always move well away
let lookDeck = [], lastFamily = '';
function randomTrip(){
  if (lookDeck.length < 6) lookDeck = lookDeck.concat(Object.keys(LOOKS).filter(k => !lookDeck.includes(k)).sort(() => Math.random() - .5));
  let i = lookDeck.findIndex(k => LOOKS[k].family !== lastFamily); if (i < 0) i = 0;
  const id = lookDeck.splice(i, 1)[0], fam = LOOKS[id].family; lastFamily = fam;
  const ch = pick(TRIP_CHARACTERS), r = k => rand(ch[k][0], ch[k][1]), drift = fam === 'drift', dots = !!LOOKS[id].points;
  return { look: id, seed: Math.random(), k: Array.from({ length: 8 }, Math.random), pace: rand(.5, 1.5),
    // how much Driftfield runs through the picture, and how long light lingers
    mist: drift ? 1 : Math.random() < .45 ? 0 : rand(.15, .6), smear: dots ? rand(.72, .95) : Math.random() < .3 ? rand(.86, .94) : CAVES[id] ? rand(.74, .86) : rand(.3, .82),   // enough blending to keep edges smooth
    character: ch.name, colors: rollColors(), terrain: r('terrain'), backdrop: rand(.2, 1), glow: r('glow'), gravity: r('gravity'),
    dream: r('dream'), flow: r('flow'), turb: r('turb'), trails: r('trails'), ripples: r('ripples'),
    // what your finger does to the picture
    touch: dealTouch(), reach: rand(.75, 1.5) };
}
function derive(){
  // the roll, plus where the music has wandered it
  const P = trip.P, c = trip.cur, w = wander, m = x => .4 + 1.2 * x;
  const t = clamp01(P.terrain + w.terrain), gv = clamp01(P.gravity + w.gravity), dd = clamp01(P.dream + w.dream);
  let d = c.pal[0], dl = 9;
  c.pal.forEach(cc => { const l = cc[0] * .3 + cc[1] * .59 + cc[2] * .11; if (l < dl){ dl = l; d = cc; } });
  c.back = d.map(v => Math.min(.22, v * (.022 + .09 * P.backdrop) / Math.max(.05, dl)));
  c.morph = t * .95; c.density = .2 + .65 * t; c.chaos = (.12 + .6 * t) * m(P.turb);
  c.trail = clamp01(.92 - .28 * t + gv * .1 + dd * .04 + (P.trails - .5) * .3);
  c.pull = gv * 1.25 - .3; c.spin = (gv - .3) * .8;
  c.glow = (.6 + .28 * dd) * (1 - .25 * t) * m(P.glow);
  c.ink = (.95 - .2 * Math.max(0, gv - .6)) * (.7 + .6 * P.glow);
  c.sat = (1.06 - .1 * dd) * (c.satK || 1);
  c.speed = (.85 + .25 * t) * (1 - .35 * dd) * m(clamp01(P.flow + w.flow));
  c.ripple = Math.min(1.6, Math.max(0, Math.max(0, (dd - .12) / .88) * m(P.ripples) + (P.ripples - .5) * .5));
}
// As in Driftfield: render a tiny copy of the picture, read the colors behind each button, and ease toward them
const TW = 32, TH = 18, tinyBuf = new Uint8Array(TW * TH * 4);
let tiny = null, sampT = 0;
const tintC = { x: null, d: null };
function vivid(c, fb){
  const mx = Math.max(c[0], c[1], c[2]), w = clamp01(mx * 5);
  const nrm = mx > .004 ? c.map(v => v / mx) : [1, 1, 1];
  const l = nrm[0] * .3 + nrm[1] * .59 + nrm[2] * .11;
  const sat = nrm.map(v => clamp01(l + (v - l) * 1.7));
  const mixd = sat.map((v, i) => w * v + (1 - w) * fb[i]);
  const top = Math.max(...mixd) || 1;
  return mixd.map(v => clamp01(v / top * .95));
}
const lighten = c => c.map(v => v + (1 - v) * .42);
const rgbStr = c => c.map(v => Math.round(v * 255)).join(',');
function paletteBright(){
  const pal = trip.cur.pal, top = pal.reduce((a, c) => (c[0] + c[1] + c[2] > a[0] + a[1] + a[2] ? c : a));
  const mx = Math.max(...top) || 1; return top.map(v => v / mx * .95);
}
function sampleBehind(now){
  if (now - sampT < 500) return;   // reading pixels back makes the GPU wait, so do it rarely; CSS smooths the steps
  sampT = now;
  if (!tiny){
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]].forEach(([k, v]) => gl.texParameteri(gl.TEXTURE_2D, k, v));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TW, TH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    tiny = { fb };
  }
  // the display program and its settings are still active from this frame, so draw it again, small
  gl.bindFramebuffer(gl.FRAMEBUFFER, tiny.fb); gl.viewport(0, 0, TW, TH);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.readPixels(0, 0, TW, TH, gl.RGBA, gl.UNSIGNED_BYTE, tinyBuf);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const box = $('#tripBox').getBoundingClientRect(), fb = paletteBright();
  const region = el => {
    const r = el.getBoundingClientRect();
    const x0 = Math.max(0, Math.floor((r.left - box.left) / box.width * TW)), x1 = Math.min(TW, Math.max(x0 + 1, Math.ceil((r.right - box.left) / box.width * TW)));
    const y0 = Math.max(0, Math.floor((r.top - box.top) / box.height * TH)), y1 = Math.min(TH, Math.max(y0 + 1, Math.ceil((r.bottom - box.top) / box.height * TH)));
    let cr = 0, cg = 0, cb = 0, n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++){
      const o = ((TH - 1 - y) * TW + x) * 4;   // the pixels come back bottom row first
      cr += tinyBuf[o]; cg += tinyBuf[o + 1]; cb += tinyBuf[o + 2]; n++;
    }
    return n ? [cr / n / 255, cg / n / 255, cb / n / 255] : null;
  };
  [['x', $('#tripX')], ['d', $('#bDice')]].forEach(([k, el]) => {
    const raw = region(el), target = raw ? vivid(raw, fb) : fb;
    tintC[k] = tintC[k] ? tintC[k].map((v, i) => v + (target[i] - v) * .3) : target;
    const pre = k === 'x' ? '--cx' : '--cd';
    el.style.setProperty(pre, rgbStr(tintC[k])); el.style.setProperty(pre + 'l', rgbStr(lighten(tintC[k])));
  });
}
function tintFromPalette(){
  const pal = trip.cur.pal, top = pal.reduce((a, c) => (c[0] + c[1] + c[2] > a[0] + a[1] + a[2] ? c : a));
  const mx = Math.max(...top) || 1, base = top.map(v => v / mx * .95), light = base.map(v => v + (1 - v) * .42);
  const tr = c => c.map(v => Math.round(v * 255)).join(',');
  $('#trip').style.setProperty('--cd', tr(base)); $('#trip').style.setProperty('--cdl', tr(light));
}

let gl = null, fieldP, simP, feelP, feelA, feelB, bloomP, dispP, copyP, field, bloom, simA, simB, texType, floorAmt;
const VS = `attribute vec2 p;varying vec2 v;void main(){v=p*.5+.5;gl_Position=vec4(p,0.,1.);}`;
// Same, but nudged by part of a dot each frame. Blended together, the frames smooth out jagged edges (see tripLoop)
const LOOK_VS = `attribute vec2 p;uniform vec2 uJit;varying vec2 v;void main(){v=p*.5+.5+uJit;gl_Position=vec4(p,0.,1.);}`;
const COMMON = `precision highp float;varying vec2 v;uniform float uAspect,uTime;uniform vec3 uP0,uP1,uP2,uP3;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1.,0.)),u.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),u.x),u.y);}
float fbm(vec2 p){float s=0.,a=.5;mat2 r=mat2(.8,.6,-.6,.8);for(int i=0;i<4;i++){s+=a*noise(p);p=r*p*2.03+3.1;a*=.5;}return s;}
float fbm3(vec2 p){float s=0.,a=.5;mat2 r=mat2(.8,.6,-.6,.8);for(int i=0;i<3;i++){s+=a*noise(p);p=r*p*2.03+3.1;a*=.5;}return s;}
uniform float uHue;
vec3 pal(float x){x=fract(x+uHue)*4.;float i=floor(x),f=smoothstep(0.,1.,fract(x));
  vec3 a=i<1.?uP0:i<2.?uP1:i<3.?uP2:uP3;vec3 c=i<1.?uP1:i<2.?uP2:i<3.?uP3:uP0;return mix(a,c,f);}
float luma(vec3 c){return dot(c,vec3(.299,.587,.114));}`;
// The noise that shapes the clouds and currents is the costly part, and it is smooth and slow. So it is worked out
// on its own small texture every other frame, and everything else just reads it. R,G: current. B: ink shape. A: color drift.
const FIELD_FS = `uniform float uMorph,uDensity,uChaos;
void main(){
  vec2 p=(v-.5)*vec2(uAspect,1.);float t=uTime,fr=mix(1.,3.5,uDensity);
  vec2 q=vec2(fbm3(p*1.3+vec2(0.,t*.04)),fbm3(p*1.3+vec2(5.2,1.3)-t*.035));
  vec2 pp=p*fr+q*(1.+uChaos*3.)+t*.03;float e=.02;
  float n0=fbm3(pp),nx=fbm3(pp+vec2(e,0.)),ny=fbm3(pp+vec2(0.,e));
  vec2 cur=vec2(ny-n0,n0-nx)/e;
  float w0=1.-smoothstep(0.,.5,uMorph),w2=smoothstep(.5,1.,uMorph),w1=1.-w0-w2,val=0.;
  if(w0>.001) val+=smoothstep(.3,.72,fbm(p*fr*1.4+q*2.+t*.05))*w0;
  if(w1>.001){vec2 wq=p*fr*1.1+vec2(fbm3(p*fr*.8+q*3.+t*.03),fbm3(p*fr*.8-q*3.-t*.025))*2.4;
    val+=pow(1.-abs(sin(fbm3(wq)*9.+t*.2)),3.)*w1*.9;}
  if(w2>.001){float rd=0.,amp=.55;vec2 rp=p*fr*1.6+q*1.5*(1.+uChaos)+t*.02;
    for(int i=0;i<4;i++){float n=1.-abs(noise(rp)*2.-1.);rd+=n*n*amp;rp=mat2(.8,.6,-.6,.8)*rp*2.1+1.7;amp*=.5;}
    val+=smoothstep(.22,.72,rd)*w2;}
  gl_FragColor=vec4(cur/8.+.50196,val,q.y);
}`;
const SIM_FS = `uniform sampler2D uPrev,uField,uLook;uniform float uRep,uAdd;uniform vec2 uTexel,uWind,uJit;
uniform vec4 uSpawn[4];uniform vec3 uSpawnCol[4];uniform vec4 uEddy;uniform sampler2D uFeel;uniform float uFeelOn,uMelt,uPaint;uniform vec3 uTouchC;
uniform float uGlow,uDensity,uChaos,uDecay,uFloor,uStep,uInk,uPull,uSpin,uStars;
void main(){
  vec2 uv=v,as=vec2(uAspect,1.),p=(uv-.5)*as;float t=uTime;
  vec4 fd=texture2D(uField,uv);
  vec2 flow=(fd.rg-.50196)*8.*(.0005+uChaos*.0026)+uWind;
  vec2 ed=p-uEddy.xy;flow+=vec2(-ed.y,ed.x)*exp(-dot(ed,ed)*uEddy.w)*uEddy.z;
  vec4 fe=vec4(0.);if(uFeelOn>.5){fe=texture2D(uFeel,uv);fe.xy-=.50196;flow+=fe.xy*.035;}
  flow*=uStep;
  float ang=uSpin*.004*uStep;float z=1.+uPull*.004*uStep;float ca=cos(ang),sa=sin(ang);
  vec2 suv=(mat2(ca,-sa,sa,ca)*p*z-flow)/as+.5;
  vec3 prev=texture2D(uPrev,suv).rgb*.6+(texture2D(uPrev,suv+vec2(uTexel.x,0.)).rgb+texture2D(uPrev,suv-vec2(uTexel.x,0.)).rgb+
    texture2D(uPrev,suv+vec2(0.,uTexel.y)).rgb+texture2D(uPrev,suv-vec2(0.,uTexel.y)).rgb)*.1;
  prev=max(prev*uDecay-uFloor,0.);
  if(uRep+uAdd>.001){vec3 lk=texture2D(uLook,uv-uJit).rgb;if(uRep>0.)lk=lk*lk*1.25+lk*.25;prev=mix(prev,lk,uRep*(1.-clamp(fe.z*uMelt,0.,.94)))+lk*uAdd;}
  float r=length(p);
  float ink=smoothstep(.5-.1*uDensity,.86,fd.b)*(.028+.045*uGlow)*uStep*uInk;
  vec3 col=prev+pal(fd.b*1.1+r*.35+fd.a*1.5+t*.01)*ink;
  col+=uTouchC*fe.z*uPaint*.03*uStep;
  // Driftfield's shapes: a bloom, a widening ring, a turning triangle, or a scatter of dots, carried off by the current
  for(int i=0;i<4;i++){vec4 sp=uSpawn[i];float age=sp.z;
    if(age<3.){vec2 d=p-sp.xy;float fade=smoothstep(0.,.5,age)*(1.-smoothstep(1.2,3.,age));float sh=0.;
      if(sp.w<.5) sh=exp(-dot(d,d)*60.);
      else if(sp.w<1.5){float rr=.03+age*.05;sh=exp(-pow((length(d)-rr)*90.,2.));}
      else if(sp.w<2.5){float a=atan(d.y,d.x)+age*.6;float k=.5/cos(mod(a,2.0944)-1.0472);sh=exp(-pow((length(d)/(.055*k)-1.)*12.,2.))*exp(-dot(d,d)*25.);}
      else {vec2 gg=d*45.;vec2 fr2=fract(gg)-.5;sh=step(.82,hash(floor(gg)+sp.xy*13.))*exp(-dot(fr2,fr2)*28.)*exp(-dot(d,d)*40.);}
      col+=uSpawnCol[i]*sh*fade*.03*uStep;}}
  if(uStars>.02){vec2 cell=floor(uv/uTexel*.5);float h=fract(sin(dot(cell*.0173+floor(t*2.)*.731,vec2(12.9898,78.233)))*43758.5453);
    col+=step(1.-.0009*(.3+uDensity),h)*(.05+.06*uGlow)*uStep*uStars*pal(h*917.);}
  gl_FragColor=vec4(min(col,vec3(4.)),1.);
}`;
// What fingers do, kept as a small picture of its own: R,G how far each spot is pushed, B how recently it was touched.
// uSeg: where each finger went since the last frame. uVel: its movement, size, and strength.
const FEEL_FS = `uniform sampler2D uPrev;uniform vec2 uTexel;uniform vec4 uSeg[4],uVel[4];uniform float uMode,uKeep,uWarm,uHeat,uDt,uSide;
void main(){vec4 s=texture2D(uPrev,v)*.72+(texture2D(uPrev,v+vec2(uTexel.x,0.))+texture2D(uPrev,v-vec2(uTexel.x,0.))+texture2D(uPrev,v+vec2(0.,uTexel.y))+texture2D(uPrev,v-vec2(0.,uTexel.y)))*.07;
  vec2 p=(v-.5)*vec2(uAspect,1.),d=(s.xy-.50196)*uKeep;float h=max(s.z*uWarm-.0015,0.);
  for(int i=0;i<4;i++){vec4 g=uSeg[i],w=uVel[i];if(w.w<.001)continue;
    vec2 ba=g.zw-g.xy,r=p-g.xy;r-=ba*clamp(dot(r,ba)/max(dot(ba,ba),1e-6),0.,1.);
    float l=length(r)+1e-4,f=exp(-l*l*w.z)*w.w;vec2 m=w.xy;
    if(uMode<.5) d+=m*f;                                                        // pull it along like taffy
    else if(uMode<1.5) d+=vec2(-r.y,r.x)*f*uDt*8.*uSide+m*f*.35;                // whirlpool
    else if(uMode<2.5) d+=r*f*uDt*7.+m*f*.3;                                    // magnifying bubble
    else if(uMode<3.5) d-=r*f*uDt*9.-m*f*.25;                                   // draw everything in
    else if(uMode<4.5){vec2 n=vec2(-m.y,m.x)/(length(m)+1e-4);d+=m*f*1.5*sin(dot(p,n)*48.);}   // comb, like marbled paper
    else if(uMode<5.5){vec2 c=floor(p*10.);d+=(vec2(hash(c+3.),hash(c+17.))-.5)*f*uDt*2.6+m*f*.2;}   // break into tiles
    else if(uMode<6.5) d+=m*f*.3;                                               // smear time
    else if(uMode<7.5) d+=m*f*.5;                                               // paint
    else d+=r/l*sin(l*62.-uTime*13.)*f*uDt*.9;                                  // rings of water
    h+=f*uHeat*uDt;}
  float dl=length(d);d*=min(1.,.32/max(dl,1e-4));gl_FragColor=vec4(d+.50196,min(h,1.),1.);
}`;
// the soft glow, gathered once on a small texture
const BLOOM_FS = `uniform sampler2D uSim;uniform vec2 uTexel;uniform float uR;
void main(){vec3 b=vec3(0.);
  for(int i=0;i<12;i++){float a=float(i)*.5236+.26;float k=i<6?1.:2.3;b+=texture2D(uSim,v+vec2(cos(a),sin(a))*uTexel*uR*k).rgb;}
  gl_FragColor=vec4(b/12.,1.);
}`;
const DISPLAY_FS = `uniform sampler2D uFeel;uniform float uFeelOn,uTint,uZoom;uniform vec3 uTouchC;uniform vec4 uTouch[6];uniform float uTouchAmp;
uniform sampler2D uSim,uBloom,uField,uImg;uniform vec3 uImgView;uniform float uImgAmt,uImgAsp,uGlow,uRipple,uSat,uExpo,uSwell,uKick;uniform vec3 uBack;
// fill the screen with the photo, looking at uImgView: across, up, zoom. Never past the photo's edge.
vec2 cover(vec2 uv,float ia){float s=uAspect/ia;vec2 c=uv-.5;if(s>1.)c.y/=s;else c.x*=s;vec2 h=(s>1.?vec2(1.,1./s):vec2(s,1.))*.5/uImgView.z;return c/uImgView.z+clamp(uImgView.xy,h,1.-h);}
// Keep every bright area colorful and none of it glaring: where light piles up, pull it away from white, then roll it off
uniform float uVivid;
vec3 grade(vec3 c){
  float mx=max(max(c.r,c.g),c.b)+1e-4,mn=min(min(c.r,c.g),c.b),s=(mx-mn)/mx;
  float want=uVivid*smoothstep(.1,.5,mx);
  c=mix(c,pal(mx*.6+uTime*.01)*mx*1.3,(1.-smoothstep(.04,.24,s))*smoothstep(.1,.4,mx)*.75);
  mx=max(max(c.r,c.g),c.b)+1e-4;mn=min(min(c.r,c.g),c.b);s=(mx-mn)/mx;
  c=max(mx-(mx-c)*clamp(want/max(s,.05),1.,4.),0.);
  float l=luma(c)+1e-4,l2=l<.22?l:.22+.2*(1.-exp(-(l-.22)/.2));c*=l2/l;
  mx=max(max(c.r,c.g),c.b)+1e-4;float m2=mx<.5?mx:.5+.28*(1.-exp(-(mx-.5)/.28));
  return c*m2/mx;
}
void main(){
  vec2 as=vec2(uAspect,1.),uv=(v-.5)*(1.-uKick*.034)/uZoom+.5,pr=(v-.5)*as;float t=uTime,tl=0.,heat=0.;
  if(uFeelOn>.5){vec4 fe=texture2D(uFeel,v);heat=clamp(fe.z,0.,1.);uv-=(fe.xy-.50196)/as/uZoom;}
  if(uTouchAmp>0.){vec2 td=vec2(0.);
    for(int i=0;i<6;i++){vec4 tc=uTouch[i];if(tc.z<4.){vec2 d=pr-tc.xy;float dl=length(d)+1e-3;float ring=tc.z*.5;
      td+=d/dl*sin((dl-ring)*75.)*exp(-abs(dl-ring)*12.)*exp(-tc.z*1.5)*tc.w;}}
    uv+=td*.007*uTouchAmp/as;tl=(td.x+td.y)*.06;}
  // dream ripples: a wandering, water-like shimmer with no center
  vec2 w1=sin(pr.yx*vec2(5.3,4.1)+vec2(t*.5,-t*.43))+.6*sin(pr*vec2(7.9,9.1)+vec2(-t*.31,t*.37));
  vec2 rd=sin(pr*vec2(8.,7.)+w1*3.1+vec2(t*1.2,-t))*.7;
  uv+=rd*uRipple*.007/as;
  vec3 col=texture2D(uSim,uv).rgb+texture2D(uBloom,uv).rgb*uGlow*1.15;
  float mx=max(max(col.r,col.g),col.b)+1e-4;col*=(1.-exp(-mx*uExpo))/mx;
  col=max(mix(vec3(luma(col)),col,uSat),0.);
  col*=1.+(rd.x+rd.y)*uRipple*.05+tl+uSwell;
  if(uImgAmt>.002){vec2 p=(uv-.5)*as;
    vec2 iw=vec2(fbm3(p*1.1+vec2(t*.02,0.)),fbm3(p*1.1+vec2(4.,-t*.02)))-.5;
    vec3 im=texture2D(uImg,cover(uv+iw*.035,uImgAsp)).rgb;float li=luma(im);
    vec3 tint=mix(im,pal(li*1.2+t*.01)*(.2+1.1*li),.62);
    float mk=smoothstep(.3,.6,fbm3(p*1.5+iw*1.5+vec2(-t*.013,t*.009))+.16*exp(-dot(p,p)*5.));
    col*=1.-.6*mk*uImgAmt;   // hush the colors behind, so faces come through
    col=mix(col,1.-(1.-col)*(1.-tint),clamp(mk*uImgAmt*(.52+.7*li),0.,.88));
  }
  col+=uBack*(.5+2.4*texture2D(uField,uv).a*texture2D(uField,uv).a+.8*smoothstep(.2,.8,texture2D(uField,uv).b))*(1.-clamp(luma(col)*2.2,0.,1.));
  col=mix(col,uTouchC*(.10+2.3*luma(col)),heat*uTint*.85)+uTouchC*heat*heat*uTint*.05;
  vec2 vu=v-.5;col=grade(col*(1.-dot(vu,vu)));
  col+=(hash(v*vec2(1013.,997.)+fract(t*7.)*31.)-.5)*.018;
  gl_FragColor=vec4(max(col,0.),1.);
}`;
const COPY_FS = `uniform sampler2D uT;void main(){gl_FragColor=texture2D(uT,v);}`;
function glProg(fs, vs = VS, head = ''){
  const sh = (type, src) => { const x = gl.createShader(type); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, head + (fs === DOT_FS ? 'precision highp float;' : COMMON) + fs));
  ['p', 'a', 'b'].forEach((n, i) => gl.bindAttribLocation(pr, i, n)); gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
  const c = {}, L = n => (n in c) ? c[n] : (c[n] = gl.getUniformLocation(pr, n));
  return { pr, m4: (n, a) => gl.uniformMatrix4fv(L(n), false, a), gl4: (n, a, b, x, y) => gl.uniform4f(L(n), a, b, x, y), v4a: (n, a) => gl.uniform4fv(L(n), a), v3a: (n, a) => gl.uniform3fv(L(n), a), f: (n, x) => gl.uniform1f(L(n), x), v2: (n, x, y) => gl.uniform2f(L(n), x, y), v3: (n, a) => gl.uniform3f(L(n), a[0], a[1], a[2]), i: (n, x) => gl.uniform1i(L(n), x) };
}
function glInit(){
  const cv = $('#tripCv');
  gl = cv.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
  if (!gl) return false;
  gl.getExtension('OES_standard_derivatives');
  try { fieldP = glProg(FIELD_FS); simP = glProg(SIM_FS); feelP = glProg(FEEL_FS); bloomP = glProg(BLOOM_FS); dispP = glProg(DISPLAY_FS); copyP = glProg(COPY_FS); } catch (e) { console.error(e); return false; }
  const quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  texType = gl.UNSIGNED_BYTE; floorAmt = 1.2 / 255;
  const hf = gl.getExtension('OES_texture_half_float'), lin = gl.getExtension('OES_texture_half_float_linear');
  gl.getExtension('EXT_color_buffer_half_float');
  if (hf && lin){
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 4, 4, 0, gl.RGBA, hf.HALF_FLOAT_OES, null);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE){ texType = hf.HALF_FLOAT_OES; floorAmt = .0004; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.deleteFramebuffer(fb); gl.deleteTexture(t);
  }
  return true;
}
function makeTarget(w, h, type = texType){
  const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
  [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]].forEach(([k, v]) => gl.texParameteri(gl.TEXTURE_2D, k, v));
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, type, null);
  const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  return { tex, fb, w, h };
}
// Photos for the visuals, all from Wikimedia Commons under licenses that allow changes. Only ones where you can clearly see people.
// views: where to look in the photo (across, down, zoom, how often), since a phone shows only about a third of a wide picture at a time.
const PHOTOS = [
  { url: 'photos/band-1970.jpg?v=1', title: 'The Grateful Dead, 1970', artist: 'Herb Greene', license: 'Public domain', page: 'https://commons.wikimedia.org/wiki/File:Grateful_Dead_(1970)_(high_quality).png', views: [[.51, .5, 1, 3], [.22, .55, 1.15, 3], [.8, .5, 1, 3]] },
  { url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/06/Red_Rocks_Amphitheater_with_deadheads_waiting_to_start_taken_8-11-1987.jpg/960px-Red_Rocks_Amphitheater_with_deadheads_waiting_to_start_taken_8-11-1987.jpg', title: 'Red Rocks Amphitheatre, 8/11/87', artist: 'Mark L. Knowles', license: 'CC BY-SA 3.0', page: 'https://commons.wikimedia.org/wiki/File:Red_Rocks_Amphitheater_with_deadheads_waiting_to_start_taken_8-11-1987.jpg', views: [[.43, .8, 1.55, 3], [.5, .7, 1.12, 3], [.68, .8, 1.5, 2]] },
  { url: 'photos/warfield-1.jpg?v=1', title: 'The Warfield, 10/9/80, photo 1', artist: 'Chris Stone, gratefulphoto.com', license: 'CC BY-SA 2.0', page: 'https://commons.wikimedia.org/wiki/File:Grateful_Dead_at_the_Warfield-01.jpg', views: [[.17, .5, 1, 1], [.17, .72, 1.45, 1], [.57, .6, 1.1, .5], [.78, .45, 1.15, .5], [.35, .3, 1.5, .1]] },
  { url: 'photos/warfield-3.jpg?v=1', title: 'The Warfield, 10/9/80, photo 2', artist: 'Chris Stone, gratefulphoto.com', license: 'CC BY-SA 2.0', page: 'https://commons.wikimedia.org/wiki/File:Grateful_Dead_at_the_Warfield-03.jpg', views: [[.19, .45, 1.15, .5], [.77, .5, 1.15, .5], [.47, .42, 1.2, .1]] },
  { url: 'photos/newhaven-1980.jpg?v=1', title: 'Jerry Garcia, New Haven, 5/10/80', artist: 'Carl Lender (cropped)', license: 'CC BY 2.0', page: 'https://commons.wikimedia.org/wiki/File:Grateful_Dead_-_Jerry_Garcia.jpg', views: [[.48, .5, 1, 1], [.52, .25, 1.4, 1]] },
  { url: 'photos/kinetic-1969.jpg?v=1', title: 'Kinetic Playground, 7/5/69', artist: 'Lvaughn7', license: 'CC BY-SA 4.0', page: 'https://commons.wikimedia.org/wiki/File:Grateful_Dead_at_the_Kinetic_Playground.jpg', views: [[.5, .4, 1.1, 1], [.85, .3, 1.4, 1], [.8, .4, 1.1, .5]] },
];
let photoDeck = [], photoLast = null, photoFails = 0;
// Every view gets a turn, in random order, before any comes back: favorites (3) three times a round, rare ones (.1) about one round in ten.
// The same photo rarely comes up twice in a row.
function dealPhoto(){
  if (!photoDeck.length) photoDeck = PHOTOS.flatMap(p => p.views.flatMap(view => { const n = view[3] || 1; return Array.from({ length: n < 1 ? +(Math.random() < n) : n }, () => ({ p, view, r: Math.random() })); })).sort((a, b) => a.r - b.r);
  // if one photo is about to outnumber the rest of the round, it goes next, so repeats don't pile up at the end
  const left = new Map(); photoDeck.forEach(x => left.set(x.p, (left.get(x.p) || 0) + 1));
  let i = photoDeck.findIndex(x => x.p !== photoLast && left.get(x.p) * 2 > photoDeck.length); if (i < 0) i = photoDeck.findIndex(x => x.p !== photoLast); if (i < 0) i = 0;
  const x = photoDeck.splice(i, 1)[0]; photoLast = x.p; return x;
}
function nextPhoto(){
  if (trip.imgLoading) return; trip.imgLoading = true;
  const { p: ph, view } = dealPhoto(), im = new Image(); im.crossOrigin = 'anonymous';
  im.onload = () => {
    try {
      const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
      [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]].forEach(([k, v]) => gl.texParameteri(gl.TEXTURE_2D, k, v));
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, im);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      if (trip.img) gl.deleteTexture(trip.img.tex);
      trip.img = { tex, asp: im.naturalWidth / im.naturalHeight, view };
    } catch {}
    trip.imgLoading = false; photoFails = 0;
  };
  im.onerror = () => { trip.imgLoading = false; if (++photoFails < 4) nextPhoto(); };
  im.src = ph.url;
}
function renderPhotoCredits(){
  const el = $('#photoCredits'); if (!el) return;
  const list = PHOTOS;
  el.innerHTML = list.map(p => `<li><a class="link" href="${esc(p.page)}" target="_blank" rel="noopener">${esc(p.title)}</a> by ${esc(p.artist)}, ${esc(p.license)}</li>`).join('');
}
function tripResize(){
  const cv = $('#tripCv'), r = $('#tripBox').getBoundingClientRect();
  tripSize = { w: r.width, h: r.height };
  // The picture is all soft light, so it doesn't need every pixel of a sharp screen. Slower devices step down further (see tripPace).
  const q = trip.quality, area = Math.max(1, r.width * r.height), sharp = Math.min(devicePixelRatio || 1, 1.5, Math.sqrt(1.1e6 / area)) * q;
  cv.width = Math.max(2, Math.round(r.width * sharp)); cv.height = Math.max(2, Math.round(r.height * sharp));
  trip.asp = cv.width / cv.height;
  const ss = Math.min(.62, Math.sqrt(210000 * q / (cv.width * cv.height)));
  const sw = Math.max(2, Math.round(cv.width * ss)), sh = Math.max(2, Math.round(cv.height * ss));
  if (simA && simA.w === sw && simA.h === sh) return;
  const a = makeTarget(sw, sh), b = makeTarget(sw, sh);
  if (simA){
    gl.bindFramebuffer(gl.FRAMEBUFFER, a.fb); gl.viewport(0, 0, sw, sh); gl.useProgram(copyP.pr);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, simA.tex); copyP.i('uT', 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    [simA, simB, field, bloom].forEach(t => { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); });
  }
  simA = a; simB = b; trip.fieldFresh = false;
  [feelA, feelB].forEach(t => { if (t){ gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); } });
  const fh = trip.asp > 1 ? 110 : Math.round(110 / trip.asp), fw = Math.max(2, Math.round(fh * trip.asp)); feelA = makeTarget(fw, fh); feelB = makeTarget(fw, fh);
  [feelA, feelB].forEach(t => { gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.clearColor(.50196, .50196, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); });
  field = makeTarget(Math.ceil(sw / 2), Math.ceil(sh / 2)); bloom = makeTarget(Math.ceil(sw / 3), Math.ceil(sh / 3));
  sizeLook();
}
// If frames keep arriving late, draw fewer pixels
function tripPace(gap){
  if (gap > .25) return;
  trip.gap = (trip.gap || .016) * .97 + gap * .03;
  if (++trip.paced < 150) return;
  if (trip.gap > .024 && trip.quality > .5){ trip.quality = Math.max(.5, trip.quality * .8); trip.paced = 0; trip.gap = .016; tripResize(); }
}
/* ---------- looks: pictures from my other visualizers, redrawn light enough to run beside the music ----------
   Culture: caves and creatures you travel through, and stacked paper-like layers. Umwelt: four-dimensional forms made of
   threads and motes. High Strung: strings over a mountain lake. Wave field: a sea of dots with time smear. Driftfield itself.
   Each draws into a small texture; Driftfield's current then carries and smears it. */
const LOOK_GLSL = `uniform vec4 uB,uK,uJ;uniform vec3 uBack,uCam;uniform float uS,uPxH;uniform vec2 uSteer;
#define gT uTime
#define gN floor(3.+uJ.w*4.)
#define v_thick uK.x
#define v_detail (uK.y*1.4+.2)
#define v_sway (uK.z*1.4+.4)
#define v_warp uK.w
float gM;
float h1(float n){return fract(sin(n*12.9898+uS)*4375.85);}
vec3 h3(vec3 c){c=mod(c,64.);float n=dot(c,vec3(1.,17.3,43.7));return vec3(h1(n),h1(n+5.1),h1(n+9.7));}
float smin(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
float smax(float a,float b,float k){return -smin(-a,-b,k);}
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float beat(float i){i=mod(i,4.);return i<.5?uB.x:i<1.5?uB.y:i<2.5?uB.z:uB.x*.7;}
float deep(float z){return .5-.5*cos(z*.2244);}
`;
const CAVES = {
  hollow: `float world(vec3 p){float L=deep(p.z);vec3 q=p*.80+.42*sin(p.yzx*1.15+gT*.22+uS)+.16*sin(p.zxy*2.7-gT*.17);
float g=dot(sin(q*1.25),cos(q.zxy*1.25)),f=dot(sin(q*4.3+uS),cos(q.yzx*4.3));gM=f*.10+g*.9;
return (abs(g+.25*sin(p.z*.4+uS))-.02-.12*L-.16*v_thick-.10*uB.x)*.46+f*.022*v_detail;}`,
  roe: `vec4 cell(vec3 p,float s,float o){vec3 c=floor(p/s),h=h3(c+o);vec3 f=(fract(p/s)-.5-(h-.5)*.36)*s;return vec4(f,h.x);}
float world(vec3 p){vec3 w=p+.62*sin(p.yzx*.62+uS+vec3(0.,1.7,3.9))+.10*sin(p.yzx*2.1+gT*.5);vec4 a=cell(w,2.2,0.),b=cell(w+1.1,1.15,11.);
float r=.30+.16*v_thick+.34*a.w+.20*beat(floor(a.w*4.));float d=length(a.xyz*vec3(1.,1.+.3*sin(a.w*20.),1.))-r;gM=length(a.xyz)*.8+a.w;
float e=length(b.xyz)-(b.w>.45?.08+.15*b.w+.06*uB.z:-.3);d=smin(d,e,.24)+.010*v_detail*sin(p.x*13.+gT)*sin(p.y*13.)*sin(p.z*13.);return min(d,.5)*.62;}`,
  vessel: `float world(vec3 p){float L=deep(p.z),cz=uCam.z;p.xy+=.95*(vec2(sin(p.z*.36+uS),cos(p.z*.29+uS))-vec2(sin(cz*.36+uS),cos(cz*.29+uS)));
float a=atan(p.y,p.x),r=length(p.xy),z=p.z,R=1.45+.25*sin(z*.8+uS)-.10*v_sway*sin(z*1.1-gT*1.1)-.30*uB.x*(.5+.5*sin(z*2.2-gT*2.));
float fold=(.12+.34*v_thick)*pow(.5+.5*sin(z*2.6+.7*sin(a*2.+uS)+.4*sin(a*3.-gT*.3)),2.5);
float w=pow(max(0.,.5+.5*sin(a*gN*3.+1.2*sin(z*1.7)))*(.5+.5*sin(z*9.+sin(a*4.)*1.5)),2.)*(.05+.24*L+.12*uB.z)*v_detail;gM=fold*2.2+a*.1;return (R-fold-w-r)*.50;}`,
  thicket: `float stalks(vec3 p,float o){vec2 g=p.xz/1.35,c=floor(g),f=fract(g)-.5;vec3 h=h3(vec3(c,o));f=(f-(h.xy-.5)*.34)*1.35;
float H=.55+1.25*h.z+.25*beat(floor(h.x*4.)),y=clamp(p.y/H,0.,1.1);f-=y*y*(.24+uB.y*.25)*v_sway*vec2(sin(gT*.7+h.x*6.3+p.z*.3),cos(gT*.55+h.y*6.3));
float l=length(f),s=max(l-(.03+.05*v_thick+.10*exp(-p.y*3.5)),p.y-H),r=.12+.13*h.y+.12*beat(floor(h.x*4.));vec3 k=vec3(f.x,(p.y-H)*(h.x>.45?1.9:.85),f.y);
return smin(s,(length(k)-r*(h.x>.45?1.5:1.))*.72,.10);}
float world(vec3 p){gM=p.y*.35+.06*sin(p.x*3.);float L=deep(p.z),u=.16*sin(p.x*1.1+uS)*sin(p.z*.9);float a=p.y+1.45+u,b=2.05-L*.45-p.y-u;
float d=smin(a,stalks(vec3(p.x,a,p.z),0.),.28);d=min(d,smin(b,stalks(vec3(p.x+.7,b,p.z+.6),7.),.28));return min(d,.42)*.72;}`,
  folds: `float world(vec3 p){float L=deep(p.z),sp=2.3,id=floor(p.z/sp+.5),z=p.z-id*sp,m=mod(id,61.);
float w=(.34+.3*uB.x)*sin(p.x*1.5+m*2.1+gT*.45)*cos(p.y*1.3+m*1.3-gT*.2)*(.5+.5*v_sway)+.07*v_detail*sin(p.x*4.6+p.y*2.7+m+gT*.8)*(1.+uB.y);
vec2 q=p.xy*(.85+.3*L)+m*3.1+uS;q+=.7*sin(q.yx*1.3+m+gT*.12);float hf=sin(q.x)+sin(q.y),curl=.55*smoothstep(-.8,.25,hf);
float d=abs(z-w-curl*sin(m*2.4))-.014-.05*v_thick;d=smax(d,(hf-.02)*.34,.07);gM=hf*.8+m*.3;return min(d,sp*.5-abs(z)+.10)*.58;}`,
  roots: `float world(vec3 p){vec3 q=p+.55*sin(p.yzx*.75+uS+gT*.10*v_sway)+.18*sin(p.zxy*2.1+uS);float s=2.5;vec3 a=(fract(q/s)-.5)*s,b=(fract(q/s+.37)-.5)*s;float r=.07+.18*v_thick+.10*uB.x,k=.05*v_detail;
float x=length(a.xy)-r*(1.+.3*sin(q.z*2.3))-k*sin(q.z*7.+atan(a.y,a.x)*3.),y=length(b.yz)-r*.75*(1.+.3*sin(q.x*2.7)),z=length(vec2(a.x,b.z))-r*.5;
float d=smin(smin(x,y,.42),z,.34);vec3 n=(fract(q/s+.18)-.5)*s;d=smin(d,length(n)-.10-.22*uB.z,.3);gM=.25*sin(q.x*1.7)+.25*sin(q.y*1.9)+.2*sin(q.z*1.6);return min(d,.6)*.58;}`
};
const CAVE_MAIN = `
float map(vec3 p0){vec3 r=p0-uCam;r.xy=rot((uJ.x-.5)*.26*r.z)*r.xy;vec3 p=uCam+r;p+=v_warp*.35*sin(p.yzx*1.6+uS+gT*.3);
return smax(world(p),.52-length(r),.34);}
void main(){vec2 s=(v-.5)*2.;s=uAspect>1.?vec2(s.x*uAspect,s.y):vec2(s.x,s.y/uAspect);s=rot(sin(gT*.05+uS)*.5)*s-uSteer*1.5;
vec3 rd=normalize(vec3(s+.25*vec2(sin(gT*.13),cos(gT*.11)),1.05+uJ.y*.45));float t=.12;
for(int i=0;i<38;i++){float h=map(uCam+rd*t);if(h<.004*(1.+t)||t>11.)break;t+=h*1.12;}
vec3 fog=uBack*(1.1+.8*pow(max(rd.z,0.),5.))+pal(.6)*uB.w*.05,col=fog;
if(t<11.){vec3 p=uCam+rd*t;vec2 e=vec2(1.,-1.)*(.004+.002*t);
vec3 n=normalize(e.xyy*map(p+e.xyy)+e.yyx*map(p+e.yyx)+e.yxy*map(p+e.yxy)+e.xxx*map(p+e.xxx));float ao=clamp(map(p+n*.3)/.26,0.,1.),ring=gM,L=deep(p.z);
vec3 q=p*2.6+uS;q+=.7*sin(q.yzx*1.6);float f=sin(q.x)*sin(q.y)+sin(q.z)*.6;
vec3 c=pal(.12+.45*clamp(L+.15*f,0.,1.)+.25*sin(p.x*.5+uS));c=mix(c,c*.25,(1.-smoothstep(0.,.12,abs(f-.1)))*.6*uK.y);
c=mix(c,pal(.8),.55*smoothstep(.1,.95,sin(ring*(10.+30.*uJ.z)+gT*.4))*uK.w);
vec3 l=normalize(vec3(cos(uS),.8,-.5));float dif=max(0.,(dot(n,l)+.45)/1.45),nv=max(0.,-dot(n,rd));
c*=(.10+.95*dif*dif)*(.18+.82*ao);c+=pal(.5+.2*L)*pow(1.-nv,3.)*(.35+.9*uB.y)*ao;
float band=.5+.5*sin(p.z*1.7-gT*1.5);c+=pal(.95)*uB.x*.35*band*band*ao+pal(.35)*uB.z*.3*pow(max(0.,dot(reflect(rd,n),l)),8.);
col=mix(c,fog,1.-exp(-t*t*.030));}
gl_FragColor=vec4(col,1.);}`;
const SHEETS = {
  membrane: `float sheet(vec2 q,float id,float dep){q=q*1.25+id*vec2(3.7,1.9);for(int j=0;j<4;j++){float k=1.+float(j)*.62;q+=sin(q.yx*k+vec2(gT*.4,-gT*.3)+float(j)*2.1)/k*(.45+v_warp*.6);q=rot(.55)*q;}gM=.5*(sin(q.x)+sin(q.y));return gM-.12+.35*(v_thick-.5);}`,
  strata: `float sheet(vec2 q,float id,float dep){float x=q.x*.9+id*4.3+.15*gT*(mod(id,2.)<.5?.3:-.2),h=(.30+.3*beat(id))*sin(x)+.17*sin(x*2.3+id+gT*.2*v_sway)+.07*v_detail*sin(x*5.7-gT*.35)+(.03+.06*uB.z)*v_detail*sin(x*13.);
float y=q.y-(.55+dep*.62)*1.25*(-.66+.17*dep);y+=v_warp*.35*sin(x*1.6+q.y*2.4+gT*.25);gM=(h-y)*.35;return (h-y)*.8+(v_thick-.5)*.2;}`,
  weave: `float sheet(vec2 q,float id,float dep){q=rot(id*1.9+.1*sin(gT*.1))*q*1.1+id*2.3;q.y+=(.40+.2*beat(id))*sin(q.x*1.1+id+gT*.22*v_sway)+.32*v_warp*sin(q.x*2.9-gT*.3);float n=q.y*1.6,c=floor(n+.5),f=n-c;float w=.13+.20*v_thick+.07*sin(q.x*2.+c*2.4+gT*.4)+.10*beat(c);gM=f*.8+.02*v_detail*sin(q.x*20.);return (w-abs(f))*1.1;}`,
  lichen: `float sheet(vec2 q,float id,float dep){q=q*1.15+id*3.3+v_warp*.3*sin(q.yx*2.);float best=-1.;gM=0.;for(int i=0;i<2;i++){vec2 o=q+float(i)*.53,c=floor(o),f=fract(o)-.5;vec3 h=h3(vec3(c,id+float(i)*7.));f-=(h.xy-.5)*.35;float a=atan(f.y,f.x),r=length(f);
float R=(.18+.24*h.z)*(1.+.12*sin(gT*.4+h.x*6.3)+.35*beat(floor(h.y*4.)))*(1.+.13*sin(a*floor(4.+h.x*5.)+h.y*6.)+.05*v_detail*sin(a*13.+gT*.2));float d=(h.x>.18-v_thick*.15?R-r:-.5)*2.;if(d>best){best=d;gM=r*1.7;}}return best;}`
};
const SHEET_MAIN = `
void main(){vec2 p=(v-.5)*vec2(uAspect,1.)/min(uAspect,1.);p=rot(uS+gT*.02)*p/(.75+uJ.y*.4);float zm=uCam.z*.42,z0=floor(zm),fz=zm-z0;vec3 fog=uBack*1.2,col=fog*.8;
for(int i=5;i>=0;i--){float f=float(i),dep=f-fz+.55,id=mod(f+z0,64.),near=smoothstep(.12,.62,dep);if(near<.01)continue;float b=beat(id);
vec2 q=rot((uJ.x-.5)*.5*dep)*(p-uSteer*(1.1-.17*dep)-.12*vec2(sin(gT*.17),cos(gT*.13))*(1.-1./(1.+dep*.5)))*(.55+dep*.62)*1.25;
float d=sheet(q,id,dep)+b*.14,ring=gM,al=smoothstep(0.,fwidth(d)*1.5+.006,d)*near,far=clamp(dep/5.5,0.,1.);
col*=1.-.55*smoothstep(-.30,.02,d)*near;
vec3 c=pal(fract(id*.5)*.45+.12*sin(id*2.4)+.05*ring);c=mix(c,c*.3,.6*smoothstep(-.1,.7,sin(ring*(10.+34.*uJ.z)+sin(ring*8.)*1.5))*uK.y);
c=mix(c,pal(.8+id*.1),smoothstep(.55,.95,sin(q.x*3.+2.*sin(q.y*2.+id))*sin(q.y*3.+id))*.6*uK.w);
vec2 gr=vec2(dFdx(d),dFdy(d));gr/=length(gr)+1e-4;float side=dot(gr,-vec2(cos(uS),sin(uS))),lip=exp(-d*d*60.);
c*=.32+.55*smoothstep(0.,.7,d)+.4*side*lip+.8*b;c*=1.-.45*far;c+=pal(.5+id*.13)*(.35+.8*uB.y)*smoothstep(.06,0.,abs(d-.02));
c=mix(c,fog,far*far*.85);col=mix(col,c,al);}
gl_FragColor=vec4(max(col,0.),1.);}`;
const STRINGS_FS = `uniform vec4 uStr[6];
vec3 sky(vec2 p){float h=p.y;vec3 c=mix(pal(.08)*.42,uBack*1.1,smoothstep(0.,.55,h));
float ax=p.x*1.4+noise(vec2(p.x*1.5+uS,gT*.12))*1.6,band=.24+.10*sin(ax*1.7+gT*.15),a=exp(-max(h-band,0.)*6.)*smoothstep(band-.07,band+.03,h);
a*=.25+.75*pow(noise(vec2(ax*11.,gT*.6)),1.5);c+=a*mix(pal(.35),pal(.7),smoothstep(0.,.3,h-band))*(.35+.8*uB.w+.7*uB.y);
vec2 g=p*46.,id=floor(g),f=fract(g)-.5;float r=hash(id+7.);c+=step(.93,r)*smoothstep(.16,0.,length(f))*(.25+1.1*uB.z*step(.96,r))*pal(r*9.)*smoothstep(.08,.3,h);
float m1=.12+.07*sin(p.x*2.3+uS)+.045*sin(p.x*5.1+uS*2.)+.03*abs(sin(p.x*11.+uS)),m2=.05+.04*sin(p.x*3.7+uS*3.)+.012*sin(p.x*37.);
c=mix(c,mix(pal(.2)*.22,uBack,.4),smoothstep(.004,-.004,h-m1));return mix(c,uBack*.45,smoothstep(.004,-.004,h-m2));}
void main(){vec2 p=(v-.5)*vec2(uAspect,1.);vec3 c;float H=-.20+.1*(uJ.y-.5);
if(uJ.x<.62){vec2 q=vec2(p.x,p.y-H);if(q.y>0.)c=sky(q);else{float d=-q.y;q.x+=(noise(vec2(p.x*7.,d*60.-gT*1.6))-.5)*(.02+.12*d)*(1.+2.*uB.x);q.y=d*1.05+(noise(vec2(p.x*9.+4.,d*48.+gT*1.2))-.5)*.08*(.3+d*3.);
c=sky(abs(q))*.75;c+=pal(.45)*uB.x*.28*pow(.5+.5*sin(length(vec2(p.x,d*3.4))*42.-gT*7.),6.)*exp(-d*3.);}}
else c=mix(uBack*1.2,pal(.1)*.3,.5+.5*sin(length(p)*5.-gT*.4+3.*noise(p*2.+gT*.1)));
for(int i=0;i<6;i++){vec4 s=uStr[i];float fi=float(i),x,y;
if(uJ.x<.62){x=(p.x/max(uAspect,.6)+.5);y=p.y-(.36-fi*.075+(uK.x-.5)*.25*(p.x));}
else if(uJ.x<.82){x=p.y+.5;y=p.x-(fi-2.5)*.15*min(uAspect,1.)*(1.+(uK.x-.5)*p.y);}
else{x=atan(p.y,p.x)/6.28318+.5;y=length(p)/min(uAspect,1.)-(.10+fi*.065);}
float A=s.x*.034,e=sin(x*3.14159*s.z),dy=A*e*sin(s.y),w=.0016+.0011*fi,l=abs(y-dy);
c+=pal(.15+fi*.14)*(smoothstep(w*2.4,w*.6,l)*(.45+1.1*s.x)+exp(-l*l*2600.)*.75*s.x+smoothstep(A*abs(e)+.004,A*abs(e)*.4,abs(y))*.30*s.x);}
gl_FragColor=vec4(c,1.);}`;
// Wave field: a sheet of dots, or the same sheet rolled into a tunnel or a globe. uJ.z is how far time is smeared.
const WAVES_VS = `attribute vec4 a;varying vec4 vC;
void main(){float N=1.+uK.x*1.4;vec2 q=a.xy*17.;float s=hash(a.xy*91.);float tt=gT*2.2+uJ.z*7.*(sin(a.x*2.3+uS)+sin(a.y*1.9-gT*.13));float fr=(.16+.16*uK.y),l=length(q);
float h=sin(q.x*fr*N+tt)*cos(q.y*fr*.8*N+tt*.7)+.5*sin(l*fr*1.3*N-tt*1.4);h*=.55+.5*uB.y+.35*uB.w;h+=1.3*uB.x*exp(-pow((l/17.-fract(gT*.55)*1.2)*5.,2.))+uB.z*(s>.86?1.1*s:0.);
vec3 P;float lay=uJ.x;
if(lay<.5){P=vec3(a.x*2.7,-.62+h*.20,a.y*2.7);float an=gT*.05+uS-uSteer.x*1.6;P.xz=rot(an)*P.xz;P.yz=rot(.42+.3*uJ.y-uSteer.y*.6)*P.yz;P.z+=2.9;}
else if(lay<.78){float an=a.x*3.14159,z=fract(a.y*.5+.5-gT*.045)*7.;float R=1.05-h*.20;P=vec3(cos(an+z*.25*(uK.w-.5))*R,sin(an+z*.25*(uK.w-.5))*R,z+.15);}
else{float th=a.x*3.14159,ph=a.y*1.5708,R=1.+h*.24;P=R*vec3(cos(ph)*cos(th),sin(ph),cos(ph)*sin(th));P.xz=rot(gT*.16-uSteer.x*2.4)*P.xz;P.yz=rot(.5*sin(gT*.09)+.3+uSteer.y*2.)*P.yz;P.z+=2.5;}
float f=1.5;vec2 sc=P.xy*f/max(P.z,.05);sc/=uAspect>1.?vec2(uAspect,1.):vec2(1.,1./uAspect);gl_Position=vec4(sc,0.,1.);if(P.z<.12)gl_Position=vec4(3.);
float k=clamp(h*.4+.5,0.,1.);gl_PointSize=clamp(uPxH*(uJ.x>.78?.6:1.)*(.0075+.012*k)*(1.+.8*uB.x*k)*(2.6/max(P.z,.3)),1.5,26.);
vC=vec4(pal(k*.7+uJ.w+.15*sin(tt*.1+a.x*2.))*(.25+.85*k),smoothstep(6.5,2.,P.z)*smoothstep(.12,.7,P.z)*(uJ.x>.78?smoothstep(2.7,1.6,P.z)*.42:1.));}`;
// Umwelt: threads and motes strung along shapes from four dimensions, turning through one another
const MOTES_VS = `attribute vec4 a;attribute vec2 b;uniform mat4 uR4;uniform vec4 uPul;uniform float uLine,uDen;varying vec4 vC;
void main(){vec4 q=uR4*a;vec3 g=q.xyz*(2.3/(2.3-q.w));float r=length(g)+1e-4;
g+=g/r*(.20*uB.y*sin(g.y*5.+gT*2.)+.12*uB.z*sin(r*14.-gT*4.)+.16*uB.x);
float hot=0.;for(int i=0;i<2;i++){vec2 u=i==0?uPul.xy:uPul.zw;float k=(r-u.x)*5.;hot+=u.y*exp(-k*k);}g+=g/r*hot*.18;
g+=.06*uK.z*vec3(sin(g.y*2.1+gT*.5),sin(g.z*1.9+gT*.4),sin(g.x*1.8-gT*.45));
float z=2.55-uJ.y*.5-g.z;vec2 sc=g.xy*1.5/max(z,.05);sc/=uAspect>1.?vec2(uAspect,1.):vec2(1.,1./uAspect);gl_Position=vec4(sc,0.,1.);if(z<.15)gl_Position=vec4(3.);
float h=hash(b*vec2(37.,11.));gl_PointSize=clamp(uPxH*(.0036*(.6+h*1.5+hot*2.2+uB.z*step(.9,h)*3.+(uJ.x>.8?5.*h*h:0.)))*(2.4/max(z,.3)),1.2,30.);
vec3 c=pal(b.x*(.3+uJ.z*1.6)+.12*sin(b.y*6.283*(1.+floor(uK.y*4.)))+gT*.01);
vC=vec4(c*uDen*(.18+1.15*hot+.22*uB.w+.25*uB.x),mix(1.,.3,smoothstep(2.2,4.4,z))*mix(1.,.13+.3*uB.y,uLine));}`;
const DOT_FS = `varying vec4 vC;uniform float uLine;void main(){float a=1.;if(uLine<.5){vec2 p=gl_PointCoord*2.-1.;float r=dot(p,p);a=exp(-r*2.6)*smoothstep(1.,.6,r);}gl_FragColor=vec4(vC.rgb*vC.a*a,1.);}`;
const TAU = Math.PI * 2;
function flowline(f, dt, start, n){ let p = start.slice(); const out = [];
  for (let i = 0; i < 1200 + n; i++){ for (let j = 0; j < 2; j++){ const d = f(p); p = p.map((q, k) => q + d[k] * dt); } if (i >= 1200) out.push(p); } return out; }
const STR = 72, PTS = 113;   // threads, and points along each
const FORMS4 = {
  hopf: r => { const nr = 3 + Math.floor(r() * 4); return (i, u) => { const k = i % nr, e = (.18 + .64 * (k + .5) / nr) * Math.PI / 2, ph = Math.floor(i / nr) / (STR / nr) * TAU + k, a = u * TAU; return [Math.cos(e) * Math.cos(a + ph), Math.cos(e) * Math.sin(a + ph), Math.sin(e) * Math.cos(a), Math.sin(e) * Math.sin(a)]; }; },
  torus: r => { const p = 1 + Math.floor(r() * 3), q = p === 1 ? 2 + Math.floor(r() * 2) : p === 2 ? 3 : 2, w = r() * .35, n = 2 + Math.floor(r() * 4); return (i, u) => { const o = i / STR * TAU, a = u * TAU * p + o, b = u * TAU * q, e = Math.PI / 4 + w * Math.sin(n * o + a); return [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e) * Math.cos(b), Math.sin(e) * Math.sin(b)]; }; },
  klein: r => { const q = .42 + r() * .15, tw = r() < .5 ? .5 : 1.5; return (i, u) => { const o = i % 3 ? [u * TAU, i / STR * TAU] : [i / STR * TAU, u * TAU], c = .62 + q * Math.cos(o[1]); return [c * Math.cos(o[0]), c * Math.sin(o[0]), q * 1.5 * Math.sin(o[1]) * Math.cos(o[0] * tw), q * 1.5 * Math.sin(o[1]) * Math.sin(o[0] * tw)]; }; },
  lorenz: () => { const L = flowline(p => [10 * (p[1] - p[0]), p[0] * (28 - p[2]) - p[1], p[0] * p[1] - 2.667 * p[2]], .003, [1, 1, 20], STR * PTS); return (i, u, j) => { const p = L[Math.min(L.length - 1, i * (PTS - 1) + j)]; return [p[0] / 21, (p[2] - 25) / 21, p[1] / 24, .15 * Math.sin(i)]; }; },
  halvorsen: () => { const L = flowline(p => [-1.4 * p[0] - 4 * p[1] - 4 * p[2] - p[1] * p[1], -1.4 * p[1] - 4 * p[2] - 4 * p[0] - p[2] * p[2], -1.4 * p[2] - 4 * p[0] - 4 * p[1] - p[0] * p[0]], .0028, [-5, 0, 0], STR * PTS); return (i, u, j) => { const p = L[Math.min(L.length - 1, i * (PTS - 1) + j)]; return [(p[0] + 3) / 9, (p[1] + 3) / 9, (p[2] + 3) / 9, 0]; }; },
  shell: r => { const b = .13 + r() * .1, ar = .4 + r() * .25, hh = .6 + r(); return (i, u) => { const long = i % 4, th = long ? (u - 1) * TAU * 3 : (i / STR - 1) * TAU * 3, vv = long ? i / STR * TAU : u * TAU, g = Math.exp(b * th), t = ar * g; return [(g * .8 + t * Math.cos(vv)) * Math.cos(th) * .8, (g * .8 + t * Math.cos(vv)) * Math.sin(th) * .8, (t * Math.sin(vv) - hh * g + .5) * .8, .2 * Math.sin(th)]; }; }
};
// every look: how it is drawn, how many pixels it needs, how much of Driftfield's ink and smoke goes with it
const LOOKS = {
  drift:  { family: 'drift' }, drift2: { family: 'drift' }, drift3: { family: 'drift' },
  ...Object.fromEntries(Object.keys(CAVES).map(k => [k, { family: 'cave', px: 105000, fs: () => LOOK_GLSL + CAVES[k] + CAVE_MAIN }])),
  ...Object.fromEntries(Object.keys(SHEETS).map(k => [k, { family: 'sheet', px: 115000, deriv: true, fs: () => LOOK_GLSL + SHEETS[k] + SHEET_MAIN }])),
  strings: { family: 'strings', px: 150000, fs: () => LOOK_GLSL + STRINGS_FS }, rings: { family: 'strings', px: 150000, fs: () => LOOK_GLSL + STRINGS_FS },
  waves:  { family: 'waves', px: 260000, points: true }, tunnel: { family: 'waves', px: 260000, points: true }, globe: { family: 'waves', px: 260000, points: true },
  ...Object.fromEntries(Object.keys(FORMS4).map(k => [k, { family: 'motes', px: 260000, points: true, lines: true }]))
};
const lookProgs = {};
function lookProg(id){
  const k = LOOKS[id], key = k.points ? k.family : id.replace('rings', 'strings');
  if (!(key in lookProgs)){
    try { lookProgs[key] = k.points ? glProg(DOT_FS, COMMON + LOOK_GLSL + (k.family === 'waves' ? WAVES_VS : MOTES_VS)) : glProg(k.fs(), LOOK_VS, k.deriv ? '#extension GL_OES_standard_derivatives : enable\n' : ''); }
    catch (e) { console.error(id, e); lookProgs[key] = null; }
  }
  return lookProgs[key];
}
// load a look: its shader, its texture and, for the dotted ones, its points. False if this device can't draw it.
const look = { id: 'drift', T: null, w: 1, buf: null, idx: null, n: 0, nl: 0, tgt: null, rot: [0, 0, 0] };
function loadLook(T){
  let id = T.look; if (!LOOKS[id]) id = 'drift';
  const k = LOOKS[id];
  if (k.family !== 'drift' && !lookProg(id)) id = 'drift';
  look.id = id; look.T = T; if (id === 'drift' || k.family === 'drift') return;
  if (k.points){
    const data = [], ids = []; let s = Math.floor(T.seed * 1e6); const r = () => { s = (s * 16807 + 11) % 2147483647; return s / 2147483647; };
    if (k.family === 'waves'){ const N = 76; for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) data.push((x + .5) / N * 2 - 1, (y + .5) / N * 2 - 1, 0, 0, 0, 0); }
    else {
      const f = FORMS4[id](r);
      for (let i = 0; i < STR; i++) for (let j = 0; j < PTS; j++){ data.push(...f(i, j / (PTS - 1), j), i / STR, j / (PTS - 1)); if (j) ids.push(i * PTS + j - 1, i * PTS + j); }
    }
    if (!look.buf){ look.buf = gl.createBuffer(); look.idx = gl.createBuffer(); }
    gl.bindBuffer(gl.ARRAY_BUFFER, look.buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 24, 16);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, look.idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ids), gl.STATIC_DRAW);
    look.n = data.length / 6; look.nl = ids.length;
  }
  sizeLook();
}
function sizeLook(){
  const k = LOOKS[look.id]; if (!k || !k.px || !simA) return;
  const cv = $('#tripCv'), s = Math.min(1, Math.sqrt(k.px * trip.quality / (cv.width * cv.height))), w = Math.max(2, Math.round(cv.width * s)), h = Math.max(2, Math.round(cv.height * s));
  if (look.tgt && look.tgt.w === w && look.tgt.h === h) return;
  if (look.tgt){ gl.deleteTexture(look.tgt.tex); gl.deleteFramebuffer(look.tgt.fb); }
  look.tgt = makeTarget(w, h, gl.UNSIGNED_BYTE);
}
const strU = new Float32Array(24); for (let i = 0; i < 6; i++) strU.set([0, i, 1 + i % 3, 0], i * 4);
const pulse = [{ r: 9, s: 0 }, { r: 9, s: 0 }]; let pulseI = 0;
function pluckString(i, a){ const j = i * 4; strU[j] = Math.min(1.1, strU[j] * .5 + a); strU[j + 2] = pick([1, 1, 2, 3, 4]); }
function matrix4(){
  const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], [a, b, c] = look.rot;
  const turn = (x, y, t) => { const co = Math.cos(t), si = Math.sin(t); for (let k = 0; k < 4; k++){ const p = m[k * 4 + x], q = m[k * 4 + y]; m[k * 4 + x] = co * p - si * q; m[k * 4 + y] = si * p + co * q; } };
  turn(0, 3, a); turn(1, 2, b); turn(0, 1, c); return m;
}
function drawLook(dt, hue, react){
  const k = LOOKS[look.id], T = look.T, f = k.family;
  trip.z += dt * T.pace * (.45 + .7 * react[3] + 1.5 * react[0]);
  for (let i = 0; i < 6; i++){ strU[i * 4] *= Math.exp(-dt * 1.9); strU[i * 4 + 1] += dt * (17 + i * 3); }
  pulse.forEach(p => { p.r += dt * 1.5; p.s *= Math.exp(-dt * 1.3); });
  const dir = T.k[4] > .5 ? 1 : -1; look.rot[0] += dt * dir * (.10 + .22 * react[3] + .5 * react[0]); look.rot[1] += dt * (.07 + .2 * react[1]); look.rot[2] += dt * .05;
  const P = lookProg(look.id); if (!P) return;
  drawTo(look.tgt, P); setPal(P); if (!k.points) P.v2('uJit', jit[0], jit[1]); P.f('uHue', hue); P.v3('uBack', trip.cur.back);
  P.gl4('uB', ...react); P.gl4('uK', T.k[0], T.k[1], T.k[2], T.k[3]);
  let jx = T.k[4]; if (look.id === 'strings') jx *= .6; if (look.id === 'rings') jx = .63 + jx * .37;
  if (look.id === 'waves') jx *= .49; if (look.id === 'tunnel') jx = .6; if (look.id === 'globe') jx = .9;
  P.gl4('uJ', jx, T.k[5], T.k[6], T.k[7]); P.f('uS', T.seed * 20); P.f('uPxH', look.tgt.h);
  P.v2('uSteer', hand2.x, hand2.y);
  P.v3('uCam', [.22 * Math.sin(trip.z * .3), .18 * Math.cos(trip.z * .23), trip.z]);
  if (f === 'strings') P.v4a('uStr[0]', strU);
  if (k.points){
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    P.f('uLine', 0);
    if (f === 'motes'){
      P.m4('uR4', matrix4()); P.f('uDen', { hopf: .42, torus: .4, klein: .6 }[look.id] || 1); P.gl4('uPul', pulse[0].r, pulse[0].s, pulse[1].r, pulse[1].s);
      if (T.k[2] > .2){ P.f('uLine', 1); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, look.idx); gl.drawElements(gl.LINES, look.nl, gl.UNSIGNED_SHORT, 0); P.f('uLine', 0); }
    }
    gl.drawArrays(gl.POINTS, 0, look.n); gl.disable(gl.BLEND);
  } else quad4();
}
function setPal(P){ P.v3('uP0', trip.cur.pal[0]); P.v3('uP1', trip.cur.pal[1]); P.v3('uP2', trip.cur.pal[2]); P.v3('uP3', trip.cur.pal[3]); }
function bindTex(unit, tex){ gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); }
function drawTo(target, P){
  const cv = $('#tripCv');
  gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null); gl.viewport(0, 0, target ? target.w : cv.width, target ? target.h : cv.height);
  gl.useProgram(P.pr); P.f('uAspect', cv.width / cv.height); P.f('uTime', trip.t);
}
const quad4 = () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
const JITTER = [[0, -.167], [-.25, .167], [.25, -.389], [-.375, -.056], [.125, .278], [-.125, -.278], [.375, .056], [-.438, .389]], jit = [0, 0];
function tripLoop(now){
  if (!trip.open && !$('#trip').classList.contains('closing')) return;
  trip.raf = requestAnimationFrame(tripLoop);
  const gap = trip.last ? (now - trip.last) / 1000 : .016, playing = remotePlaying();
  if (gap < (playing ? .0145 : .03)) return;   // at most 60 frames a second on fast screens, 30 while the music is stopped
  trip.last = now; const dt = Math.min(.05, gap);
  if (playing) tripPace(gap);
  if (Math.floor(now / 500) !== trip.needTick){
    trip.needTick = Math.floor(now / 500); syncTrip();
    trip.calm = store.get('calm', false); trip.photos = store.get('photos', true);
  }
  // a new roll eases in over a couple of seconds
  const k = 1 - Math.exp(-dt * 1.6);
  KEYS.forEach(key => { trip.P[key] += (trip.T[key] - trip.P[key]) * k; });
  ['mist', 'smear'].forEach(key => { trip.P[key] += (trip.T[key] - trip.P[key]) * k; });
  // melt from one look to the next: the old one fades into its own trails, then the new one rises
  if (look.T !== trip.T){ look.w -= dt / .45; if (look.w <= 0){ look.w = 0; loadLook(trip.T); } } else look.w = Math.min(1, look.w + dt / .9);
  readLevels(dt); easeAnswers(dt); easeColors(dt); derive();
  const L = trip.L, c = trip.cur, still = trip.calm ? .6 : 1;
  // Driftfield's steady current, always moving. The music's overall energy only nudges its pace.
  const pace = c.speed * (.5 + .4 * L.energy + 1.9 * L.kick) * still;
  trip.t += dt * pace;
  trip.hue = ((trip.hue || 0) + dt * .0025) % 1;
  const step = Math.min(2.5, Math.max(.25, dt * 60)) * pace, chaos = c.chaos * (1 + .3 * L.mid + M.stir), hue = trip.hue + M.tint;
  gl.activeTexture(gl.TEXTURE0);
  const kind = LOOKS[look.id], framed = kind.family !== 'drift', w = smooth3(look.w), amt = trip.calm ? .45 : 1;
  // the 3D scenes step through eight spots inside each dot of their small picture
  if (kind.family === 'cave'){ const j = JITTER[trip.jn = ((trip.jn || 0) + 1) % 8]; jit[0] = j[0] / look.tgt.w; jit[1] = j[1] / look.tgt.h; } else jit[0] = jit[1] = 0;
  if (framed) drawLook(dt * still, hue, [L.kick * 1.45 * amt, L.mid * 1.1 * amt, L.note * 1.35 * amt, L.energy]);
  // the slow noise, every other frame
  if (!trip.fieldFresh || trip.frame++ % 2 === 0){
    drawTo(field, fieldP);
    fieldP.f('uMorph', clamp01(c.morph + M.melt)); fieldP.f('uDensity', c.density); fieldP.f('uChaos', c.chaos);
    quad4(); trip.fieldFresh = true;
  }
  // fingers
  const tm = TOUCHES[trip.T.touch] || TOUCHES.taffy, feeling = moveFingers(dt, tm);
  if (feeling){
    const F = feelP; drawTo(feelB, F); bindTex(0, feelA.tex); F.i('uPrev', 0); F.v2('uTexel', 1 / feelB.w, 1 / feelB.h);
    F.v4a('uSeg[0]', segU); F.v4a('uVel[0]', velU); F.f('uMode', tm.mode); F.f('uKeep', Math.exp(-dt / tm.keep)); F.f('uWarm', Math.exp(-dt / tm.warm)); F.f('uHeat', tm.heat); F.f('uDt', dt); F.f('uSide', trip.T.seed > .5 ? 1 : -1);
    quad4(); [feelA, feelB] = [feelB, feelA];
  }
  // carry the light along the current and add new ink
  let P = simP; drawTo(simB, P); setPal(P); P.f('uHue', hue);
  bindTex(4, framed ? look.tgt.tex : field.tex); P.i('uLook', 4); P.v2('uJit', jit[0], jit[1]);
  const stay = trip.P.smear, sixty = dt * 60;
  P.f('uRep', framed && !kind.points ? (1 - Math.max(kind.family === 'cave' ? .72 : 0, Math.pow(stay, sixty))) * w : 0); P.f('uAdd', framed && kind.points ? (1 - Math.pow(stay, sixty)) * w * 1.5 : 0);
  bindTex(1, field.tex); P.i('uField', 1); bindTex(0, simA.tex); P.i('uPrev', 0);
  P.v2('uTexel', 1 / simB.w, 1 / simB.h); P.v2('uWind', M.windX * .002, M.windY * .002);
  P.gl4('uEddy', eddy.x, eddy.y, M.eddy * .02, 14);
  P.f('uDensity', c.density); P.f('uChaos', chaos); P.f('uGlow', c.glow);
  P.f('uDecay', kind.points ? Math.pow(stay, sixty) : framed ? Math.pow(.985, sixty) : Math.pow(.86 + (.993 - .86) * c.trail, step)); P.f('uFloor', floorAmt * (framed ? .5 : step)); P.f('uStep', step);
  P.f('uInk', c.ink * trip.P.mist * (.75 + .5 * L.bass + 1.2 * L.kick + M.ink) * (1 + 2 * Math.exp(-(now - trip.opened) / 1500)));
  P.f('uPull', (framed ? c.pull * .5 : c.pull) + M.pull * 1.5 + 2.2 * L.kick * trip.side * amt); P.f('uSpin', (framed ? c.spin * .5 : c.spin) + M.turn * 1.5); P.f('uStars', (.5 * L.high + 1.2 * L.note + M.stars) * (framed ? .4 : 1));
  for (let i = 0; i < 4; i++) spawnU[i * 4 + 2] += dt * .8;
  P.v4a('uSpawn[0]', spawnU); P.v3a('uSpawnCol[0]', spawnCol);
  P.f('uFeelOn', feeling ? 1 : 0); P.f('uMelt', tm.melt); P.f('uPaint', tm.paint); P.v3('uTouchC', c.touch); bindTex(5, feelA.tex); P.i('uFeel', 5);
  quad4();
  [simA, simB] = [simB, simA];
  // glow
  P = bloomP; drawTo(bloom, P); bindTex(0, simA.tex); P.i('uSim', 0); P.v2('uTexel', 1 / simA.w, 1 / simA.h); P.f('uR', 2 + c.glow * 6); quad4();
  // show
  P = dispP; drawTo(null, P); setPal(P); P.f('uHue', hue);
  bindTex(2, bloom.tex); P.i('uBloom', 2); bindTex(1, field.tex); P.i('uField', 1);
  P.f('uGlow', c.glow * (framed && !kind.points ? .3 : .8)); P.f('uRipple', Math.min(1.9, c.ripple * .8 * (framed ? .5 : 1) + .4 * L.mid + M.ripple)); P.f('uSat', c.sat); P.f('uExpo', 1.05);
  P.f('uSwell', (.62 * L.kick + .2 * L.note + .14 * L.mid - .1) * amt); P.f('uKick', L.kick * amt); P.v3('uBack', c.back);
  let ringing = false; for (let i = 0; i < 6; i++) if (touchU[i * 4 + 2] < 4) ringing = true;
  P.v4a('uTouch[0]', touchU); P.f('uTouchAmp', ringing ? .75 : 0);
  P.f('uFeelOn', feeling ? 1 : 0); bindTex(5, feelA.tex); P.i('uFeel', 5); P.f('uTint', trip.T.colors.tint * tm.tint); P.v3('uTouchC', c.touch); P.f('uZoom', zoom.v); P.f('uVivid', c.vivid);
  // photos drift in, linger, and drift out again
  let imgAmt = 0;
  if (trip.img && trip.photos){
    if (!trip.imgNext) trip.imgNext = now / 1000 + rand(7, 13);
    const e = now / 1000 - trip.imgNext;
    if (e > 13){ trip.imgNext = now / 1000 + rand(18, 31); nextPhoto(); }   // a different photo next time, about every 38 seconds
    else if (e > 0) imgAmt = smooth3(clamp01(Math.min(e, 13 - e) / 3.5)) * .85;
  }
  bindTex(3, trip.img ? trip.img.tex : bloom.tex); P.i('uImg', 3); P.f('uImgAmt', imgAmt); P.f('uImgAsp', trip.img ? trip.img.asp : 1);
  { const w = trip.img ? trip.img.view : [.5, .5, 1]; P.v3('uImgView', [w[0], 1 - w[1], w[2]]); }
  bindTex(0, simA.tex); P.i('uSim', 0);
  quad4();
  captureGif(now);
  sampleBehind(now);
}
function syncTrip(){
  const el = $('#tripNeed'); if (!el) return;
  let msg = '';
  if (!state.queue || !remotePlaying()) msg = 'Play some music and the visuals will move with it';
  else if (aheadWanted()){
    keepHearing();
    const e = nowPulse(), t = performance.now();
    if ((!e || e.failed) && !hearing()){ if (!e || t - e.failedAt < 6000) msg = 'Can’t follow this song, so the visuals will drift on their own'; if (!e){ const T0 = trip.lost || (trip.lost = t); if (t - T0 > 6000) msg = ''; } } 
    else if (!aheadReady() && !hearing() && !e.done && t - e.since < 15000) msg = 'Tuning in to the song…';
  } else if (!canFollow()) msg = 'This browser won’t let the visuals hear the music';
  el.textContent = msg; el.hidden = !msg;
}
function applyTrip(target){
  trip.T = target; const first = !trip.P; if (first) trip.P = { ...target };
  if (first) easeColors(0);
  derive(); tintFromPalette();
  if (first){ loadLook(target); look.w = 1; }   // later rolls melt across in tripLoop
  if (!first && feelA) [feelA, feelB].forEach(t => { gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.clearColor(.50196, .50196, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); });   // a clean hand for each roll
  store.set('trip4', target);
}
// The strip behind the clock takes the page's colour: near black while the visuals fill the screen
function clockStrip(on){ const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = on ? '#030612' : tint ? tint.bg : '#0b1620'; }
async function openTrip(){
  if (trip.open) return;
  if (!gl && !glInit()){ toast('Trip out needs WebGL. Turn on hardware acceleration in your browser settings.'); return; }
  const el = $('#trip'); el.classList.remove('closing'); el.hidden = false; trip.open = true;   // open first, so the music gets routed to the visuals
  if (audio.webkitCurrentPlaybackTargetIsWireless) state.remote = true;   // AirPlay picked in Control Center
  if (state.queue){
    ensureGraph(); syncTwin();
    // iPhone (and Home Screen apps): start a fresh player wired to the visuals, picking up where the song is
    if (ctx) ctx.resume();
  }
  document.body.classList.add('trip-open'); clockStrip(true);
  history.pushState({ tr: 'trip' }, ''); nav.trip = true;
  tripResize();
  if (store.get('photos', true) && !trip.img) nextPhoto();
  if (!store.get('tripWarned', false)){ store.set('tripWarned', true); setTimeout(() => toast('Trip out moves with the music. For something gentler, turn on Calmer visuals in Settings.'), 600); }
  const saved = store.get('trip4', null);
  applyTrip(saved && saved.look && saved.colors && saved.touch ? saved : randomTrip());
  trip.calm = store.get('calm', false); trip.photos = store.get('photos', true); trip.opened = performance.now();   // fills in quickly at first
  syncTrip();
  trip.last = 0; trip.raf = requestAnimationFrame(tripLoop);
  tripDemo();
  try { trip.wake = await navigator.wakeLock?.request('screen'); } catch {}
}
function closeTrip(){
  if (!trip.open) return;
  endTripDemo();
  trip.open = false; if (graph) graph.an.smoothingTimeConstant = .82;
  setTimeout(() => { if (!trip.open) cancelAnimationFrame(trip.raf); }, 320);   // keep drawing while it fades
  if (state.queue){ if (IOS && audio.routed) setTimeout(() => { if (!trip.open) ensureGraph(); }, 90); else ensureGraph(); }
  const el = $('#trip'); el.classList.add('closing');
  setTimeout(() => { if (!trip.open){ el.hidden = true; el.classList.remove('closing'); } }, 320);
  document.body.classList.remove('trip-open'); clockStrip(false);
  trip.wake?.release?.(); trip.wake = null;
}
function requestCloseTrip(){ closeTrip(); if (nav.trip){ nav.trip = false; nav.skipPop = true; history.back(); } }
let diceX = 0, diceY = 0;
function segueShift(){   // one song runs into the next: melt into a new picture
  if (!trip.T) return;
  applyTrip(randomTrip()); newPassage(0, performance.now() / 1000);
}
// Screensaver: open Trip out after 3 quiet minutes of music
let lastInput = Date.now();
['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => addEventListener(ev, () => {
  lastInput = Date.now();
  if (trip.auto && trip.open){ trip.auto = false; requestCloseTrip(); }
}, { passive: true, capture: true }));
setInterval(() => {
  if (!store.get('saver', false) || trip.open || audio.paused || document.hidden || !state.queue) return;
  if (!$('#settings').hidden) return;
  if (Date.now() - lastInput > 180000){ openTrip().then(() => { trip.auto = true; }); }
}, 10000);
// Hold the dice to record a looping GIF (Driftfield's boomerang encoder)
class ByteW {
  constructor(n = 4096){ this.a = new Uint8Array(n); this.n = 0; }
  u8(v){ if (this.n >= this.a.length){ const b = new Uint8Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v & 255; }
  u16(v){ this.u8(v); this.u8(v >> 8); }
  str(s){ for (const ch of s) this.u8(ch.charCodeAt(0)); }
  bytes(){ return this.a.subarray(0, this.n); }
}
function buildPalette(frames){
  const per = frames[0].length / 4, stride = Math.max(1, Math.floor(per * frames.length / 24000));
  const px = []; let k = 0;
  for (const f of frames) for (let i = (k++ % stride); i < per; i += stride) px.push(f[i * 4], f[i * 4 + 1], f[i * 4 + 2]);
  const n = px.length / 3, idx = new Uint32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;
  const info = b => {
    const mn = [255, 255, 255], mx = [0, 0, 0];
    for (let i = b.s; i < b.e; i++){ const o = idx[i] * 3; for (let c = 0; c < 3; c++){ const v = px[o + c]; if (v < mn[c]) mn[c] = v; if (v > mx[c]) mx[c] = v; } }
    const r = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
    b.ch = r[0] >= r[1] && r[0] >= r[2] ? 0 : r[1] >= r[2] ? 1 : 2;
    b.score = r[b.ch] * Math.sqrt(b.e - b.s);
    return b;
  };
  const boxes = [info({ s: 0, e: n })];
  while (boxes.length < 256){
    let bi = -1, best = 0;
    boxes.forEach((b, i) => { if (b.e - b.s > 1 && b.score > best){ best = b.score; bi = i; } });
    if (bi < 0) break;
    const b = boxes[bi];
    const sub = Array.from(idx.subarray(b.s, b.e)).sort((x, y) => px[x * 3 + b.ch] - px[y * 3 + b.ch]);
    idx.set(sub, b.s);
    const mid = b.s + ((b.e - b.s) >> 1);
    boxes.splice(bi, 1, info({ s: b.s, e: mid }), info({ s: mid, e: b.e }));
  }
  return boxes.map(b => {
    let r = 0, g = 0, bl = 0;
    for (let i = b.s; i < b.e; i++){ const o = idx[i] * 3; r += px[o]; g += px[o + 1]; bl += px[o + 2]; }
    const c = b.e - b.s; return [Math.round(r / c), Math.round(g / c), Math.round(bl / c)];
  });
}
function makeMapper(pal){
  const cache = new Int16Array(32768).fill(-1);
  return (r, g, b) => {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let v = cache[key]; if (v >= 0) return v;
    let best = 1e9;
    for (let i = 0; i < pal.length; i++){ const p = pal[i], dr = p[0] - r, dg = p[1] - g, db = p[2] - b; const d = dr * dr * 2 + dg * dg * 4 + db * db * 3; if (d < best){ best = d; v = i; } }
    cache[key] = v; return v;
  };
}
function lzw(ind, minCode){
  const out = new ByteW(ind.length >> 1); out.u8(minCode);
  const clearCode = 1 << minCode, eoi = clearCode + 1;
  let nBits = minCode + 1, maxCode = (1 << nBits) - 1, free = clearCode + 2, clearFlag = false;
  const dict = new Map(); const block = new Uint8Array(255); let bl = 0, acc = 0, accBits = 0;
  const byte = b => { block[bl++] = b; if (bl === 255){ out.u8(255); for (let i = 0; i < 255; i++) out.u8(block[i]); bl = 0; } };
  const emit = code => {
    acc |= code << accBits; accBits += nBits;
    while (accBits >= 8){ byte(acc & 255); acc >>>= 8; accBits -= 8; }
    if (free > maxCode || clearFlag){
      if (clearFlag){ nBits = minCode + 1; maxCode = (1 << nBits) - 1; clearFlag = false; }
      else { nBits++; maxCode = nBits === 12 ? 4096 : (1 << nBits) - 1; }
    }
  };
  emit(clearCode);
  let ent = ind[0];
  for (let i = 1; i < ind.length; i++){
    const c = ind[i], key = (c << 12) | ent, hit = dict.get(key);
    if (hit !== undefined){ ent = hit; continue; }
    emit(ent); ent = c;
    if (free < 4096) dict.set(key, free++);
    else { dict.clear(); free = clearCode + 2; clearFlag = true; emit(clearCode); }
  }
  emit(ent); emit(eoi);
  if (accBits > 0) byte(acc & 255);
  if (bl > 0){ out.u8(bl); for (let i = 0; i < bl; i++) out.u8(block[i]); }
  out.u8(0); return out.bytes();
}
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const c8 = v => v < 0 ? 0 : v > 255 ? 255 : v | 0;
function encodeFrame(data, w, h, map){
  const ind = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++){
    const i = y * w + x, o = i * 4, d = (BAYER[(y & 3) * 4 + (x & 3)] - 7.5) * 1.6;
    ind[i] = map(c8(data[o] + d), c8(data[o + 1] + d), c8(data[o + 2] + d));
  }
  return lzw(ind, 8);
}
async function encodeBoomerang(frames, w, h, delayCs){
  const pal = buildPalette(frames), map = makeMapper(pal), enc = [];
  for (const f of frames){ enc.push(encodeFrame(f, w, h, map)); await new Promise(r => setTimeout(r, 0)); }
  const order = [...frames.keys()]; for (let i = frames.length - 2; i > 0; i--) order.push(i);
  const head = new ByteW();
  head.str('GIF89a'); head.u16(w); head.u16(h); head.u8(0xF7); head.u8(0); head.u8(0);
  for (let i = 0; i < 256; i++){ const c = pal[i] || [0, 0, 0]; head.u8(c[0]); head.u8(c[1]); head.u8(c[2]); }
  head.u8(0x21); head.u8(0xFF); head.u8(11); head.str('NETSCAPE2.0'); head.u8(3); head.u8(1); head.u16(0); head.u8(0);
  const parts = [head.bytes()];
  for (const i of order){
    const fh = new ByteW(32);
    fh.u8(0x21); fh.u8(0xF9); fh.u8(4); fh.u8(0); fh.u16(delayCs); fh.u8(0); fh.u8(0);
    fh.u8(0x2C); fh.u16(0); fh.u16(0); fh.u16(w); fh.u16(h); fh.u8(0);
    parts.push(fh.bytes(), enc[i]);
  }
  parts.push(new Uint8Array([0x3B]));
  return new Blob(parts, { type: 'image/gif' });
}
const GIF = { cap: null, busy: false };
function startGif(){
  if (GIF.cap || GIF.busy) return;
  const cv = $('#tripCv'), w = Math.min(mq.matches ? 360 : 440, cv.width), h = Math.max(2, Math.round(w * cv.height / cv.width));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  GIF.cap = { cx: c.getContext('2d', { willReadFrequently: true }), w, h, frames: [], need: 22, last: 0 };
  toast('Recording a loop…'); haptic();
}
function captureGif(now){
  const g = GIF.cap; if (!g || now - g.last < 85) return;
  g.last = now;
  g.cx.drawImage($('#tripCv'), 0, 0, g.w, g.h);
  g.frames.push(g.cx.getImageData(0, 0, g.w, g.h).data);
  if (g.frames.length < g.need) return;
  GIF.cap = null; GIF.busy = true; toast('Making your GIF…');
  encodeBoomerang(g.frames, g.w, g.h, 8).then(blob => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `deadjams-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.gif`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('GIF saved');
  }).catch(() => toast('The GIF couldn’t be made. Try again.')).finally(() => { GIF.busy = false; });
}
let holdT = 0, held = false;
$('#bDice').addEventListener('pointerdown', () => { held = false; clearTimeout(holdT); holdT = setTimeout(() => { held = true; startGif(); }, 550); });
['pointerup', 'pointerleave', 'pointercancel'].forEach(ev => $('#bDice').addEventListener(ev, () => clearTimeout(holdT)));
function rollDice(byDemo){
  if (byDemo !== true){ endTripDemo(); if (held){ held = false; return; } haptic(); }
  const spinX = 360 * (2 + Math.floor(Math.random() * 2)), spinY = 360 * (2 + Math.floor(Math.random() * 2));
  diceX = Math.ceil(diceX / 360) * 360 + spinX;   // whole turns only, so it lands face-on
  diceY = Math.ceil(diceY / 360) * 360 + spinY;
  $('#cube').style.transform = `rotateX(${diceX}deg) rotateY(${diceY}deg)`;
  const d = $('#bDice'); d.classList.remove('pop'); void d.offsetWidth; d.classList.add('pop');
  applyTrip(randomTrip());
}
$('#bDice').addEventListener('click', rollDice);
/* Fingers. Every roll deals a different thing for them to do, in that roll's touch color. On top of that, dragging steers
   the scene, a flick keeps gliding, holding still grows, a tap blooms, strings can be plucked, and two fingers zoom and twist. */
const segU = new Float32Array(16), velU = new Float32Array(16), touchU = new Float32Array(24);
for (let i = 0; i < 6; i++) touchU[i * 4 + 2] = 99;
const fingers = new Map(), gliders = [], hand2 = { x: 0, y: 0 }, zoom = { v: 1, d: 0, a: 0 };
let touchI = 0, lastRingT = 0, lastFeel = -1e9, lastString = -1;
function boxPoint(e){
  const r = $('#tripBox').getBoundingClientRect();
  return [((e.clientX - r.left) / r.width - .5) * (r.width / r.height), .5 - (e.clientY - r.top) / r.height];
}
function ringAt(x, y, amp){ touchU.set([x, y, 0, amp], touchI * 4); touchI = (touchI + 1) % 6; lastRingT = performance.now(); }
function pluckAt(x, y){   // which string is under the finger
  if (!trip.T) return;
  const kx = trip.T.k[0] - .5, w = Math.min(trip.asp, 1), j = trip.T.k[4]; let n = -1;
  if (look.id === 'strings') n = Math.round((.36 - y + kx * .25 * x) / .075);
  else if (look.id === 'rings') n = .63 + j * .37 < .82 ? Math.round(x / (.15 * w * (1 + kx * y)) + 2.5) : Math.round((Math.hypot(x, y) / w - .10) / .065);
  if (n !== lastString && n >= 0 && n < 6) pluckString(n, .9);
  lastString = n;
}
function moveFingers(dt, tm){
  const now = performance.now(); let k = 0;
  velU.fill(0);
  const put = (x0, y0, x1, y1, size, amt) => { if (k > 3) return; segU.set([x0, y0, x1, y1], k * 4); velU.set([x1 - x0, y1 - y0, tm.size / size, amt], k * 4); k++; };
  fingers.forEach(f => {
    const dx = f.x - f.px, dy = f.y - f.py, slow = Math.hypot(dx, dy) < .25 * dt;
    f.held = f.down && slow ? (f.held || 0) + dt : (f.held || 0) * Math.exp(-dt * 6);
    f.vx += (dx / dt - f.vx) * .35; f.vy += (dy / dt - f.vy) * .35;
    if (f.down || Math.abs(dx) + Math.abs(dy) > 1e-4) put(f.px, f.py, f.x, f.y, trip.T.reach * (1 + Math.min(4, f.held * 1.3)), f.down ? 1 : .55);
    if (f.down || f.mouse){ const s = f.down ? 1 : .35;
      hand2.x += dx * s; hand2.y += dy * s; look.rot[0] += dx * 1.8 * s; look.rot[1] -= dy * 1.8 * s; }
    if (dx || dy){ pluckAt(f.x, f.y); if (f.down && now - lastRingT > 220 && tm.rings) ringAt(f.x, f.y, .5); }
    f.px = f.x; f.py = f.y;
  });
  for (let i = gliders.length - 1; i >= 0; i--){
    const g = gliders[i], x = g.x + g.vx * dt, y = g.y + g.vy * dt; g.life -= dt;
    if (g.life <= 0){ gliders.splice(i, 1); continue; }
    put(g.x, g.y, x, y, trip.T.reach, Math.min(1, g.life * 1.5) * g.amt); hand2.x += (x - g.x) * .6; hand2.y += (y - g.y) * .6;
    g.x = x; g.y = y; g.vx *= Math.exp(-dt * 1.9); g.vy *= Math.exp(-dt * 1.9); pluckAt(x, y);
  }
  if (k) lastFeel = now;
  // the scene drifts back once you let go
  const back = fingers.size && [...fingers.values()].some(f => f.down) ? 9 : 2.2;
  hand2.x = Math.max(-.7, Math.min(.7, hand2.x * Math.exp(-dt / back))); hand2.y = Math.max(-.7, Math.min(.7, hand2.y * Math.exp(-dt / back)));
  const two = [...fingers.values()].filter(f => f.down);
  if (two.length === 2){
    const d = Math.hypot(two[0].x - two[1].x, two[0].y - two[1].y), a = Math.atan2(two[0].y - two[1].y, two[0].x - two[1].x);
    if (zoom.d){ zoom.v = Math.max(.92, Math.min(2.6, zoom.v * d / zoom.d)); let t = a - zoom.a; if (t > Math.PI) t -= TAU; if (t < -Math.PI) t += TAU; look.rot[2] += t * 1.4; push('turn', t * 6, 2.5); }
    zoom.d = Math.max(.02, d); zoom.a = a;
  } else { zoom.d = 0; zoom.v += (1 - zoom.v) * (1 - Math.exp(-dt / 1.4)); }
  for (let i = 0; i < 6; i++) touchU[i * 4 + 2] += dt;
  return now - lastFeel < 9000;
}
const tripCv = $('#tripCv');
function fingerDown(id, x, y, mouse){
  fingers.set(id, { x, y, px: x, py: y, vx: 0, vy: 0, t0: performance.now(), down: true, mouse });
  const tm = TOUCHES[trip.T.touch] || TOUCHES.taffy;
  ringAt(x, y, 1); spawnShape(tm.shape, [x, y]); trip.L.noteT = Math.max(trip.L.noteT, .8); lastString = -1; pluckAt(x, y);
}
function fingerUp(id, glide){
  const f = fingers.get(id); if (!f) return;
  if (f.down){ const v = Math.hypot(f.vx, f.vy);
    if (v > .3 && glide){ const c = Math.min(1, 2.4 / v); gliders.push({ x: f.x, y: f.y, vx: f.vx * c, vy: f.vy * c, life: 1.5, amt: 1 }); if (gliders.length > 3) gliders.shift(); } }
  if (f.mouse && glide) f.down = false; else fingers.delete(id);
}
tripCv.addEventListener('pointerdown', e => {
  endTripDemo();
  const [x, y] = boxPoint(e); try { tripCv.setPointerCapture(e.pointerId); } catch {}
  fingerDown(e.pointerId, x, y, e.pointerType === 'mouse');
});
tripCv.addEventListener('pointermove', e => {
  const [x, y] = boxPoint(e), f = fingers.get(e.pointerId);
  if (f){ f.x = x; f.y = y; } else if (e.pointerType === 'mouse') fingers.set(e.pointerId, { x, y, px: x, py: y, vx: 0, vy: 0, t0: performance.now(), down: false, mouse: true });
});
['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => tripCv.addEventListener(ev, e => fingerUp(e.pointerId, ev === 'pointerup')));
// Like the hand on the year dial: the first time Trip out opens, a hand makes one quick swoop and then taps the dice, and the picture really answers both
let tripShown = false, demoT = 0, demoStop = null;
function endTripDemo(){ clearTimeout(demoT); if (demoStop) demoStop(); }
function tripDemo(){
  if (tripShown || reduceMotion) return;
  demoT = setTimeout(() => {
    if (!trip.open || !trip.T || fingers.size && [...fingers.values()].some(f => f.down)) return;
    tripShown = true;
    const f = $('#tripFinger'), r = $('#tripBox').getBoundingClientRect(), W = $('#tripBox').clientWidth, H = $('#tripBox').clientHeight, asp = r.width / r.height;
    // across, down, and back up, in fractions of the picture
    const span = Math.min(.27, 190 / W), at = u => [.5 - span + 2 * span * u, .43 - .10 * Math.sin(u * TAU)];
    const b = $('#bDice').getBoundingClientRect(), dice = [(b.left + b.width * .5 - r.left) / r.width, (b.top + b.height * .5 - r.top) / r.height], end = at(1);
    const APPEAR = 350, PRESS = 550, LIFT = 2050, GO = 2250, ARRIVE = 2850, TAP = 3000, RELEASE = 3180, FADE = 3500, GONE = 3900; let t0 = 0, down = false, over = false, tapped = false;
    demoStop = () => { if (over) return; over = true; demoStop = null; f.hidden = true; if (down) fingerUp('demo', false); };
    f.hidden = false; f.style.opacity = 0;
    const frame = now => {
      if (over) return;
      if (!trip.open) return demoStop();
      if (!t0) t0 = now;
      const t = now - t0, press = () => { f.classList.remove('press'); void f.offsetWidth; f.classList.add('press'); };
      let [x, y] = at(smooth3(clamp01((t - PRESS) / (LIFT - PRESS))));
      if (t >= PRESS && t < LIFT){
        const px = (x - .5) * asp, py = .5 - y;
        if (!down){ down = true; press(); fingerDown('demo', px, py, false); }
        const d = fingers.get('demo'); if (d){ d.x = px; d.y = py; }
      } else if (t >= LIFT){
        if (down){ fingerUp('demo', false); down = false; }
        const k = smooth3(clamp01((t - GO) / (ARRIVE - GO)));   // over to the dice
        x = end[0] + (dice[0] - end[0]) * k; y = end[1] + (dice[1] - end[1]) * k;
        if (t >= TAP && !tapped){ tapped = true; press(); rollDice(true); }
      }
      f.style.opacity = t < APPEAR ? t / APPEAR : t > FADE ? Math.max(0, 1 - (t - FADE) / (GONE - FADE)) : 1;
      f.style.transform = `translate(${x * W}px,${y * H}px) scale(${down || (t >= TAP && t < RELEASE) ? .88 : 1})`;
      if (t < GONE) requestAnimationFrame(frame); else demoStop();
    };
    requestAnimationFrame(frame);
  }, 1100);
}
tripCv.style.touchAction = 'none';
$('#tripX').addEventListener('click', requestCloseTrip);
$('#tripScrim').addEventListener('click', requestCloseTrip);
$('#trip').addEventListener('click', e => { if (e.target === e.currentTarget) requestCloseTrip(); });
$('#tripBtn').onclick = openTrip;
let tripSize = { w: 0, h: 0 }, tripResizeT = 0;
addEventListener('resize', () => {
  if (!trip.open) return;
  clearTimeout(tripResizeT);
  tripResizeT = setTimeout(() => {
    const r = $('#tripBox').getBoundingClientRect();
    if (Math.abs(r.width - tripSize.w) < 2 && Math.abs(r.height - tripSize.h) < 140) return;
    tripResize();
  }, 150);
});
// iPhone ignores the viewport setting for pinch and double-tap zoom, so stop those from rescaling the app
['gesturestart', 'gesturechange', 'gestureend'].forEach(ev => document.addEventListener(ev, e => e.preventDefault(), { passive: false }));
let lastTouchEnd = 0;
document.addEventListener('touchend', e => {
  const now = Date.now();
  if (now - lastTouchEnd < 320 && !e.target.closest('input, textarea, select')) e.preventDefault();
  lastTouchEnd = now;
}, { passive: false });



/* ---------- settings ---------- */
// time of day: check every minute, and whenever the app comes back to the front
function openSettings(){
  hueUI();
  renderPhotoCredits();
  $('#setAuto').checked = store.get('autonext', true);
  $('#setPhotos').checked = store.get('photos', true);
  $('#setSaver').checked = store.get('saver', false);
  $('#settings').hidden = false; document.body.classList.add('trip-open');
  history.pushState({ tr: 'settings' }, ''); nav.settings = true;
  $('#setClose').focus({ preventScroll: true });
}
function hideSettings(){ $('#settings').hidden = true; document.body.classList.remove('trip-open'); }
function closeSettings(){ hideSettings(); if (nav.settings){ nav.settings = false; nav.skipPop = true; history.back(); } }
$('#setBtn').onclick = openSettings;
$('#setBtn').addEventListener('click', () => haptic());
$('#setClose').onclick = closeSettings;
$('#setScrim').onclick = closeSettings;
$('#setAuto').onchange = e => store.set('autonext', e.target.checked);
$('#setPhotos').onchange = e => store.set('photos', e.target.checked);
$('#setSaver').onchange = e => store.set('saver', e.target.checked);
$('#setGrad').checked = store.get('grad', false);
$('#setGrad').onchange = e => { store.set('grad', e.target.checked); document.documentElement.classList.toggle('grad', e.target.checked); haptic(); };
$('#libBtn').onclick = openLibrary;
// The equalizer opens full screen, with a bold frequency analyzer behind the controls
function openEqFull(){
  if (!$('#settings').hidden) hideSettings();
  if (nav.settings){ nav.settings = false; history.replaceState({ tr: 'eq' }, ''); } else history.pushState({ tr: 'eq' }, '');
  nav.eq = true;
  $('#eqFull').hidden = false; document.body.classList.add('trip-open');
  if (state.queue) ensureGraph();
  drawSpectrum();
}
function hideEqFull(){ $('#eqFull').hidden = true; if (IOS && state.queue) ensureGraph();  document.body.classList.remove('trip-open'); }
function closeEqFull(){ hideEqFull(); if (nav.eq){ nav.eq = false; nav.skipPop = true; history.back(); } }
$('#setEq').onclick = openEqFull;
$('#eqfClose').onclick = closeEqFull;
// Remote and keyboard media keys, anywhere in the app
document.addEventListener('keydown', e => {
  const k = e.key, c = e.keyCode;
  const media = { MediaPlayPause: 'pp', MediaPlay: 'play', MediaPause: 'pause', MediaTrackNext: 'next', MediaTrackPrevious: 'prev', MediaFastForward: 'ff', MediaRewind: 'rw' }[k]
    || { 10252: 'pp', 415: 'play', 19: 'pause', 417: 'ff', 412: 'rw', 10233: 'next', 10232: 'prev' }[c];
  if (media){
    e.preventDefault();
    if (media === 'pp') togglePlay(); else if (media === 'play'){ if (audio.paused) togglePlay(); } else if (media === 'pause'){ if (!audio.paused) togglePlay(); }
    else if (media === 'next') next(); else if (media === 'prev') prev(); else if (media === 'ff') skip(15); else if (media === 'rw') skip(-15);
    return;
  }
  return;
}, true);
$('#setClear').onclick = () => {
  Object.keys(localStorage).filter(k => k.startsWith('dj:')).forEach(k => localStorage.removeItem(k));
  metaCache.clear(); yearCache.clear(); songCache.clear(); toast('Saved shows cleared');
};

/* ---------- title: the Stomp wordmark ---------- */
// The word is drawn three times in the same spot: the base with the j cut out, the j above the ankle, and the j's foot.
// Script measures the j and positions the cuts and pivots. (From the deadjams Stomp design.)
const wordHost = $('#wordmark'), wordLayers = [], wordLayouts = [];
function buildStomp(wordHost){
  const layers = [];
  const text = wordHost.textContent.trim(); wordHost.textContent = '';
  const mk = (tag, cls) => { const e = document.createElement(tag); e.className = cls; e.setAttribute('aria-hidden', 'true'); return e; };
  const base = mk('span', 't'); base.textContent = text;
  const probe = mk('i', 'probe'); base.appendChild(probe);
  wordHost.appendChild(base);
  for (let i = 0; i < text.length; i++){
    if (text.charAt(i) !== 'j') continue;
    const body = mk('span', 't jbody'); body.textContent = text;
    const dot = mk('span', 't jbody jdot'); dot.textContent = text;   // the dot hops on its own
    const fw = mk('span', 'fw'), foot = mk('span', 't foot'); foot.textContent = text; fw.appendChild(foot);
    wordHost.appendChild(body); wordHost.appendChild(dot); wordHost.appendChild(fw);
    const L = { i, body, dot, fw, foot }; layers.push(L); wordLayers.push(L);
  }
  const cvs = document.createElement('canvas'); cvs.width = 500; cvs.height = 600;
  const cx = cvs.getContext('2d', { willReadFrequently: true });
  function measure(){
    const fs = 200, ox = 150, oy = 300, cs = getComputedStyle(wordHost);
    // drawn with the size it's really shown at, then magnified: this font changes shape with its size
    const F = parseFloat(getComputedStyle(base).fontSize) || fs, k = fs / F;
    cx.setTransform(1, 0, 0, 1, 0, 0); cx.clearRect(0, 0, 500, 600); cx.font = cs.fontWeight + ' ' + F + 'px ' + cs.fontFamily;
    const mt = cx.measureText('j'), tm = { actualBoundingBoxDescent: mt.actualBoundingBoxDescent * k, actualBoundingBoxLeft: mt.actualBoundingBoxLeft * k, actualBoundingBoxRight: mt.actualBoundingBoxRight * k };
    cx.setTransform(k, 0, 0, k, ox, oy); cx.fillText('j', 0, 0); cx.setTransform(1, 0, 0, 1, 0, 0);
    const m = { depth: Math.max(.06, (tm.actualBoundingBoxDescent || .22 * fs) / fs), inkL: -(tm.actualBoundingBoxLeft || 0) / fs, inkR: (tm.actualBoundingBoxRight || .3 * fs) / fs };
    m.stem = (m.inkL + m.inkR) / 2;
    const d = cx.getImageData(0, oy - Math.round(.18 * fs), 500, 1).data, runs = []; let st = -1;
    for (let x = 0; x < 500; x++){ const on = d[x * 4 + 3] > 128; if (on && st < 0) st = x; if (!on && st >= 0){ runs.push([st, x - 1]); st = -1; } }
    if (runs.length){ const r = runs[runs.length - 1]; m.stem = ((r[0] + r[1]) / 2 - ox) / fs; }
    // The j's tail tucks under the letter before it, so find where its upper part starts and where the tail begins
    const img = cx.getImageData(0, 0, 500, 600).data, ink = (x, y) => img[(y * 500 + x) * 4 + 3] > 100;
    let topL = 500, tail = 600;
    for (let y = oy - fs; y < oy; y++) for (let x = 0; x < topL; x++) if (ink(x, y)) topL = x;
    for (let y = oy; y < 600 && tail === 600; y++) for (let x = 0; x < topL - 4; x++) if (ink(x, y)){ tail = y; break; }
    // the gap between the dot and the stem. It can be slanted and only a pixel wide, so follow its middle from left to right
    const cols = [];
    for (let x = 0; x < 500; x++){
      let y = oy - fs; while (y < oy && !ink(x, y)) y++; while (y < oy && ink(x, y)) y++; const g0 = y;
      while (y < oy && !ink(x, y)) y++; if (g0 < oy && y < oy - .2 * fs) cols.push([(x + .5 - ox) / fs, ((g0 + y) / 2 - oy) / fs]);
    }
    m.gap = cols.length ? cols.filter((c, n) => n % 5 === 0 || n === cols.length - 1) : [[m.stem, -.6]];
    m.topL = topL < 500 ? (topL - ox) / fs : m.inkL; m.tailY = tail < 600 ? (tail - oy) / fs : 0;
    return m;
  }
  const px = v => v.toFixed(2) + 'px';
  function layout(){
    const M = measure(), b = base.getBoundingClientRect(); if (!b.width) return;
    const sc = b.width / (base.offsetWidth || b.width) || 1;   // the header may be scaled down
    const fs = parseFloat(getComputedStyle(base).fontSize);
    const len = parseFloat(getComputedStyle(wordHost).getPropertyValue('--foot-length')) || .55;
    const baseline = (probe.getBoundingClientRect().bottom - b.top) / sc, W = b.width / sc, H = b.height / sc; let holes = '';
    layers.forEach(L => {
      const r = document.createRange(); r.setStart(base.firstChild, L.i); r.setEnd(base.firstChild, L.i + 1);
      const gx = (r.getBoundingClientRect().left - b.left) / sc;
      const cutY = baseline + (1 - len) * M.depth * fs, groundY = baseline + M.depth * fs;
      const xl = gx + M.inkL * fs - .04 * fs, xr = gx + M.inkR * fs + .04 * fs, pivX = gx + M.stem * fs, ov = .05 * fs;
      L.foot.style.clipPath = 'inset(' + px(cutY - ov) + ' ' + px(W - xr) + ' ' + px(-.5 * fs) + ' ' + px(xl) + ')';
      L.fw.style.transformOrigin = px(pivX) + ' ' + px(cutY);
      L.foot.style.transformOrigin = px((xl + xr) / 2) + ' ' + px(groundY);
      const xt = Math.max(xl, gx + M.topL * fs - .02 * fs), yt = baseline + M.tailY * fs / 2, yb = cutY + ov / 2;   // step in above the tail, clear of the letter before
      const cut = M.gap.map(([x, y]) => [Math.min(xr, Math.max(xt, gx + x * fs)), baseline + y * fs]), cutL = [xt, cut[0][1]], cutR = [xr, cut[cut.length - 1][1]];
      const poly = pts => 'polygon(' + pts.map(([x, y]) => px(x) + ' ' + px(y)).join(',') + ')';
      L.dot.style.clipPath = poly([[xt, -.5 * fs], [xr, -.5 * fs], cutR, ...[...cut].reverse(), cutL]);
      L.body.style.clipPath = poly([cutL, ...cut, cutR, [xr, yb], [xl, yb], [xl, yt], [xt, yt]]);
      L.body.style.transformOrigin = L.dot.style.transformOrigin = px(pivX) + ' ' + px(cutY);
      holes += 'M' + xt.toFixed(2) + ' -100H' + xr.toFixed(2) + 'V' + (H + 100).toFixed(2) + 'H' + xl.toFixed(2) + 'V' + yt.toFixed(2) + 'H' + xt.toFixed(2) + 'Z';
    });
    base.style.clipPath = layers.length ? 'path(evenodd,"M-200 -200H' + (W + 200).toFixed(2) + 'V' + (H + 200).toFixed(2) + 'H-200Z' + holes + '")' : 'none';
  }
  layout();
  if (document.fonts){ document.fonts.load('800 200px Fraunces', 'j').then(layout, layout); document.fonts.ready.then(layout); }
  addEventListener('resize', layout);
  wordLayouts.push(layout);
}
buildStomp(wordHost);
window.relayoutWord = () => requestAnimationFrame(() => wordLayouts.forEach(f => f()));
// The j dances while music plays (CSS, keyed off body.playing). Nothing listens for beats.
const tbuf = new Uint8Array(1024);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
// the playing bars beside the song follow its low, middle, and high frequencies: from the sound itself where it runs through the page,
// otherwise (iPhones, speakers) from the song's map, which already holds those three levels for every 1/43 of a second
const barLo = [.5, .5, .5], barHi = [.5, .5, .5], barNow = [0, 0, 0]; let barAt = 0;
function mapBars(){
  const e = nowPulse(), t = songTime(), i = e ? Math.floor((t + .03) * e.sps) : -1; if (i < 0 || i >= e.n || reduceMotion) return null;
  const now = performance.now(), dt = Math.min(.1, (now - barAt) / 1000); barAt = now;
  const full = e.bt ? .5 + .5 * e.bt.full(Math.min(i, e.bt.n - 1)) : 1;   // smaller all round when the band is quiet
  for (let k = 0; k < 3; k++){
    const v = Math.max(e.d[i * 4 + k], i ? e.d[i * 4 - 4 + k] * .8 : 0) / 255;
    barHi[k] = Math.max(v, barHi[k] - dt * .06); barLo[k] = Math.min(v, barLo[k] + dt * .06);   // stretch between its recent softest and loudest, so every bar really moves
    const x = Math.max(0, Math.min(1, (v - barLo[k]) / Math.max(.18, barHi[k] - barLo[k]))) * full;
    barNow[k] += (x - barNow[k]) * (1 - Math.exp(-dt / (x > barNow[k] ? .025 : .11)));   // up at once, down a little slower
  }
  return barNow;
}
function barsLoop(){
  requestAnimationFrame(barsLoop);
  if (document.hidden || trip.open) return;
  const barsEl = document.querySelectorAll('.trk.playing .eqbars');
  if (!barsEl.length) return;
  const an = getAn();
  if (!an){
    const lv = mapBars();
    barsEl.forEach(el => { el.classList.toggle('vol', !!lv); el.classList.toggle('map', !!lv); [...el.children].forEach((bar, k) => { bar.style.height = ''; bar.style.transform = lv ? `scaleY(${(.14 + .86 * lv[k]).toFixed(3)})` : ''; }); });
    return;
  }
  an.getByteFrequencyData(tbuf);
  const hz0 = ctx.sampleRate / 2 / tbuf.length;
  const lvl = [[40, 250], [250, 2000], [2000, 8000]].map(([f0, f1]) => { const a0 = Math.max(1, Math.floor(f0 / hz0)), a1 = Math.ceil(f1 / hz0); let m = 0; for (let k = a0; k <= a1; k++) m += tbuf[k]; return m / ((a1 - a0 + 1) * 255); });
  barsEl.forEach(el => { el.classList.add('vol'); [...el.children].forEach((bar, k) => { bar.style.height = (16 + Math.min(1, lvl[k] * [1.4, 1.9, 2.8][k]) * 84).toFixed(0) + '%'; }); });
}
requestAnimationFrame(barsLoop);

// The title takes you back to the start: close any overlay and the open show, and return to the year list
function goHome(){
  if (trip.open) closeTrip();
  if (!$('#settings').hidden) hideSettings();
  nav.trip = nav.settings = nav.show = false;
  state.current = null; state.sourceId = null; state.meta = null;
  document.body.classList.remove('viewing'); window.relayoutWord && window.relayoutWord();
  history.replaceState(null, '', location.pathname);
  if (state.mode !== 'year') loadYear(state.year); else { renderList(); markDial(); }
  renderDetail(); fillSotd();
  setY(0, true);
}
const onShowPage = () => mq.matches && document.body.classList.contains('viewing');
// On a phone's show page the logo goes back to your place in the list; from the list it goes to the start
$('#homeLink').addEventListener('click', e => { e.preventDefault(); if (onShowPage()) closeDetail(); else goHome(); haptic(); });
$('#hdrBack').onclick = () => { closeDetail(); haptic(); };
(() => { // swipe right from the left edge to go back; where the phone has its own back swipe, it cancels ours
  const pane = $('.detail-pane'); let x0 = 0, y0 = 0, dx = 0, st = 0; // st: 0 idle, 1 watching, 2 dragging
  const rest = () => { st = 0; pane.style.transition = reduceMotion ? 'none' : 'transform .2s ease-out'; pane.style.transform = ''; };
  document.addEventListener('touchstart', e => {
    if (st){ rest(); return; }
    const t = e.touches[0];
    if (e.touches.length > 1 || t.clientX > 28 || !onShowPage() || !e.target.closest('.detail-pane, .layout')) return;
    x0 = t.clientX; y0 = t.clientY; dx = 0; st = 1;
  }, { passive: true });
  document.addEventListener('touchmove', e => {
    if (!st) return;
    const t = e.touches[0], dy = t.clientY - y0; dx = t.clientX - x0;
    if (st === 1){ if (Math.abs(dy) > 10 && Math.abs(dy) > dx){ st = 0; return; } if (dx < 10) return; st = 2; pane.style.transition = 'none'; }
    if (e.cancelable) e.preventDefault();
    if (!reduceMotion) pane.style.transform = `translateX(${Math.max(0, dx)}px)`;
  }, { passive: false });
  document.addEventListener('touchend', () => {
    if (st === 2 && dx > 80 && onShowPage()){ st = 0; pane.style.transition = 'none'; closeDetail(); haptic(); setTimeout(() => { pane.style.transform = ''; }, 60); }
    else if (st) rest();
  });
  document.addEventListener('touchcancel', () => { if (st) rest(); });
})();

// First visits: a finger presses the dial, drags it one way and back (the dial follows), then taps a year
function dialDemo(){
  const track = $('#dial'), f = $('#finger');
  if (reduceMotion) return;
  let stop = false;
  const cancel = () => { stop = true; f.hidden = true; };
  track.addEventListener('pointerdown', cancel, { once: true });
  const start = track.scrollLeft;
  // [time ms, finger x offset px, opacity, pressed]
  const K = [[0, 0, 0, 0], [350, 0, 1, 0], [550, 0, 1, 1], [1350, -120, 1, 1], [1550, -120, 1, 0], [1750, -120, 1, 0], [1950, -120, 1, 1], [2900, 0, 1, 1], [3100, 0, 1, 0], [3500, 0, 1, 0], [3650, 0, 1, 1], [3800, 0, 1, 0], [4300, 0, 0, 0]];
  const ease = t => t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  let t0 = 0, wasDown = 0;
  f.hidden = false;
  const frame = now => {
    if (stop) return;
    if (!t0) t0 = now;
    const t = now - t0;
    let i = 0; while (i < K.length - 2 && t > K[i + 1][0]) i++;
    const [ta, xa, oa, pa] = K[i], [tb, xb, ob] = K[i + 1];
    const u = ease(Math.min(1, Math.max(0, (t - ta) / (tb - ta))));
    const x = xa + (xb - xa) * u, o = oa + (ob - oa) * u, down = pa;
    if (down && !wasDown){ f.classList.remove('press'); void f.offsetWidth; f.classList.add('press'); }
    wasDown = down;
    f.style.opacity = o;
    f.style.transform = `translateX(${x}px) scale(${down ? .9 : 1})`;
    if (down) track.scrollLeft = start - x;   // the dial moves with the finger
    if (t < K[K.length - 1][0]) requestAnimationFrame(frame);
    else { f.hidden = true; track.scrollTo({ left: start, behavior: 'smooth' }); }
  };
  requestAnimationFrame(frame);
}

if (IOS && !navigator.standalone && !matchMedia('(display-mode: standalone)').matches) document.documentElement.classList.add('ios-browser');
else if (IOS) document.documentElement.classList.add('ios-app');

const topEl = $('.top');
// On phones the header folds up a touch faster than the page scrolls, so the year below is never covered while the buttons are still there
let shrinkOver = 70;
function applyShrink(){
  const p = Math.min(1, Math.max(0, getY() / (mq.matches ? shrinkOver : 140)));
  topEl.style.setProperty('--shrink', p.toFixed(3)); topEl.style.setProperty('--under', Math.min(1, Math.max(0, getY() / 30)).toFixed(2));
  topEl.classList.toggle('shrunk', p > .6 || document.body.classList.contains('viewing'));
}
function measureHeader(){
  if (document.body.classList.contains('searching')) return; // the search box has its own height; measured again when it closes
  const r = document.documentElement.style;
  topEl.classList.add('measuring'); // lifts the show page's fixed small header, which would skew the full size
  topEl.style.setProperty('--shrink', '0'); const full = topEl.offsetHeight; r.setProperty('--hdrFull', full + 'px');
  topEl.style.setProperty('--shrink', '1'); const min = topEl.offsetHeight; r.setProperty('--hdrMin', min + 'px');
  if (full - min > 20) shrinkOver = (full - min) * .92;
  topEl.classList.remove('measuring');
  applyShrink();
}
// keep the last song row clear of the player bar
function measurePlayer(){
  const pl = $('#player'), H = pl.offsetHeight;
  document.documentElement.style.setProperty('--pbar', (H + 18) + 'px');
  pl.style.setProperty('--full', H + 'px');
}
// Phones: scrolling down slims the player to its row of buttons; scrolling up or tapping between the buttons brings the title and scrubber back
const slim = { on: false, y: 0, turn: 0, hold: 0 };
const slimOK = () => mq.matches && innerHeight > 480 && !document.body.classList.contains('idle');
function setSlim(on){
  if (on && !slimOK()) on = false;
  slim.turn = slim.y = Math.max(0, getY());
  if (on === slim.on) return;
  slim.on = on; $('#player').classList.toggle('slim', on);   // on the player alone, so the phone doesn't restyle the whole page mid-animation
}
function slimScroll(){
  const inner = innerScroll() ? $('#page') : document.documentElement, max = inner.scrollHeight - (innerScroll() ? inner.clientHeight : innerHeight);
  const y = Math.max(0, Math.min(max, getY())), down = y > slim.y;
  if (performance.now() < slim.hold){ slim.y = slim.turn = y; return; }   // the app is scrolling, not you
  if (y === slim.y) return;
  if (down !== slim.down){ slim.down = down; slim.turn = slim.y; }        // measured from where you changed direction
  slim.y = y;
  if (slim.on){ if ((!down && y < 12) || slim.turn - y > 22) setSlim(false); }
  else if (max > 140 && y > 60 && y - slim.turn > 30) setSlim(true);
}
addEventListener('scroll', slimScroll, { passive: true });
$('#page').addEventListener('scroll', slimScroll, { passive: true });
{ const pl = $('#player'); let y0 = null;
  pl.addEventListener('click', e => { if (!slim.on || e.target.closest('button')) return; e.preventDefault(); e.stopPropagation(); setSlim(false); haptic(); }, true);
  pl.addEventListener('touchstart', e => { y0 = slim.on ? e.touches[0].clientY : null; }, { passive: true });
  pl.addEventListener('touchmove', e => { if (y0 != null && y0 - e.touches[0].clientY > 14){ y0 = null; setSlim(false); haptic(); } }, { passive: true }); }
// Taps in the player act the moment your finger lifts. Waiting for the browser's own click loses some on iPhones: while the page is still gliding, the first tap only stops it.
{ const pl = $('#player'); let t0 = null;
  pl.addEventListener('touchstart', e => { const t = e.touches[0], el = e.target.closest('button, .ply-bg'); t0 = e.touches.length === 1 && el ? { el, x: t.clientX, y: t.clientY, at: performance.now() } : null; }, { passive: true });
  pl.addEventListener('touchend', e => {
    const s = t0, t = e.changedTouches[0]; t0 = null;
    if (!s || performance.now() - s.at > 900 || Math.hypot(t.clientX - s.x, t.clientY - s.y) > 14) return;
    if (e.cancelable) e.preventDefault();   // no second click from the browser
    skipClick = performance.now() + 450; s.el.click();
  }, { passive: false });
  pl.addEventListener('touchcancel', () => { t0 = null; }, { passive: true });
  let skipClick = 0;
  pl.addEventListener('click', e => { if (e.isTrusted && performance.now() < skipClick && e.target.closest('button, .ply-bg')){ e.preventDefault(); e.stopImmediatePropagation(); } }, true); }
addEventListener('scroll', applyShrink, { passive: true });
$('#page').addEventListener('scroll', applyShrink, { passive: true });
addEventListener('resize', () => { measureHeader(); measurePlayer(); if (slim.on && !slimOK()) setSlim(false); });
if (document.fonts) document.fonts.ready.then(() => { measureHeader(); measurePlayer(); });
setTimeout(() => { measureHeader(); measurePlayer(); }, 0);
{ let was = false; new MutationObserver(() => { const on = document.body.classList.contains('searching'); if (was && !on) measureHeader(); was = on; }).observe(document.body, { attributes: true, attributeFilter: ['class'] }); }
$('#hdrSearch').onclick = () => { setY(0); document.body.classList.add('searching'); haptic(); setTimeout(() => $('#songq').focus(), 60); };

setInterval(() => { if (!state.casting && state.queue && document.body.classList.contains('playing') === audio.paused) syncPlay(); }, 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden){ syncPlay(); onTime(); } });

/* ---------- analytics ---------- */
function track(name, params = {}){
  try { if (window.gtag && !store.get('noStats', false)) window.gtag('event', name, params); } catch {}
}
const showParams = g => g ? { show_date: g.date, show_year: +g.date.slice(0, 4), venue: g.venue, city: g.coverage } : {};
const wrap = (fn, before) => function(...a){ try { before.apply(this, a); } catch {} return fn.apply(this, a); };
loadYear = wrap(loadYear, y => { if (window.djReady) track('select_year', { year: y }); });   // not the year the app opens on
loadOnThisDay = wrap(loadOnThisDay, () => track('on_this_day'));
openLibrary = wrap(openLibrary, () => track('open_library'));
openShow = wrap(openShow, (g, id, auto) => { if (!auto) track('open_show', { ...showParams(g), from: state.mode }); });
loadTrack = wrap(loadTrack, i => { const q = state.queue; if (q && q.tracks[i]) track('play_song', { song: q.tracks[i].title, track_number: i + 1, ...showParams(q.show), recording: q.id, from: state.mode, output: state.casting ? 'cast' : state.remote ? 'airplay' : 'device' }); });
onEnded = wrap(onEnded, () => { const q = state.queue; if (q) track('song_complete', { song: q.tracks[q.index].title, ...showParams(q.show) }); });
runSearch = wrap(runSearch, raw => track('search', { search_term: String(raw).trim().slice(0, 100) }));
openTrip = wrap(openTrip, () => { trip.openedAt = Date.now(); track('trip_out_open'); });
closeTrip = wrap(closeTrip, () => { if (trip.open) track('trip_out_close', { seconds: Math.round((Date.now() - (trip.openedAt || Date.now())) / 1000) }); });
const rollDiceOriginal = rollDice;
rollDice = wrap(rollDice, () => track('trip_out_roll'));
openEqFull = wrap(openEqFull, () => track('open_equalizer'));
openSpeakers = wrap(openSpeakers, () => track('open_speakers', { browser: window.WebKitPlaybackTargetAvailabilityEvent ? 'airplay' : castReady ? 'cast' : 'other' }));
setRemote = wrap(setRemote, on => { if (!!on !== !!state.remote) track(on ? 'airplay_connect' : 'airplay_disconnect'); });
castStart = wrap(castStart, () => { if (!state.casting) track('cast_connect'); });
toggleFavShow = wrap(toggleFavShow, g => track(isFavShow(keyOf(g)) ? 'unsave_show' : 'save_show', showParams(g)));
toggleFavSong = wrap(toggleFavSong, (g, m, i) => track(isFavSong(m.id, i) ? 'unsave_song' : 'save_song', { song: m.tracks[i].title, ...showParams(g) }));
onAudioError = wrap(onAudioError, () => { const q = state.queue; if (q) track('song_error', { song: q.tracks[q.index].title, recording: q.id }); });
// buttons wired before the wrapping above still point at the originals, so point them at the tracked versions
$('#tripBtn').onclick = () => openTrip();
$('#bDice').removeEventListener('click', rollDiceOriginal); $('#bDice').addEventListener('click', () => rollDice());
$('#setEq').onclick = () => openEqFull(); $('#castBtn').onclick = () => openSpeakers();
$('#otd').onclick = () => loadOnThisDay(); $('#libBtn').onclick = () => openLibrary();
// taps that aren't functions of their own
document.addEventListener('click', e => {
  const t = e.target;
  const tab = t.closest('.tab'); if (tab) track('view_tab', { tab: tab.dataset.tab });
  const rec = t.closest('.rec'); if (rec) track('change_recording', { recording: rec.dataset.id });
  const lv = t.closest('[data-loved]'); if (lv) track('top50_pick', { show_date: lv.dataset.loved });
  if (t.closest('#lovedMore')) track('top50_shuffle');
  const so = t.closest('[data-sotd]'); if (so) track('show_of_the_day', { action: so.dataset.sotd });
  const chip = t.closest('#presets .chip'); if (chip) track('eq_preset', { preset: chip.dataset.p });
  if (t.closest('#setBtn')) track('open_settings');
  if (t.closest('#homeLink')) track('go_home');
}, true);
// minutes of actual listening, one event per minute played
let listenSec = 0;
setInterval(() => {
  const playing = state.casting ? remotePlaying() : (state.queue && !audio.paused);
  if (!playing) return;
  if (++listenSec % 60 === 0){ const q = state.queue; track('listen_minute', { song: q.tracks[q.index].title, ...showParams(q.show), trip_out: trip.open ? 1 : 0 }); }
}, 1000);

/* ---------- the j follows the song ----------
   Uses the same small beat map as Trip out. Hops start a little early so the foot lands on the beat. How big they are follows how loud the
   band really is, measured against the loudest this recording has been; in quiet stretches it also takes every other beat. Where there's
   no clear beat it only sways. Until the map arrives, the plain CSS dance carries on. */
const danceWanted = () => { const n = navigator.connection; return !reduceMotion && !document.hidden && document.body.classList.contains('playing') && !(n && (n.saveData || n.type === 'cellular')); };
// Finds the beat in a pulse: tempo first, over several seconds at a time, then the chain of beats that best fits both the tempo and the hits
function findBeats(d, n, sps){
  const on = new Float32Array(n), x = new Float32Array(n);
  for (let i = 2; i < n; i++){ const o = i * 4; let v = 0;
    for (let b = 0; b < 3; b++){ const a = d[o + b] / 255, p = Math.max(d[o - 4 + b], d[o - 8 + b]) / 255; v += Math.max(0, a - p) * [1, .7, .8][b]; }
    x[i] = v; }
  // even out: compare each hit with the couple of seconds around it
  const W = Math.round(sps * 1.5), sum = new Float64Array(n + 1), sq = new Float64Array(n + 1);
  for (let i = 0; i < n; i++){ sum[i + 1] = sum[i] + x[i]; sq[i + 1] = sq[i] + x[i] * x[i]; }
  for (let i = 0; i < n; i++){ const a = Math.max(0, i - W), b = Math.min(n, i + W), m = (sum[b] - sum[a]) / (b - a), s = Math.sqrt(Math.max(1e-6, (sq[b] - sq[a]) / (b - a) - m * m)); on[i] = Math.min(4, Math.max(0, (x[i] - m) / (s + .02))); }
  // tempo every two seconds
  const P0 = Math.round(sps * .33), P1 = Math.round(sps * 1.0), K = P1 - P0 + 1, hop = Math.round(sps * 2), win = Math.round(sps * 9), T = Math.max(1, Math.ceil(n / hop)), sal = [], conf = [];
  for (let t = 0; t < T; t++){
    const a = Math.max(0, Math.min(n - win, t * hop - (win >> 1))), b = Math.min(n, a + win), ac = l => { let s = 0; for (let i = a + l; i < b; i++) s += on[i] * on[i - l]; return s / Math.max(1, b - a - l); };
    const c0 = ac(0) + 1e-6; let mean = 0; for (let i = a; i < b; i++) mean += on[i]; mean /= Math.max(1, b - a); const base = mean * mean, L = new Float32Array(P1 * 4 + 6);
    for (let l = P0 >> 1; l < L.length; l++) L[l] = (ac(l) - base) / c0;
    const at = l => { const i = Math.floor(l), f = l - i; return L[i] * (1 - f) + L[i + 1] * f; }, row = new Float32Array(K); let mx = 0;
    for (let k = 0; k < K; k++){ const p = P0 + k, sec = p / sps; let v = 0; for (let h = 1; h <= 4; h++){ let m = -1; for (let q = -h * .5; q <= h * .5; q += .5) m = Math.max(m, at(p * h + q)); v += m * [0, 1, .9, .6, .7][h]; }
      row[k] = Math.max(0, v / 3.2) * Math.exp(-.5 * (Math.log2(sec / .52) / .55) ** 2); mx = Math.max(mx, row[k]); }
    sal.push(row); conf.push(mx);
  }
  // the tempo may drift but not leap
  const path = new Int16Array(T), back = []; let cur = sal[0].slice();
  for (let t = 1; t < T; t++){ const nx = new Float32Array(K), bk = new Int16Array(K);
    let best = 0; for (let k = 0; k < K; k++) if (cur[k] > cur[best]) best = k;
    for (let k = 0; k < K; k++){ let v = cur[best] - .22, w = best; for (let j = Math.max(0, k - 3); j <= Math.min(K - 1, k + 3); j++){ const c = cur[j] - .012 * Math.abs(j - k); if (c > v){ v = c; w = j; } } nx[k] = v + sal[t][k]; bk[k] = w; }
    back.push(bk); cur = nx; }
  let k = 0; for (let i = 1; i < K; i++) if (cur[i] > cur[k]) k = i; for (let t = T - 1; t >= 0; t--){ path[t] = k; if (t) k = back[t - 1][k]; }
  const per = i => { const f = Math.min(T - 1, i / hop), a = Math.floor(f), b = Math.min(T - 1, a + 1); return P0 + path[a] + (path[b] - path[a]) * (f - a) * (Math.abs(path[b] - path[a]) < 5); };
  // the chain of beats
  const sc = new Float32Array(n), pr = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++){ const p = per(i); let v = 0, w = -1; for (let j = Math.max(0, Math.round(i - p * 1.6)), e = Math.round(i - p * .6); j <= e; j++){ const g = Math.log((i - j) / p), c = sc[j] - 60 * g * g; if (c > v){ v = c; w = j; } }
    sc[i] = v * .995 + on[i] + .35 * ((on[i - 1] || 0) + (on[i + 1] || 0)); pr[i] = w; }
  let e = n - 1; for (let i = Math.max(0, Math.round(n - per(n - 1) * 1.5)); i < n; i++) if (sc[i] > sc[e]) e = i;
  const beats = []; for (; e >= 0; e = pr[e]) beats.push(e); beats.reverse();
  return { beats, hit: i => on[i] || 0, sure: i => conf[Math.min(T - 1, Math.round(i / hop))] };
}
function jHop(a, ms){
  const small = $('.top').classList.contains('shrunk'), d = v => (v * a).toFixed(2) + 'deg', z = (x, y) => `${(1 + x * a).toFixed(4)} ${(1 + y * a).toFixed(4)}`, o = { duration: ms };
  const E = ['ease-out', 'ease-in-out', 'ease-out', 'ease-in', 'ease-out', 'ease-out', 'ease-in-out', 'linear'], T = [0, .12, .42, .56, .7, .78, .88, 1], lift = small ? 23 : 19;
  const go = (el, key, vals) => el.animate(vals.map((v, i) => ({ offset: T[i], easing: E[i], [key]: v })), o);
  wordLayers.forEach(L => {
    go(L.fw, 'rotate', [0, -3, lift, lift * .9, 0, -2.2, .4, 0].map(d));
    go(L.foot, 'scale', [z(0, 0), z(.022, -.03), z(-.03, .037), z(-.022, .03), z(.075, -.105), z(-.022, .022), z(.007, -.007), z(0, 0)]);
    [L.body, L.dot].forEach(el => { go(el, 'rotate', [0, 0, 2.2, 1.9, -.5, 0, 0, 0].map(d)); go(el, 'scale', [z(0, 0), z(0, -.015), z(0, .011), z(0, .009), z(.015, -.03), z(0, .007), z(0, 0), z(0, 0)]); });
    go(L.dot, 'translate', [0, .02, -.075, -.066, .012, 0, 0, 0].map(v => `0 ${(v * a).toFixed(4)}em`));
  });
}
// beats and loudness for a song, worked out once it has all arrived, and once early so the dance needn't wait
const tapeLoud = new Map();   // the loudest each recording has been, so a quiet song on a loud tape counts as quiet
function songBeats(e, tape){
  if (e.bt && (e.bt.n === e.n || !e.done && e.n < e.bt.n * 2)) return e.bt;
  if (!e.done && e.n < e.sps * 20) return e.bt || null;
  const n = e.n, f = findBeats(e.d, n, e.sps), W = Math.round(e.sps * 1.6), pw = new Float64Array(n + 1), step = 21, lv = [];
  for (let i = 0; i < n; i++) pw[i + 1] = pw[i] + 10 ** ((e.d[i * 4 + 3] >> 2) / 10.5);
  const loud = i => { const a = Math.max(0, i - W), b = Math.min(n, i + W); return 10.5 * Math.log10((pw[b] - pw[a]) / Math.max(1, b - a) + 1e-9); };
  for (let i = 0; i < n; i += step) lv.push(loud(i)); lv.sort((a, b) => a - b);
  const top = Math.max(tapeLoud.get(tape) || 0, lv[Math.floor(lv.length * .95)] || 0, 42); tapeLoud.set(tape, top);
  return e.bt = { n, ...f, full: i => Math.min(1, Math.max(0, 1 - (Math.max(top, tapeLoud.get(tape)) - 1.5 - loud(i)) / 13)) };   // 1 at full tilt, 0 at a hush
}
let jLast = -9, jSong = null, jWait = 0, jCalm = false, jSide = 0;
setInterval(() => {
  const e = danceWanted() && !tripIsOpen() ? nowPulse() : null, q = state.queue, bt = e && e.n > 0 && !e.failed ? songBeats(e, q.id) : null;
  document.body.classList.toggle('beat', !!bt);
  if (!bt || jWait) return;
  const t = songTime(), key = pulseKey(q.tracks[q.index]), B = bt.beats, sps = e.sps;
  if (key !== jSong || t < jLast - 1.5 || t > jLast + 4){ jSong = key; jLast = t; }
  let lo = 0, hi = B.length; const from = Math.max(t + .3, jLast + .3) * sps; while (lo < hi){ const m = (lo + hi) >> 1; if (B[m] < from) lo = m + 1; else hi = m; }
  const now = Math.round(t * sps), full = bt.full(now), gap = (B[lo + 1] - B[lo]) / sps || .55;
  jCalm = jCalm ? full < .62 : full < .45;                 // every other beat when it's quiet, on whichever ones hit harder
  if (jCalm && lo + 1 < B.length){ let s = 0; for (let k = Math.max(0, lo - 12); k < Math.min(B.length, lo + 12); k++) s += (k & 1 ? -1 : 1) * bt.hit(B[k]); if (Math.abs(s) > 3) jSide = s > 0 ? 0 : 1; if ((lo & 1) !== jSide) lo++; }
  const sure = lo < B.length && bt.sure(now) > .085, every = gap * (jCalm ? 2 : 1), len = Math.min(.66, Math.max(.36, every * .95)), land = len * .7;
  const at = sure ? B[lo] / sps : Math.max(jLast + 1.15, t + land), wait = at - land - t; if (wait > .1) return;   // look again nearer the time
  const a = sure ? .12 + 1.03 * bt.full(Math.round(at * sps)) ** 1.2 : .1 + .3 * full;
  jLast = at; jWait = setTimeout(() => { jWait = 0; if (document.body.classList.contains('beat')) jHop(a, len * 1000); }, Math.max(0, wait * 1000));
}, 50);

/* ---------- the song's pulse ----------
   Trip out follows the recording itself, not the sound coming out, so volume and the equalizer make no difference. Our helper listens to the song and sends back just its beats and levels
   (api/pulse.mjs): about 10 KB a minute. The phone never downloads or decodes the song a second time. Asked for while a song plays with the app on screen. */
const playTime = () => state.casting && remotePlayer ? remotePlayer.currentTime : audio.currentTime;
// Players only report their time now and then, so this fills in the moments between
const sung = { ct: -1, c: 0, at: 0 };
function songTime(){
  const ct = playTime(), now = performance.now() / 1000, guess = sung.c + Math.min(.6, now - sung.at);
  if (ct === sung.ct) return audio.paused && !state.casting ? ct : guess;
  const off = ct - guess; sung.c = Math.abs(off) > .15 ? ct : guess + off * .25; sung.ct = ct; sung.at = now; return sung.c;
}
const pulses = new Map();   // the last few songs, by address
function pulseKey(tr){
  if (!tr) return null;
  if (tr.pk === undefined){ const m = /\/download\/([^/]+)\/(.+\.mp3)$/i.exec(tr.alt || ''); try { tr.pk = m ? `id=${m[1]}&f=${encodeURIComponent(decodeURIComponent(m[2]))}` : null; } catch { tr.pk = null; } }
  return tr.pk;
}
const nowPulse = () => { const q = state.queue; return q ? pulses.get(pulseKey(q.tracks[q.index])) || null : null; };
const aheadWanted = () => !!(state.queue && (tripIsOpen() || danceWanted()));
const pulseOk = () => { const q = state.queue, k = q && pulseKey(q.tracks[q.index]), e = pulses.get(k); return !!k && !(e && e.failed); };
const aheadReady = () => { const e = nowPulse(); return !!e && e.n > 0 && playTime() * e.sps < e.n; };
async function hearSong(key){
  let e = pulses.get(key), now = performance.now();
  if (e && (e.busy || e.done || e.failed || now < e.retry)) return;
  if (!e){ e = { d: new Uint8Array(1 << 16), n: 0, sps: 43.07, tries: 0, retry: 0, since: now }; pulses.set(key, e);
    for (const k of pulses.keys()){ if (pulses.size <= 4) break; if (k !== key && !pulses.get(k).busy) pulses.delete(k); } }
  e.busy = true; e.ctl = new AbortController();
  let quiet = 0; const alive = () => { clearTimeout(quiet); quiet = setTimeout(() => e.ctl.abort(), 20000); };   // never wait on a stalled connection
  let at = 0, head = [];
  const add = part => {
    let k = 0;
    while (head.length < 8 && k < part.length) head.push(part[k++]);
    if (head.length === 8 && !at){ if (String.fromCharCode(...head.slice(0, 4)) !== 'DJP1') throw new Error('not a pulse'); e.sps = (head[4] * 256 + head[5]) / 100; }
    const len = part.length - k; if (!len) return;
    if (at + len > e.d.length){ const d = new Uint8Array(Math.max(e.d.length * 2, at + len)); d.set(e.d); e.d = d; }
    e.d.set(k ? part.subarray(k) : part, at); at += len; e.n = Math.max(e.n, at >> 2);
  };
  try {
    alive();
    const res = await fetch('api/pulse?' + key + '&v=2', { signal: e.ctl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    if (res.body && res.body.getReader){ const rd = res.body.getReader(); for (;;){ const { value, done } = await rd.read(); if (done) break; alive(); add(value); } }
    else add(new Uint8Array(await res.arrayBuffer()));
    if (!e.n) throw new Error('empty');
    e.done = true;
  } catch { e.tries++; e.retry = performance.now() + 4000 * e.tries; if (e.tries >= 3){ e.failed = true; e.failedAt = performance.now(); } }
  clearTimeout(quiet); e.busy = false;
}
function aheadStop(){ pulses.forEach(e => { if (e.busy) try { e.ctl.abort(); } catch {} }); }
function keepHearing(){
  if (!aheadWanted()) return;
  const q = state.queue, key = pulseKey(q.tracks[q.index]); if (!key) return;
  hearSong(key);
  const e = pulses.get(key), nx = q.tracks[q.index + 1];
  if (e && e.done && nx && pulseKey(nx) && e.n / e.sps - playTime() < 30) hearSong(pulseKey(nx));   // have the next song ready for a segue
}
setInterval(keepHearing, 700);

addEventListener('hashchange', () => { if (location.hash.length > 1) location.reload(); });

// Tap the version number five times to stop (or resume) counting this device in analytics
let verTaps = 0, verT = 0;
$('#appVersion').onclick = () => {
  clearTimeout(verT); verT = setTimeout(() => verTaps = 0, 1500);
  if (++verTaps < 5) return; verTaps = 0;
  const off = !store.get('noStats', false); store.set('noStats', off);
  try { if (window.gtag) window.gtag('consent', 'update', { analytics_storage: off ? 'denied' : 'granted' }); } catch {}
  toast(off ? 'This device is no longer counted in analytics' : 'This device is counted in analytics again'); haptic();
};
$('#setCalm').checked = store.get('calm', false);
$('#setCalm').onchange = e => store.set('calm', e.target.checked);

/* ---------- closing the app ----------
   Some phones keep a swiped-away Home Screen app running. When the page is told it's going away, stop the music, let go of the
   lock screen player, and cancel downloads. Switching apps or locking the phone doesn't send this, so music keeps playing then. */
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
let shutDown = false;
addEventListener('pagehide', () => {
  shutDown = state.closing = true;
  const q = state.queue;
  if (q && !state.casting && audio.currentTime > 1) store.set('resume', { g: gmin(q.show), id: q.id, index: q.index, t: audio.currentTime });
  [audio, spare && spare.el, twin.el].forEach(a => { if (a) try { a.pause(); a.removeAttribute('src'); a.load(); } catch {} });
  if (!danceWanted()) aheadStop();
  if (ctx) try { ctx.suspend(); } catch {}
  if ('mediaSession' in navigator) try { navigator.mediaSession.playbackState = 'none'; navigator.mediaSession.metadata = null; } catch {}
});
// If the phone brings that same page back, start over instead of showing a silent leftover
addEventListener('pageshow', e => {
  if (!shutDown || !e.persisted) return;
  if (standalone) history.replaceState(null, '', location.pathname);
  location.reload();
});
/* ---------- boot ---------- */
async function boot(){
  buildDial(); buildEq(); saveEq(); renderDetail();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  // Only a shared link opens a show. iPhones never open links in the Home Screen app, so a show in its address was just saved with the icon.
  if (standalone && IOS && location.hash) history.replaceState(null, '', location.pathname);
  const [id, at] = decodeURIComponent(location.hash.slice(1)).split('@');
  if (id) history.replaceState(null, '', location.pathname);   // read once, then cleared, so Back lands on the list
  if (id){
    state.loading = true; state.label = 'Finding your show…'; renderList();
    try {
      const m = await fetchMeta(id);
      const date = String(one(m.md && m.md.date) || '').slice(0, 10);
      if (date){
        await loadYear(+date.slice(0, 4));
        const g = state.shows.find(x => x.sources.some(s => s.identifier === id)) || state.shows.find(x => x.date === date);
        if (g){
          openShow(g, id); window.djReady = true;
          // a shared moment: line up that song at that spot, ready to play
          const mm = (at || '').match(/^(\d+):(\d+)$/);
          if (mm){
            const i = Math.max(0, Math.min(+mm[1] - 1, m.tracks.length - 1)), t = +mm[2];
            state.queue = { id: m.id, tracks: m.tracks, show: g, index: i };
            audio.preload = 'metadata'; audio.src = m.tracks[i].url;
            audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = t; } catch {} }, { once: true });
            ['#play', '#seek', '#back15', '#fwd15'].forEach(s => $(s).disabled = false);
            updateNowPlaying(); toast(`Shared moment at ${clock(t)}. Press play.`);
          } else restoreSession();
          loadTop50(); return;
        }
      }
    } catch {}
  }
  await loadYear(state.year);
  window.djReady = true;
  restoreSession();
  setTimeout(dialDemo, 400);
  loadTop50();
}
boot();
})();
