// A small go-between for archive.org. It asks once, trims the answer to what the app shows, and lets Vercel keep the
// result, so lists open quickly and phones download far less. The app goes to archive.org itself if this ever fails.
//   ?year=1977   every recording from a year      ?top=1    recordings of the 50 best-loved shows
//   ?show=ID     one recording's songs and notes  ?why=ID   one line from a listener's review
const API = 'https://archive.org';
const FIELDS = ['identifier', 'title', 'date', 'venue', 'coverage', 'avg_rating', 'num_reviews', 'source', 'downloads'];
const one = v => Array.isArray(v) ? v[0] : v;

async function getJSON(url){
  const r = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'deadjams (deadjams-app.vercel.app)' } });
  if (!r.ok) throw new Error('archive.org answered ' + r.status);
  const t = await r.text(); getJSON.bytes = t.length; return JSON.parse(t);
}
async function search(q, rows, sort){
  const p = new URLSearchParams({ q, rows: String(rows), page: '1', output: 'json' });
  FIELDS.forEach(f => p.append('fl[]', f)); p.append('sort[]', sort);
  const d = await getJSON(`${API}/advancedsearch.php?${p}`);
  if (!d.response || !Array.isArray(d.response.docs)) throw new Error('unexpected answer');
  return d.response.docs;
}
// Same rules as kind() and slotOf() in app.js, applied before the long text is cut
function kind(d){
  const t = `${one(d.source) || ''} ${d.identifier}`.toLowerCase();
  if (/matrix|\bmtx\b/.test(t)) return 'Matrix';
  if (/sbd|soundboard/.test(t)) return 'Soundboard';
  if (/\baud\b|audience|\bfob\b|\bmics?\b|schoeps|nakamichi|neumann|sennheiser|\bakg\b|beyer|sony ecm|\becm-?\d/.test(t)) return 'Audience';
  return 'Recording';
}
function slot(d){
  const t = `${d.identifier || ''} ${one(d.title) || ''}`.toLowerCase();
  if (/\bearly\b|[._-]early|early[ _-]?show/.test(t)) return 'early';
  if (/\blate\b|[._-]late|late[ _-]?show/.test(t)) return 'late';
  return '';
}
function slim(d){
  const o = { identifier: d.identifier, date: String(one(d.date) || '').slice(0, 10), kind: kind(d) }, s = slot(d);
  if (s) o.title = s + ' show';
  if (one(d.venue)) o.venue = one(d.venue);
  if (one(d.coverage)) o.coverage = one(d.coverage);
  if (d.avg_rating) o.avg_rating = Math.round(d.avg_rating * 100) / 100;
  if (d.num_reviews) o.num_reviews = +d.num_reviews;
  if (d.downloads) o.downloads = +d.downloads;
  const src = String(one(d.source) || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (src) o.source = src.slice(0, 160);
  return o;
}
function topDocs(docs){
  const by = new Map();
  for (const d of docs){
    const date = String(one(d.date) || '').slice(0, 10), [, m, dd] = date.split('-').map(Number);
    if (!(m >= 1 && m <= 12 && dd >= 1)) continue;
    const k = date + '|' + slot(d); if (!by.has(k)) by.set(k, []); by.get(k).push(d);
  }
  const rank = g => { const n = g.reduce((a, d) => a + (+d.num_reviews || 0), 0), sum = g.reduce((a, d) => a + (+d.avg_rating || 0) * (+d.num_reviews || 0), 0); return (sum + 4.2 * 25) / (n + 25); };
  return [...by.values()].sort((a, b) => rank(b) - rank(a)).slice(0, 50).flat();
}
const useful = r => (+r.stars || 0) * 2 + Math.min(String(r.reviewbody || '').length, 1500) / 300;
async function metadata(id){
  const d = await getJSON(`${API}/metadata/${encodeURIComponent(id)}`);
  const c = [].concat((d.metadata && d.metadata.collection) || []);
  if (!d.files || !c.includes('GratefulDead')){ const e = new Error('not a Grateful Dead recording'); e.status = 404; throw e; }
  return d;
}
// a few reviews run to tens of thousands of characters; the app gets those in full when someone asks for all reviews
const clip = t => { t = String(t || ''); return t.length > 2500 ? t.slice(0, 2500).replace(/\s+\S*$/, '') + '…' : t; };
function slimShow(d){
  const fmt = ['VBR MP3', 'MP3', '128Kbps MP3', '64Kbps MP3', 'Ogg Vorbis'].find(p => d.files.some(f => f.format === p));
  const by = new Map(d.files.map(f => [f.name, f])), m = d.metadata, md = {};
  ['date', 'source', 'lineage', 'taper', 'transferer', 'addeddate', 'notes', 'description'].forEach(k => { if (m[k]) md[k] = m[k]; });
  const said = r => Math.min(String(r.reviewbody || '').length, 1500), rev = (d.reviews || []).slice().sort((a, b) => (+b.stars || 0) - (+a.stars || 0) || said(b) - said(a));   // same order as the app
  return {
    server: d.server || d.d1, dir: d.dir, metadata: md, reviewCount: rev.length,
    files: d.files.filter(f => f.format === fmt).map(f => { const o = by.get(f.original) || {}; return { name: f.name, format: f.format, track: f.track, title: f.title || o.title, length: f.length || o.length }; }),
    reviews: rev.slice(0, 10).map(r => ({ reviewer: r.reviewer, reviewtitle: r.reviewtitle, reviewbody: clip(r.reviewbody), reviewdate: r.reviewdate, stars: r.stars }))
  };
}
function whyLine(d){
  const text = h => String(h || '').replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  for (const r of (d.reviews || []).slice().sort((a, b) => useful(b) - useful(a))){
    const t = text(r.reviewbody).split(/(?<=[.!?])\s+/).find(x => x.length >= 30 && x.length <= 170);
    if (t) return { text: t, who: r.reviewer || 'A listener' };
  }
  return null;
}
const DAY = 86400;
module.exports = async (req, res) => {
  const q = req.query || {}, id = String(q.show || q.why || '');
  try {
    let out, keep = 7 * DAY;
    if (q.year){
      const y = +q.year; if (!(Number.isInteger(y) && y >= 1965 && y <= 1995)) return res.status(400).json({ error: 'year must be 1965 to 1995' });
      out = (await search(`collection:GratefulDead AND year:${y}`, 3000, 'date asc')).map(slim);
      if (!out.length) throw new Error('empty list');
    } else if (q.top){
      out = topDocs(await search('collection:GratefulDead AND num_reviews:[12 TO 100000]', 600, 'avg_rating desc')).map(slim);
      if (!out.length) throw new Error('empty list');
    } else if (id){
      if (!/^[\w.-]{1,150}$/.test(id)) return res.status(400).json({ error: 'bad id' });
      const d = await metadata(id); out = q.why ? whyLine(d) : slimShow(d); keep = DAY * (q.why ? 30 : 7);
    } else return res.status(400).json({ error: 'ask for year, top, show, or why' });
    // Vercel keeps the answer for a week or more and refreshes it behind the scenes after that
    res.setHeader('Cache-Control', `public, max-age=${DAY}, s-maxage=${keep}, stale-while-revalidate=${30 * DAY}`);
    res.setHeader('X-Archive-Bytes', String(getJSON.bytes || 0));   // size before trimming, to see what this saves
    res.status(200).json(out);
  } catch (e){
    res.setHeader('Cache-Control', 'no-store');
    res.status(e.status || 502).json({ error: e.message });
  }
};
