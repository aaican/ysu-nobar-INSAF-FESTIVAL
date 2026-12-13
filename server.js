// Server aplikasi pemesanan tiket Nobar Amal "The Sun Gazer".
// Tanpa dependensi eksternal: cukup jalankan `node server.js`.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Muat variabel dari file .env (bila ada) tanpa dependensi tambahan.
(function loadEnvFile() {
  try {
    const text = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
      if (!m || line.trim().startsWith('#')) continue;
      const value = m[2].replace(/^(['"])(.*)\1$/, '$2');
      if (process.env[m[1]] === undefined) process.env[m[1]] = value;
    }
  } catch { /* .env opsional */ }
})();

const EVENT = require('./event.config');
const { ROWS, COLUMNS, seatsInRow, SEAT_SET } = require('./seatmap');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// Kredensial admin diambil dari environment / file .env (lihat .env.example).
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';

const REGISTRATION_TTL_MS = 30 * 60 * 1000; // 30 menit untuk memilih kursi
const ADMIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 jam
const MAX_BODY_BYTES = 10 * 1024;

const STATUSES = ['menunggu_pembayaran', 'lunas', 'dibatalkan'];

// ---------------------------------------------------------------------------
// Penyimpanan data (file JSON, ditulis secara atomik)
// ---------------------------------------------------------------------------
function loadDb() {
  try {
    const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    db.bookings = db.bookings || [];
    db.registrations = db.registrations || {};
    return db;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Gagal membaca database:', err.message);
      process.exit(1);
    }
    return { bookings: [], registrations: {} };
  }
}

const db = loadDb();

function saveDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function pruneRegistrations() {
  const now = Date.now();
  let changed = false;
  for (const [token, reg] of Object.entries(db.registrations)) {
    if (reg.expiresAt < now || reg.usedAt) {
      delete db.registrations[token];
      changed = true;
    }
  }
  return changed;
}

function bookedSeats() {
  const taken = new Set();
  for (const b of db.bookings) {
    if (b.status !== 'dibatalkan') b.seats.forEach(s => taken.add(s));
  }
  return taken;
}

// ---------------------------------------------------------------------------
// Utilitas
// ---------------------------------------------------------------------------
function normalizeWhatsapp(input) {
  const digits = String(input || '').replace(/[\s\-().]/g, '');
  let n = digits.replace(/^\+/, '');
  if (n.startsWith('0')) n = '62' + n.slice(1);
  else if (n.startsWith('8')) n = '62' + n;
  if (!/^628\d{7,12}$/.test(n)) return null;
  return n;
}

function cleanName(input) {
  const name = String(input || '').replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 80) return null;
  if (/[<>]/.test(name)) return null;
  return name;
}

function newBookingCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    const bytes = crypto.randomBytes(6);
    code = 'TSG-' + Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
  } while (db.bookings.some(b => b.code === code));
  return code;
}

function seatSortKey(seat) {
  return ROWS.indexOf(seat[0]) * 100 + Number(seat.slice(1));
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Data terlalu besar'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Format data tidak valid'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function publicBooking(b) {
  return {
    code: b.code,
    name: b.name,
    whatsapp: b.whatsapp,
    seats: b.seats,
    total: b.total,
    status: b.status,
    createdAt: b.createdAt
  };
}

// ---------------------------------------------------------------------------
// Sesi admin (disimpan di memori) & pembatasan percobaan login
// ---------------------------------------------------------------------------
const adminSessions = new Map();
const loginAttempts = new Map();

function getAdminSession(req) {
  const token = parseCookies(req).admin_session;
  if (!token) return null;
  const s = adminSessions.get(token);
  if (!s) return null;
  if (s.expiresAt < Date.now()) {
    adminSessions.delete(token);
    return null;
  }
  return { token, ...s };
}

function tooManyAttempts(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || rec.resetAt < now) return false;
  return rec.count >= 10;
}

function recordFailedLogin(ip) {
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || rec.resetAt < now) loginAttempts.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
  else rec.count++;
}

// ---------------------------------------------------------------------------
// Handler API
// ---------------------------------------------------------------------------
const api = {
  'GET /api/event': (req, res) => {
    sendJson(res, 200, {
      event: EVENT,
      layout: { columns: COLUMNS, rows: ROWS.map(r => ({ row: r, seats: seatsInRow(r) })) },
      totalSeats: SEAT_SET.size
    });
  },

  'GET /api/seats': (req, res) => {
    const booked = [...bookedSeats()].sort((a, b) => seatSortKey(a) - seatSortKey(b));
    sendJson(res, 200, { booked, available: SEAT_SET.size - booked.length, total: SEAT_SET.size });
  },

  'POST /api/register': async (req, res) => {
    const body = await readJsonBody(req);
    const name = cleanName(body.name);
    const whatsapp = normalizeWhatsapp(body.whatsapp);
    if (!name) return sendJson(res, 400, { error: 'Nama wajib diisi (2–80 karakter).' });
    if (!whatsapp) return sendJson(res, 400, { error: 'Nomor WhatsApp tidak valid. Contoh: 0812xxxxxxxx' });
    if (bookedSeats().size >= SEAT_SET.size) return sendJson(res, 409, { error: 'Maaf, seluruh tiket sudah habis.' });

    pruneRegistrations();
    const token = crypto.randomBytes(24).toString('hex');
    db.registrations[token] = {
      name,
      whatsapp,
      createdAt: new Date().toISOString(),
      expiresAt: Date.now() + REGISTRATION_TTL_MS
    };
    saveDb();
    sendJson(res, 201, { token, name, whatsapp, expiresInMinutes: REGISTRATION_TTL_MS / 60000 });
  },

  'GET /api/register': (req, res, url) => {
    const reg = db.registrations[url.searchParams.get('token') || ''];
    if (!reg || reg.usedAt || reg.expiresAt < Date.now()) {
      return sendJson(res, 401, { error: 'Sesi pemesanan tidak ditemukan atau sudah kedaluwarsa. Silakan isi data diri kembali.' });
    }
    sendJson(res, 200, { name: reg.name, whatsapp: reg.whatsapp, expiresAt: reg.expiresAt });
  },

  'POST /api/bookings': async (req, res) => {
    const body = await readJsonBody(req);
    const token = String(body.token || '');
    const reg = db.registrations[token];
    if (!reg || reg.usedAt || reg.expiresAt < Date.now()) {
      return sendJson(res, 401, { error: 'Sesi pemesanan tidak ditemukan atau sudah kedaluwarsa. Silakan isi data diri kembali.' });
    }

    const seats = Array.isArray(body.seats) ? [...new Set(body.seats.map(String))] : [];
    if (!seats.length) return sendJson(res, 400, { error: 'Pilih minimal 1 kursi.' });
    if (seats.length > EVENT.maxSeatsPerOrder) {
      return sendJson(res, 400, { error: `Maksimal ${EVENT.maxSeatsPerOrder} kursi per pemesanan.` });
    }
    const invalid = seats.filter(s => !SEAT_SET.has(s));
    if (invalid.length) return sendJson(res, 400, { error: 'Kursi tidak valid: ' + invalid.join(', ') });

    // Pemeriksaan & penyimpanan dilakukan tanpa jeda (synchronous),
    // sehingga satu kursi tidak mungkin dipesan oleh dua pembeli.
    const taken = bookedSeats();
    const conflict = seats.filter(s => taken.has(s));
    if (conflict.length) {
      return sendJson(res, 409, {
        error: 'Kursi berikut baru saja dipesan orang lain: ' + conflict.join(', ') + '. Silakan pilih kursi lain.',
        conflict
      });
    }

    seats.sort((a, b) => seatSortKey(a) - seatSortKey(b));
    const viewKey = crypto.randomBytes(16).toString('hex');
    const booking = {
      id: crypto.randomUUID(),
      code: newBookingCode(),
      viewKey,
      name: reg.name,
      whatsapp: reg.whatsapp,
      seats,
      pricePerSeat: EVENT.price,
      total: EVENT.price * seats.length,
      status: 'menunggu_pembayaran',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    db.bookings.push(booking);
    reg.usedAt = new Date().toISOString();
    pruneRegistrations();
    saveDb();
    sendJson(res, 201, { booking: publicBooking(booking), viewKey });
  },

  'GET /api/booking': (req, res, url) => {
    const code = url.searchParams.get('code') || '';
    const key = url.searchParams.get('key') || '';
    const b = db.bookings.find(x => x.code === code);
    if (!b || !key || !safeEqual(b.viewKey, key)) return sendJson(res, 404, { error: 'Pemesanan tidak ditemukan.' });
    sendJson(res, 200, { booking: publicBooking(b) });
  },

  // ---------------- Admin ----------------
  'POST /api/admin/login': async (req, res) => {
    const ip = req.socket.remoteAddress || 'unknown';
    if (tooManyAttempts(ip)) {
      return sendJson(res, 429, { error: 'Terlalu banyak percobaan login. Coba lagi dalam 15 menit.' });
    }
    if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
      return sendJson(res, 503, { error: 'Login admin belum dikonfigurasi (ADMIN_USERNAME / ADMIN_PASSWORD).' });
    }
    const body = await readJsonBody(req);
    const okUser = safeEqual(body.username || '', ADMIN_USERNAME);
    const okPass = safeEqual(body.password || '', ADMIN_PASSWORD);
    if (!(okUser && okPass)) {
      recordFailedLogin(ip);
      return sendJson(res, 401, { error: 'Username atau password salah.' });
    }
    loginAttempts.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    adminSessions.set(token, { username: ADMIN_USERNAME, expiresAt: Date.now() + ADMIN_SESSION_TTL_MS });
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    sendJson(res, 200, { ok: true, username: ADMIN_USERNAME }, {
      'Set-Cookie': `admin_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ADMIN_SESSION_TTL_MS / 1000}${secure}`
    });
  },

  'POST /api/admin/logout': (req, res) => {
    const s = getAdminSession(req);
    if (s) adminSessions.delete(s.token);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'admin_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  },

  'GET /api/admin/me': (req, res, url, admin) => {
    sendJson(res, 200, { username: admin.username });
  },

  'GET /api/admin/bookings': (req, res) => {
    const bookings = db.bookings
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(b => ({ id: b.id, ...publicBooking(b), updatedAt: b.updatedAt }));
    const active = db.bookings.filter(b => b.status !== 'dibatalkan');
    const paid = db.bookings.filter(b => b.status === 'lunas');
    const seatsBooked = active.reduce((n, b) => n + b.seats.length, 0);
    sendJson(res, 200, {
      bookings,
      summary: {
        totalSeats: SEAT_SET.size,
        seatsBooked,
        seatsAvailable: SEAT_SET.size - seatsBooked,
        orders: active.length,
        paidOrders: paid.length,
        expectedRevenue: active.reduce((n, b) => n + b.total, 0),
        paidRevenue: paid.reduce((n, b) => n + b.total, 0)
      }
    });
  },

  'POST /api/admin/booking-status': async (req, res) => {
    const body = await readJsonBody(req);
    const b = db.bookings.find(x => x.id === body.id);
    if (!b) return sendJson(res, 404, { error: 'Pemesanan tidak ditemukan.' });
    if (!STATUSES.includes(body.status)) return sendJson(res, 400, { error: 'Status tidak valid.' });
    if (b.status === 'dibatalkan' && body.status !== 'dibatalkan') {
      const taken = bookedSeats();
      const conflict = b.seats.filter(s => taken.has(s));
      if (conflict.length) {
        return sendJson(res, 409, { error: 'Tidak bisa diaktifkan lagi, kursi sudah dipesan orang lain: ' + conflict.join(', ') });
      }
    }
    b.status = body.status;
    b.updatedAt = new Date().toISOString();
    saveDb();
    sendJson(res, 200, { ok: true });
  },

  'GET /api/admin/export.csv': (req, res) => {
    const esc = v => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    };
    const header = ['Kode', 'Nama', 'WhatsApp', 'Kursi', 'Jumlah Kursi', 'Total (Rp)', 'Status', 'Waktu Pesan'];
    const lines = [header.map(esc).join(',')];
    db.bookings
      .slice()
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .forEach(b => {
        lines.push([b.code, b.name, b.whatsapp, b.seats.join(' '), b.seats.length, b.total, b.status, b.createdAt].map(esc).join(','));
      });
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="laporan-pemesanan-the-sun-gazer.csv"',
      'Cache-Control': 'no-store'
    });
    res.end('﻿' + lines.join('\r\n'));
  }
};

// ---------------------------------------------------------------------------
// File statis
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const PAGES = {
  '/': 'index.html',
  '/pesan': 'pesan.html',
  '/kursi': 'kursi.html',
  '/sukses': 'sukses.html',
  '/admin': 'admin.html'
};

function serveStatic(req, res, pathname) {
  const rel = PAGES[pathname] || pathname.replace(/^\/+/, '');
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Halaman tidak ditemukan');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': path.extname(file) === '.html' ? 'no-cache' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff'
    });
    res.end(data);
  });
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const key = `${req.method} ${url.pathname}`;
  try {
    if (url.pathname.startsWith('/api/')) {
      const handler = api[key];
      if (!handler) return sendJson(res, 404, { error: 'Endpoint tidak ditemukan.' });
      let admin = null;
      if (url.pathname.startsWith('/api/admin/') && !['/api/admin/login', '/api/admin/logout'].includes(url.pathname)) {
        admin = getAdminSession(req);
        if (!admin) return sendJson(res, 401, { error: 'Silakan login sebagai admin.' });
      }
      return await handler(req, res, url, admin);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      return res.end();
    }
    serveStatic(req, res, url.pathname);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) sendJson(res, status, { error: status === 500 ? 'Terjadi kesalahan server.' : err.message });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Aplikasi tiket berjalan di http://localhost:${PORT}`);
    console.log(`Dashboard admin: http://localhost:${PORT}/admin`);
    if (!ADMIN_USERNAME || !ADMIN_PASSWORD) {
      console.warn('PERINGATAN: ADMIN_USERNAME / ADMIN_PASSWORD belum diatur. Salin .env.example menjadi .env lalu isi.');
    }
  });
}

module.exports = { server, normalizeWhatsapp };
