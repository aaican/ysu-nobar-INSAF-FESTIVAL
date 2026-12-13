// Uji API dasar: node --test test/
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.ADMIN_USERNAME = 'admin-test';
process.env.ADMIN_PASSWORD = 'rahasia-test';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tsg-'));
const { server, normalizeWhatsapp } = require('../server');
let base;

before(() => new Promise(r => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(() => new Promise(r => server.close(r)));

async function call(method, p, body, headers = {}) {
  const res = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null), headers: res.headers };
}

test('normalisasi nomor WhatsApp', () => {
  assert.strictEqual(normalizeWhatsapp('0812-3456-7890'), '6281234567890');
  assert.strictEqual(normalizeWhatsapp('+62 812 3456 7890'), '6281234567890');
  assert.strictEqual(normalizeWhatsapp('12345'), null);
});

test('denah berisi 138 kursi', async () => {
  const { data } = await call('GET', '/api/event');
  assert.strictEqual(data.totalSeats, 138);
});

test('registrasi wajib nama & WhatsApp valid', async () => {
  assert.strictEqual((await call('POST', '/api/register', { name: '', whatsapp: '0812345678' })).status, 400);
  assert.strictEqual((await call('POST', '/api/register', { name: 'Budi', whatsapp: 'abc' })).status, 400);
});

test('kursi yang sudah dipesan tidak bisa dipesan lagi', async () => {
  const a = await call('POST', '/api/register', { name: 'Ahmad', whatsapp: '081234567890' });
  const b = await call('POST', '/api/register', { name: 'Siti', whatsapp: '081298765432' });
  assert.strictEqual(a.status, 201);

  const okA = await call('POST', '/api/bookings', { token: a.data.token, seats: ['A1', 'A2'] });
  assert.strictEqual(okA.status, 201);
  assert.strictEqual(okA.data.booking.total, 200000);

  const failB = await call('POST', '/api/bookings', { token: b.data.token, seats: ['A2', 'A3'] });
  assert.strictEqual(failB.status, 409);
  assert.deepStrictEqual(failB.data.conflict, ['A2']);

  const seats = await call('GET', '/api/seats');
  assert.ok(seats.data.booked.includes('A1') && seats.data.booked.includes('A2'));

  // token sekali pakai
  assert.strictEqual((await call('POST', '/api/bookings', { token: a.data.token, seats: ['B5'] })).status, 401);
  // kursi tidak ada di denah
  assert.strictEqual((await call('POST', '/api/bookings', { token: b.data.token, seats: ['J1'] })).status, 400);

  const view = await call('GET', `/api/booking?code=${okA.data.booking.code}&key=${okA.data.viewKey}`);
  assert.strictEqual(view.status, 200);
  assert.strictEqual((await call('GET', `/api/booking?code=${okA.data.booking.code}&key=salah`)).status, 404);
});

test('dashboard admin hanya untuk admin', async () => {
  assert.strictEqual((await call('GET', '/api/admin/bookings')).status, 401);
  assert.strictEqual((await call('POST', '/api/admin/login', { username: 'admin-test', password: 'salah' })).status, 401);

  const login = await call('POST', '/api/admin/login', { username: 'admin-test', password: 'rahasia-test' });
  assert.strictEqual(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const list = await call('GET', '/api/admin/bookings', null, { Cookie: cookie });
  assert.strictEqual(list.status, 200);
  assert.strictEqual(list.data.bookings.length, 1);
  assert.strictEqual(list.data.summary.seatsBooked, 2);

  // membatalkan pesanan membebaskan kursi
  const id = list.data.bookings[0].id;
  assert.strictEqual((await call('POST', '/api/admin/booking-status', { id, status: 'dibatalkan' }, { Cookie: cookie })).status, 200);
  const seats = await call('GET', '/api/seats');
  assert.ok(!seats.data.booked.includes('A1'));
});
