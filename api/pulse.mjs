// Listens to one song and answers with only its pulse: for every 1/43 of a second, how strong the bass, mids, and highs are,
// and whether a beat or a picked note lands there. About 10 KB a minute, where the song itself is over 1 MB a minute,
// so Trip out can follow the music on phones without downloading or decoding the song again.
//   ?id=RECORDING&f=FILE.mp3          the pulse, sent as it is worked out
//   ?id=RECORDING&f=FILE.mp3&info=1   a short summary, for checking
// Bytes: "DJP1", steps per second x 100 (two bytes, high first), two spare, then four bytes a step: bass, mid, high, and marks
// (1 beat, 2 note, and the upper six bits are the real loudness, about a decibel a step). &v=2 only keeps older saved copies from being used.
//   &info=2   the whole pulse as text, for testing
const HOP = 1024;
export class Listener {
  constructor(rate){
    this.rate = rate; this.n = 0; this.step = 0; this.acc = [0, 0, 0]; this.all = 0; this.out = [];
    const k = hz => 1 - Math.exp(-2 * Math.PI * hz / rate);
    this.k = [k(42), k(140), k(140), k(320), k(2600), k(4800)]; this.z = [0, 0, 0, 0, 0, 0];
    this.ref = [0, 0, 0]; this.prev = [0, 0, 0]; this.avgB = .05; this.avgN = .05; this.lastB = -99; this.lastN = -99; this.beats = 0; this.notes = 0;
  }
  feed(l, r, n){
    const z = this.z, k = this.k, a = this.acc;
    for (let i = 0; i < n; i++){
      const x = (l[i] + r[i]) * .5;
      z[0] += k[0] * (x - z[0]); z[1] += k[1] * (x - z[0] - z[1]); z[2] += k[2] * (z[1] - z[2]);
      z[3] += k[3] * (x - z[3]); z[4] += k[4] * (x - z[3] - z[4]); z[5] += k[5] * (x - z[5]);
      this.all += x * x; const h = x - z[5]; a[0] += z[2] * z[2]; a[1] += z[4] * z[4]; a[2] += h * h;
      if (++this.n === HOP){ this.n = 0; this.mark(); }
    }
  }
  mark(){
    const sps = this.rate / HOP, slow = Math.exp(-1 / (sps * 9)), t = this.step++ / sps, v = [0, 0, 0];
    for (let i = 0; i < 3; i++){
      const e = Math.sqrt(this.acc[i] / HOP); this.acc[i] = 0;
      this.ref[i] = Math.max(e, this.ref[i] * slow, 1e-4);   // the loudest it has been lately, so quiet tapes count as much as loud ones
      v[i] = e / this.ref[i];
    }
    const db = Math.max(0, v[0] - this.prev[0]), dn = Math.max(0, v[1] - this.prev[1]) * .6 + Math.max(0, v[2] - this.prev[2]) * .6;
    let m = 0;
    if (db > this.avgB * 1.9 + .07 && t - this.lastB > .26){ m |= 1; this.lastB = t; this.beats++; }
    if (dn > this.avgN * 1.9 + .06 && t - this.lastN > .11){ m |= 2; this.lastN = t; this.notes++; }
    this.avgB += (db - this.avgB) * .04; this.avgN += (dn - this.avgN) * .04;
    for (let i = 0; i < 3; i++) this.prev[i] += (v[i] - this.prev[i]) * .7;
    const loud = Math.max(0, Math.min(63, Math.round((10 * Math.log10(this.all / HOP + 1e-9) + 60) * 1.05))); this.all = 0;   // how loud it really is: 0 is silence, 63 is as loud as it gets
    this.out.push(Math.round(v[0] * 255), Math.round(v[1] * 255), Math.round(v[2] * 255), m | loud << 2);
  }
  take(){ const b = Buffer.from(this.out); this.out = []; return b; }
}
export default async function handler(req, res){
  const id = String(req.query.id || ''), f = String(req.query.f || ''), info = !!req.query.info, t0 = Date.now();
  const bad = (code, msg) => { res.setHeader('Cache-Control', 'no-store'); res.status(code).json({ error: msg }); };
  if (!/^[\w.-]{1,150}$/.test(id) || !/\.mp3$/i.test(f) || f.length > 300 || f.split('/').some(p => !p || p === '..' || p === '.')) return bad(400, 'bad id or file');
  let decoder;
  try {
    const url = `https://archive.org/download/${encodeURIComponent(id)}/${f.split('/').map(encodeURIComponent).join('/')}`;
    const ua = { headers: { 'user-agent': 'deadjams (deadjams-app.vercel.app)' } };
    const [about, song, mod] = await Promise.all([fetch(`https://archive.org/metadata/${encodeURIComponent(id)}/metadata`, ua).then(r => r.json()), fetch(url, ua), import('mpg123-decoder')]);
    if (![].concat(about?.result?.collection || []).includes('GratefulDead')){ song.body?.cancel?.(); return bad(404, 'not a Grateful Dead recording'); }
    if (!song.ok || !song.body) return bad(502, 'archive.org answered ' + song.status);
    decoder = new mod.MPEGDecoder(); await decoder.ready;
    let ear = null, bytes = 0, first = 0, sent = 0, errors = 0;
    const start = () => {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'public, max-age=2592000, s-maxage=31536000, immutable');
      const h = Buffer.from('DJP1\0\0\0\0', 'latin1'); h.writeUInt16BE(Math.round(ear.rate / HOP * 100), 4); res.status(200); res.write(h);
    };
    for await (const part of song.body){
      bytes += part.length;
      const { channelData: c, samplesDecoded: n, sampleRate, errors: er } = decoder.decode(part);
      errors += er ? er.length : 0;
      if (!n) continue;
      if (!ear){ ear = new Listener(sampleRate); if (!info) start(); }
      ear.feed(c[0], c[1] || c[0], n);
      if (!info && ear.out.length >= 1200){ const b = ear.take(); sent += b.length; res.write(b); if (!first) first = Date.now() - t0; }
    }
    if (!ear) return bad(502, 'no sound found');
    if (req.query.info === '2'){ res.setHeader('Cache-Control', 'no-store'); return res.status(200).send(ear.rate + ' ' + ear.take().toString('base64')); }
    if (info){ const s = ear.step * HOP / ear.rate; res.setHeader('Cache-Control', 'no-store'); return res.status(200).json({ seconds: Math.round(s), rate: ear.rate, songBytes: bytes, pulseBytes: ear.step * 4 + 8, beatsPerMinute: Math.round(ear.beats / s * 60), notesPerMinute: Math.round(ear.notes / s * 60), errors, tookMs: Date.now() - t0 }); }
    res.end(ear.take());
  } catch (e){
    if (res.headersSent) res.destroy(e); else bad(502, String(e.message || e));
  } finally { try { decoder && decoder.free(); } catch {} }
}
