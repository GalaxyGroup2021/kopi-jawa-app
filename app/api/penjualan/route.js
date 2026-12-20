import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifySession } from '@/app/api/auth/route';

let tableReady = false;

async function ensureTable() {
  if (tableReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS penjualan_harian (
      id INT AUTO_INCREMENT PRIMARY KEY,
      tanggal DATE NOT NULL,
      produk_id INT NOT NULL,
      nama_produk VARCHAR(100) NOT NULL,
      qty INT NOT NULL DEFAULT 0,
      harga_jual DECIMAL(12,2) NOT NULL DEFAULT 0,
      hpp_satuan DECIMAL(12,2) NOT NULL DEFAULT 0,
      created_by VARCHAR(50) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uniq_tanggal_produk (tanggal, produk_id),
      INDEX idx_tanggal (tanggal)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS pengeluaran_harian (
      id INT AUTO_INCREMENT PRIMARY KEY,
      tanggal DATE NOT NULL,
      keterangan VARCHAR(150) NOT NULL,
      nominal DECIMAL(12,2) NOT NULL DEFAULT 0,
      created_by VARCHAR(50) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_tanggal_exp (tanggal)
    )
  `);
  tableReady = true;
}

function isValidDate(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(str || ''));
}

function isValidMonth(str) {
  return /^\d{4}-\d{2}$/.test(String(str || ''));
}

// Daftar menu + harga jual & HPP terkini (dari view analisis HPP)
async function getProdukWithHpp(conn = pool) {
  const [rows] = await conn.query(
    `SELECT p.id, p.nama_produk, p.harga_jual, COALESCE(v.total_hpp, 0) AS hpp
     FROM produk p
     LEFT JOIN v_analisis_hpp_produk v ON v.produk_id = p.id
     ORDER BY p.nama_produk ASC`
  );
  return rows.map((r) => ({
    id: r.id,
    nama_produk: r.nama_produk,
    harga_jual: Number(r.harga_jual || 0),
    hpp: Number(r.hpp || 0),
  }));
}

export async function GET(request) {
  const session = verifySession(request.cookies.get('kj_session')?.value);
  if (!session) {
    return NextResponse.json({ error: 'Akses ditolak. Silakan login terlebih dahulu.' }, { status: 401 });
  }

  try {
    await ensureTable();
    const { searchParams } = new URL(request.url);
    const tanggal = searchParams.get('tanggal');
    const bulan = searchParams.get('bulan') || (isValidDate(tanggal) ? tanggal.slice(0, 7) : '');

    const produk = await getProdukWithHpp();

    const [opsRows] = await pool.query(
      'SELECT COALESCE(SUM(biaya_bulanan), 0) AS total_ops_bulanan FROM biaya_operasional'
    );
    const opsBulanan = Number(opsRows[0]?.total_ops_bulanan || 0);
    const opsHarian = opsBulanan / 30;

    let items = [];
    let pengeluaranHarian = [];
    if (isValidDate(tanggal)) {
      const [rows] = await pool.query(
        `SELECT produk_id, nama_produk, qty, harga_jual, hpp_satuan
         FROM penjualan_harian WHERE tanggal = ? ORDER BY nama_produk ASC`,
        [tanggal]
      );
      items = rows.map((r) => ({
        produk_id: r.produk_id,
        nama_produk: r.nama_produk,
        qty: Number(r.qty || 0),
        harga_jual: Number(r.harga_jual || 0),
        hpp_satuan: Number(r.hpp_satuan || 0),
      }));

      const [expRows] = await pool.query(
        `SELECT id, keterangan, nominal
         FROM pengeluaran_harian WHERE tanggal = ? ORDER BY id ASC`,
        [tanggal]
      );
      pengeluaranHarian = expRows.map((e) => ({
        id: e.id,
        keterangan: e.keterangan,
        nominal: Number(e.nominal || 0),
      }));
    }

    let rekapHarian = [];
    let menuTerlaris = [];
    if (isValidMonth(bulan)) {
      const [dailySales] = await pool.query(
        `SELECT DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal,
                SUM(qty) AS total_qty,
                SUM(qty * harga_jual) AS omzet,
                SUM(qty * hpp_satuan) AS total_hpp
         FROM penjualan_harian
         WHERE DATE_FORMAT(tanggal, '%Y-%m') = ?
         GROUP BY tanggal`,
        [bulan]
      );
      const [dailyExp] = await pool.query(
        `SELECT DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal,
                SUM(nominal) AS total_pengeluaran
         FROM pengeluaran_harian
         WHERE DATE_FORMAT(tanggal, '%Y-%m') = ?
         GROUP BY tanggal`,
        [bulan]
      );

      const dayMap = new Map();
      for (const d of dailySales) {
        dayMap.set(d.tanggal, {
          tanggal: d.tanggal,
          total_qty: Number(d.total_qty || 0),
          omzet: Number(d.omzet || 0),
          total_hpp: Number(d.total_hpp || 0),
          pengeluaran_harian: 0,
        });
      }
      for (const e of dailyExp) {
        const cur = dayMap.get(e.tanggal) || {
          tanggal: e.tanggal,
          total_qty: 0,
          omzet: 0,
          total_hpp: 0,
          pengeluaran_harian: 0,
        };
        cur.pengeluaran_harian = Number(e.total_pengeluaran || 0);
        dayMap.set(e.tanggal, cur);
      }

      rekapHarian = [...dayMap.values()]
        .sort((a, b) => a.tanggal.localeCompare(b.tanggal))
        .map((d) => ({
          ...d,
          ops_harian: opsHarian,
          laba: d.omzet - d.total_hpp - d.pengeluaran_harian - opsHarian,
        }));

      const [top] = await pool.query(
        `SELECT produk_id, MAX(nama_produk) AS nama_produk,
                SUM(qty) AS total_qty,
                SUM(qty * harga_jual) AS omzet,
                SUM(qty * (harga_jual - hpp_satuan)) AS laba
         FROM penjualan_harian
         WHERE DATE_FORMAT(tanggal, '%Y-%m') = ?
         GROUP BY produk_id
         ORDER BY total_qty DESC, omzet DESC
         LIMIT 10`,
        [bulan]
      );
      menuTerlaris = top.map((t) => ({
        produk_id: t.produk_id,
        nama_produk: t.nama_produk,
        total_qty: Number(t.total_qty || 0),
        omzet: Number(t.omzet || 0),
        laba: Number(t.laba || 0),
      }));
    }

    return NextResponse.json({
      produk,
      items,
      pengeluaranHarian,
      opsBulanan,
      opsHarian,
      rekapHarian,
      menuTerlaris,
      bulan,
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  const session = verifySession(request.cookies.get('kj_session')?.value);
  if (!session) {
    return NextResponse.json({ error: 'Sesi habis. Silakan login ulang.' }, { status: 401 });
  }
  if (session.role !== 'admin' && session.role !== 'superadmin') {
    return NextResponse.json({ error: 'Akun View-Only tidak diizinkan mengubah laporan!' }, { status: 403 });
  }

  await ensureTable();
  const connection = await pool.getConnection();
  try {
    const { action, payload } = await request.json();

    if (action === 'SAVE_DAY') {
      const tanggal = payload?.tanggal;
      if (!isValidDate(tanggal)) {
        return NextResponse.json({ error: 'Tanggal tidak valid' }, { status: 400 });
      }

      const qtyMap = new Map();
      for (const it of payload?.items || []) {
        const pid = Number(it.produk_id);
        const qty = Math.max(0, Math.min(100000, Math.floor(Number(it.qty) || 0)));
        if (pid && qty > 0) qtyMap.set(pid, qty);
      }

      await connection.beginTransaction();

      const [existing] = await connection.query(
        'SELECT produk_id, harga_jual, hpp_satuan FROM penjualan_harian WHERE tanggal = ?',
        [tanggal]
      );
      const snapshot = new Map(existing.map((e) => [Number(e.produk_id), e]));
      const produk = await getProdukWithHpp(connection);
      const produkMap = new Map(produk.map((p) => [Number(p.id), p]));

      await connection.query('DELETE FROM penjualan_harian WHERE tanggal = ?', [tanggal]);

      for (const [pid, qty] of qtyMap) {
        const p = produkMap.get(pid);
        if (!p) continue;
        const old = snapshot.get(pid);
        const harga = old ? Number(old.harga_jual) : p.harga_jual;
        const hpp = old ? Number(old.hpp_satuan) : p.hpp;
        await connection.query(
          `INSERT INTO penjualan_harian (tanggal, produk_id, nama_produk, qty, harga_jual, hpp_satuan, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [tanggal, pid, p.nama_produk, qty, harga, hpp, session.username || null]
        );
      }

      await connection.commit();
      return NextResponse.json({ success: true });
    }

    if (action === 'DELETE_DAY') {
      const tanggal = payload?.tanggal;
      if (!isValidDate(tanggal)) {
        return NextResponse.json({ error: 'Tanggal tidak valid' }, { status: 400 });
      }
      await connection.query('DELETE FROM penjualan_harian WHERE tanggal = ?', [tanggal]);
      return NextResponse.json({ success: true });
    }

    if (action === 'ADD_EXPENSE') {
      const tanggal = payload?.tanggal;
      const keterangan = String(payload?.keterangan || '').trim().slice(0, 150);
      const nominal = Math.max(0, Number(payload?.nominal) || 0);
      if (!isValidDate(tanggal)) {
        return NextResponse.json({ error: 'Tanggal tidak valid' }, { status: 400 });
      }
      if (!keterangan || nominal <= 0) {
        return NextResponse.json({ error: 'Keterangan dan nominal pengeluaran wajib diisi!' }, { status: 400 });
      }
      const [res] = await connection.query(
        'INSERT INTO pengeluaran_harian (tanggal, keterangan, nominal, created_by) VALUES (?, ?, ?, ?)',
        [tanggal, keterangan, nominal, session.username || null]
      );
      return NextResponse.json({ success: true, id: res.insertId });
    }

    if (action === 'DELETE_EXPENSE') {
      const id = Number(payload?.id);
      if (!id) {
        return NextResponse.json({ error: 'ID pengeluaran tidak valid' }, { status: 400 });
      }
      await connection.query('DELETE FROM pengeluaran_harian WHERE id = ?', [id]);
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: 'Action tidak dikenali' }, { status: 400 });
  } catch (error) {
    try {
      await connection.rollback();
    } catch {}
    return NextResponse.json({ error: error.message }, { status: 500 });
  } finally {
    connection.release();
  }
}
