// Table Call: zero-dependency server. Guests scan a QR code, staff see requests live.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = +process.env.PORT || 3000;
const PIN = process.env.STAFF_PIN || '1234';
const TABLES = +process.env.TABLES || 20;
const SECRET = process.env.SECRET || crypto.randomBytes(16).toString('hex');
if (!process.env.SECRET) console.warn('WARNING: SECRET not set. QR codes will stop working when the server restarts. Set SECRET.');
if (!process.env.STAFF_PIN) console.warn('WARNING: STAFF_PIN not set. Using default 1234. Set STAFF_PIN.');

const TYPES = ['server', 'check', 'refill', 'other'];
const OTHER = ['Napkins / utensils', 'To-go boxes', 'Menu or allergy question', 'Something else'];
const MAX_AGE = 2 * 3600 * 1000;

const hmac = s => crypto.createHmac('sha256', SECRET).update(s).digest('hex');
const tableKey = n => hmac('table' + n).slice(0, 10);
const staffToken = () => hmac('staff');
const same = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };

const reqs = new Map(), guests = new Set(), staff = new Set(), hits = new Map();
const forTable = n => [...reqs.values()].filter(r => r.table === n);
const send = (res, d) => res.write('data: ' + JSON.stringify(d) + '\n\n');
function push() {
  for (const g of guests) send(g.res, forTable(g.table));
  const all = [...reqs.values()];
  for (const s of staff) send(s, all);
}
setInterval(() => {
  const now = Date.now(); let ch = false;
  for (const [id, r] of reqs) if (now - r.t > MAX_AGE) { reqs.delete(id); ch = true; }
  for (const g of guests) g.res.write(': ping\n\n');
  for (const s of staff) s.write(': ping\n\n');
  if (ch) push();
}, 25000);

function limited(ip, max, ms) {
  const now = Date.now(), a = (hits.get(ip) || []).filter(t => now - t < ms);
  a.push(now); hits.set(ip, a); return a.length > max;
}
const ipOf = req => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(c => c[0]));
const isStaff = req => same(cookies(req).staff || '', staffToken());
const body = req => new Promise(ok => {
  let d = ''; req.on('data', c => { d += c; if (d.length > 2000) req.destroy(); });
  req.on('end', () => { try { ok(JSON.parse(d || '{}')); } catch { ok({}); } });
});
const json = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
const sse = res => { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' }); res.write('retry: 2000\n\n'); };
const FILES = { '/style.css': 'style.css', '/staff': 'staff.html', '/qr': 'qr.html' };
const MIME = { '.css': 'text/css', '.html': 'text/html; charset=utf-8' };
function file(res, name) {
  fs.readFile(path.join(__dirname, 'public', name), (e, d) => {
    if (e) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(name)], 'Cache-Control': 'no-cache' }); res.end(d);
  });
}
const validTable = n => Number.isInteger(n) && n >= 1 && n <= TABLES;

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname, m = req.method;
  try {
    if (m === 'GET' && FILES[p]) return file(res, FILES[p]);
    if (m === 'GET' && p === '/') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('Table Call is running. Staff: /staff  QR codes: /qr'); }

    let t = p.match(/^\/t\/(\d+)$/);
    if (m === 'GET' && t) return validTable(+t[1]) ? file(res, 'guest.html') : (res.writeHead(404), res.end('No such table'));

    t = p.match(/^\/api\/table\/(\d+)\/(stream|request|cancel)$/);
    if (t) {
      const n = +t[1], act = t[2];
      if (!validTable(n) || !same(u.searchParams.get('k') || '', tableKey(n))) return json(res, 403, { error: 'This code is not valid. Please ask your server.' });
      if (act === 'stream' && m === 'GET') {
        sse(res); const g = { res, table: n }; guests.add(g); send(res, forTable(n));
        return req.on('close', () => guests.delete(g));
      }
      if (act === 'request' && m === 'POST') {
        if (limited('r' + ipOf(req), 12, 60000)) return json(res, 429, { error: 'Too many requests, please wait a moment.' });
        const b = await body(req), type = b.type, detail = type === 'other' ? b.detail : '';
        if (!TYPES.includes(type) || (type === 'other' && !OTHER.includes(detail))) return json(res, 400, { error: 'Bad request' });
        const id = 't' + n + '_' + type + '_' + (detail || '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
        if (reqs.has(id)) return json(res, 200, { duplicate: true });
        if (reqs.size >= 500) return json(res, 503, { error: 'Busy, please flag a server.' });
        reqs.set(id, { id, table: n, type, detail: detail || '', t: Date.now(), status: 'new' }); push();
        return json(res, 200, { ok: true });
      }
      if (act === 'cancel' && m === 'POST') {
        const r = reqs.get((await body(req)).id);
        if (r && r.table === n && r.status === 'new') { reqs.delete(r.id); push(); }
        return json(res, 200, { ok: true });
      }
    }

    if (p === '/api/staff/login' && m === 'POST') {
      if (limited('l' + ipOf(req), 8, 60000)) return json(res, 429, { error: 'Too many attempts. Wait a minute.' });
      if (!same((await body(req)).pin || '', PIN)) return json(res, 401, { error: 'Wrong PIN' });
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.setHeader('Set-Cookie', 'staff=' + staffToken() + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200' + secure);
      return json(res, 200, { ok: true });
    }
    if (p.startsWith('/api/staff/')) {
      if (!isStaff(req)) return json(res, 401, { error: 'Sign in required' });
      if (p === '/api/staff/me') return json(res, 200, { ok: true });
      if (p === '/api/staff/stream' && m === 'GET') {
        sse(res); staff.add(res); send(res, [...reqs.values()]);
        return req.on('close', () => staff.delete(res));
      }
      if (p === '/api/staff/qrlinks') {
        const base = (req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host;
        return json(res, 200, Array.from({ length: TABLES }, (_, i) => ({ table: i + 1, url: base + '/t/' + (i + 1) + '?k=' + tableKey(i + 1) })));
      }
      if (m === 'POST' && (p === '/api/staff/ack' || p === '/api/staff/done')) {
        const r = reqs.get((await body(req)).id);
        if (r) { p.endsWith('ack') ? (r.status = 'ack') : reqs.delete(r.id); push(); }
        return json(res, 200, { ok: true });
      }
    }
    res.writeHead(404); res.end('Not found');
  } catch (e) { console.error(e); if (!res.headersSent) json(res, 500, { error: 'Server error' }); }
}).listen(PORT, () => console.log('Table Call on http://localhost:' + PORT + '  (staff: /staff, QR sheet: /qr)'));
