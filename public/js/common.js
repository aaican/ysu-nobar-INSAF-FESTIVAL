// Fungsi bersama untuk semua halaman.
const App = (() => {
  async function api(path, options = {}) {
    const opts = { credentials: 'same-origin', ...options, headers: { ...(options.headers || {}) } };
    if (opts.body && typeof opts.body !== 'string') {
      opts.body = JSON.stringify(opts.body);
      opts.headers['Content-Type'] = 'application/json';
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch {
      throw Object.assign(new Error('Tidak dapat terhubung ke server. Periksa koneksi Anda.'), { status: 0 });
    }
    let data = {};
    try { data = await res.json(); } catch { /* bukan JSON */ }
    if (!res.ok) throw Object.assign(new Error(data.error || 'Terjadi kesalahan.'), { status: res.status, data });
    return data;
  }

  const rupiah = n => 'Rp ' + Number(n || 0).toLocaleString('id-ID');

  function formatWa(n) {
    // 6281234567890 -> 0812-3456-7890
    const local = String(n).replace(/^62/, '0');
    return local.replace(/(\d{4})(\d{4})(\d+)/, '$1-$2-$3');
  }

  function formatDate(iso) {
    return new Date(iso).toLocaleString('id-ID', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  }

  let toastTimer;
  function toast(message, ms = 4000) {
    let el = document.querySelector('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      el.setAttribute('role', 'status');
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  /**
   * Gambar denah kursi sesuai gambar denah studio.
   * layout: { columns, rows: [{row, seats:[..]}] }
   * opts: { booked:Set, selected:Set, onClick(seatId), titleFor(seatId) }
   */
  function renderSeatMap(container, layout, opts = {}) {
    const booked = opts.booked || new Set();
    const selected = opts.selected || new Set();
    const grid = el('div', { class: 'seatmap', role: 'grid', 'aria-label': 'Denah kursi' });

    // Baris penanda pintu IN/OUT di kiri atas
    grid.append(el('div'), el('div', { class: 'inout' }, 'IN/OUT'));
    for (let i = 0; i < layout.columns - 1; i++) grid.append(el('div'));
    grid.append(el('div'));

    for (const { row, seats } of layout.rows) {
      grid.append(el('div', { class: 'rowlabel' }, row));
      const present = new Set(seats);
      for (let col = 1; col <= layout.columns; col++) {
        if (!present.has(col)) { grid.append(el('div', { class: 'seat-gap' })); continue; }
        const id = row + col;
        const isTaken = booked.has(id);
        const isSel = selected.has(id);
        const btn = el('button', {
          type: 'button',
          class: 'seat' + (isTaken ? ' taken' : '') + (isSel ? ' selected' : '') + (opts.classFor ? ' ' + (opts.classFor(id) || '') : ''),
          'data-seat': id,
          disabled: isTaken && !opts.allowTakenClick,
          'aria-pressed': isSel ? 'true' : 'false',
          'aria-label': `Kursi ${id}${isTaken ? ' (sudah dipesan)' : ''}`,
          title: opts.titleFor ? opts.titleFor(id) : (isTaken ? `${id} – sudah dipesan` : id)
        }, String(col));
        if (opts.onClick) btn.addEventListener('click', () => opts.onClick(id, btn));
        grid.append(btn);
      }
      grid.append(el('div', { class: 'rowlabel' }, row));
    }

    // Baris paling belakang: area pintu (kotak cokelat pada denah)
    grid.append(el('div', { class: 'rowlabel' }, ''));
    for (let col = 1; col <= layout.columns; col++) {
      grid.append(el('div', { class: col === layout.columns ? 'door' : 'seat-gap', title: col === layout.columns ? 'Pintu' : null }));
    }
    grid.append(el('div', { class: 'rowlabel' }, ''));

    container.replaceChildren(grid);
  }

  function navScroll() {
    const nav = document.querySelector('.nav');
    if (!nav) return;
    const update = () => nav.classList.toggle('solid', window.scrollY > 40);
    window.addEventListener('scroll', update, { passive: true });
    update();
  }

  // Penyimpanan sesi pemesanan di browser
  const session = {
    get: () => { try { return JSON.parse(sessionStorage.getItem('tsg_reg') || 'null'); } catch { return null; } },
    set: v => sessionStorage.setItem('tsg_reg', JSON.stringify(v)),
    clear: () => sessionStorage.removeItem('tsg_reg')
  };

  return { api, rupiah, formatWa, formatDate, toast, el, renderSeatMap, navScroll, session };
})();
