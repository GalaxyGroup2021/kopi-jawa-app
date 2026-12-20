import { NextResponse } from 'next/server';
import crypto from 'crypto';
import pool from '@/lib/db';
import { computeLiveStock } from '@/lib/stock';

function verifyApiKey(request) {
  const expected = process.env.HERMES_API_KEY;
  if (!expected) return false;

  const auth = request.headers.get('authorization') || '';
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const headerKey = request.headers.get('x-api-key') || '';
  const provided = bearer || headerKey;
  if (!provided || provided.length !== expected.length) return false;

  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

function checkAuth(request) {
  if (!process.env.HERMES_API_KEY) {
    return NextResponse.json(
      { error: 'HERMES_API_KEY belum diset di Environment Variables server.' },
      { status: 500 }
    );
  }
  if (!verifyApiKey(request)) {
    return NextResponse.json({ error: 'API Key tidak valid atau tidak ditemukan.' }, { status: 401 });
  }
  return null;
}

function isValidDate(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(str || ''));
}

function getWibShiftToday() {
  const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
  if (wib.getUTCHours() < 6) wib.setUTCDate(wib.getUTCDate() - 1);
  return wib.toISOString().slice(0, 10);
}

function shiftDate(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function ensureTables(conn = pool) {
  await conn.query(`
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
  await conn.query(`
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
}

async function getProdukWithHpp(conn = pool) {
  const [rows] = await conn.query(
    `SELECT p.id, p.nama_produk, p.harga_jual, COALESCE(v.total_hpp, 0) AS hpp
     FROM produk p
     LEFT JOIN v_analisis_hpp_produk v ON v.produk_id = p.id
     ORDER BY p.nama_produk ASC`
  );
  return rows.map((r) => ({
    id: Number(r.id),
    nama_produk: r.nama_produk,
    harga_jual: Number(r.harga_jual || 0),
    hpp: Number(r.hpp || 0),
  }));
}

function resolveProduct(item, byId, byName) {
  if (item.produk_id && byId.has(Number(item.produk_id))) {
    return byId.get(Number(item.produk_id));
  }
  const nameKey = String(item.nama_produk || item.nama || '').trim().toLowerCase();
  if (nameKey && byName.has(nameKey)) {
    return byName.get(nameKey);
  }
  return null;
}

export async function GET(request) {
  const authError = checkAuth(request);
  if (authError) return authError;

  try {
    await ensureTables();
    const { searchParams } = new URL(request.url);
    const today = getWibShiftToday();
    const rawDays = Number(searchParams.get('days') || 7);
    const days = Math.max(1, Math.min(90, Math.floor(Number.isFinite(rawDays) ? rawDays : 7)));

    const paramStart = searchParams.get('start');
    const paramEnd = searchParams.get('end');
    const end = isValidDate(paramEnd) ? paramEnd : today;
    const start = isValidDate(paramStart) ? paramStart : shiftDate(end, -(days - 1));

    const [opsRows] = await pool.query(
      'SELECT COALESCE(SUM(biaya_bulanan), 0) AS total_ops_bulanan FROM biaya_operasional'
    );
    const opsBulanan = Number(opsRows[0]?.total_ops_bulanan || 0);
    const opsHarian = opsBulanan / 30;

    const [dailySales] = await pool.query(
      `SELECT DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal,
              SUM(qty) AS total_qty,
              SUM(qty * harga_jual) AS omzet,
              SUM(qty * hpp_satuan) AS total_hpp
       FROM penjualan_harian
       WHERE tanggal BETWEEN ? AND ?
       GROUP BY tanggal
       ORDER BY tanggal ASC`,
      [start, end]
    );

    const [dailyExp] = await pool.query(
      `SELECT DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal,
              SUM(nominal) AS total_pengeluaran
       FROM pengeluaran_harian
       WHERE tanggal BETWEEN ? AND ?
       GROUP BY tanggal
       ORDER BY tanggal ASC`,
      [start, end]
    );

    const [expItems] = await pool.query(
      `SELECT id, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal, keterangan, nominal
       FROM pengeluaran_harian
       WHERE tanggal BETWEEN ? AND ?
       ORDER BY tanggal ASC, id ASC`,
      [start, end]
    );

    const [perMenu] = await pool.query(
      `SELECT produk_id, MAX(nama_produk) AS nama_produk,
              SUM(qty) AS total_qty,
              SUM(qty * harga_jual) AS omzet,
              SUM(qty * hpp_satuan) AS total_hpp,
              SUM(qty * (harga_jual - hpp_satuan)) AS laba_kotor
       FROM penjualan_harian
       WHERE tanggal BETWEEN ? AND ?
       GROUP BY produk_id
       ORDER BY total_qty DESC, omzet DESC`,
      [start, end]
    );

    const produkList = await getProdukWithHpp();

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

    const harian = [...dayMap.values()]
      .sort((a, b) => a.tanggal.localeCompare(b.tanggal))
      .map((d) => ({
        ...d,
        ops_harian: Math.round(opsHarian * 100) / 100,
        margin_bersih: Math.round((d.omzet - d.total_hpp - d.pengeluaran_harian - opsHarian) * 100) / 100,
      }));

    const totalOmzet = harian.reduce((s, d) => s + d.omzet, 0);
    const totalHpp = harian.reduce((s, d) => s + d.total_hpp, 0);
    const totalPengeluaranHarian = harian.reduce((s, d) => s + d.pengeluaran_harian, 0);
    const totalQty = harian.reduce((s, d) => s + d.total_qty, 0);
    const totalOpsPeriode = harian.length * opsHarian;
    const marginBersih = totalOmzet - totalHpp - totalPengeluaranHarian - totalOpsPeriode;
    const liveStock = await computeLiveStock(pool, end).catch(() => null);

    return NextResponse.json({
      periode: { start, end, days_requested: days },
      ringkasan: {
        total_hari_tercatat: harian.length,
        total_item_terjual: totalQty,
        total_omzet: Math.round(totalOmzet * 100) / 100,
        total_hpp: Math.round(totalHpp * 100) / 100,
        total_pengeluaran_harian: Math.round(totalPengeluaranHarian * 100) / 100,
        ops_bulanan: Math.round(opsBulanan * 100) / 100,
        ops_harian: Math.round(opsHarian * 100) / 100,
        total_ops_periode: Math.round(totalOpsPeriode * 100) / 100,
        margin_bersih: Math.round(marginBersih * 100) / 100,
        rata_omzet_per_hari: harian.length ? Math.round((totalOmzet / harian.length) * 100) / 100 : 0,
      },
      harian,
      per_menu: perMenu.map((m) => ({
        produk_id: m.produk_id,
        nama_produk: m.nama_produk,
        total_qty: Number(m.total_qty || 0),
        omzet: Number(m.omzet || 0),
        total_hpp: Number(m.total_hpp || 0),
        laba_kotor: Number(m.laba_kotor || 0),
      })),
      pengeluaran_harian: expItems.map((e) => ({
        id: e.id,
        tanggal: e.tanggal,
        keterangan: e.keterangan,
        nominal: Number(e.nominal || 0),
      })),
      daftar_produk: produkList,
      stok_bahan_baku: liveStock
        ? {
            opname_terakhir: liveStock.lastSession ? liveStock.lastSession.tanggal_opname : null,
            as_of: liveStock.asOf,
            items: liveStock.items,
          }
        : null,
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  const authError = checkAuth(request);
  if (authError) return authError;

  const connection = await pool.getConnection();
  try {
    await ensureTables(connection);
    const body = await request.json();
    const action = String(body.action || 'ADD_SALES').toUpperCase();
    const tanggal = isValidDate(body.tanggal) ? body.tanggal : getWibShiftToday();

    if (action === 'ADD_SALES' || action === 'SAVE_DAY') {
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (rawItems.length === 0) {
        return NextResponse.json({ error: 'Daftar items tidak boleh kosong.' }, { status: 400 });
      }

      const produkList = await getProdukWithHpp(connection);
      const byId = new Map(produkList.map((p) => [p.id, p]));
      const byName = new Map(produkList.map((p) => [p.nama_produk.trim().toLowerCase(), p]));

      const qtyMap = new Map();
      const unmatched = [];
      for (const it of rawItems) {
        const qty = Math.max(0, Math.min(100000, Math.floor(Number(it.qty) || 0)));
        if (qty <= 0) continue;
        const p = resolveProduct(it, byId, byName);
        if (!p) {
          unmatched.push(it.nama_produk || it.nama || it.produk_id);
          continue;
        }
        qtyMap.set(p.id, (qtyMap.get(p.id) || 0) + qty);
      }

      if (qtyMap.size === 0) {
        return NextResponse.json(
          { error: 'Tidak ada menu yang cocok dengan daftar produk.', unmatched },
          { status: 400 }
        );
      }

      await connection.beginTransaction();

      if (action === 'SAVE_DAY') {
        const [existing] = await connection.query(
          'SELECT produk_id, harga_jual, hpp_satuan FROM penjualan_harian WHERE tanggal = ?',
          [tanggal]
        );
        const snapshot = new Map(existing.map((e) => [Number(e.produk_id), e]));
        await connection.query('DELETE FROM penjualan_harian WHERE tanggal = ?', [tanggal]);

        for (const [pid, qty] of qtyMap) {
          const p = byId.get(pid);
          const old = snapshot.get(pid);
          await connection.query(
            `INSERT INTO penjualan_harian (tanggal, produk_id, nama_produk, qty, harga_jual, hpp_satuan, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              tanggal,
              pid,
              p.nama_produk,
              qty,
              old ? Number(old.harga_jual) : p.harga_jual,
              old ? Number(old.hpp_satuan) : p.hpp,
              'hermes-agent',
            ]
          );
        }
      } else {
        for (const [pid, qty] of qtyMap) {
          const p = byId.get(pid);
          await connection.query(
            `INSERT INTO penjualan_harian (tanggal, produk_id, nama_produk, qty, harga_jual, hpp_satuan, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               qty = qty + VALUES(qty),
               nama_produk = VALUES(nama_produk)`,
            [tanggal, pid, p.nama_produk, qty, p.harga_jual, p.hpp, 'hermes-agent']
          );
        }
      }

      await connection.commit();
      return NextResponse.json({
        success: true,
        action,
        tanggal,
        saved: [...qtyMap.entries()].map(([pid, qty]) => ({
          produk_id: pid,
          nama_produk: byId.get(pid).nama_produk,
          qty,
        })),
        unmatched,
      });
    }

    if (action === 'UPDATE_ITEM_QTY') {
      const produkList = await getProdukWithHpp(connection);
      const byId = new Map(produkList.map((p) => [p.id, p]));
      const byName = new Map(produkList.map((p) => [p.nama_produk.trim().toLowerCase(), p]));
      const p = resolveProduct(body, byId, byName);
      if (!p) {
        return NextResponse.json({ error: 'Menu tidak ditemukan.' }, { status: 404 });
      }
      const qty = Math.max(0, Math.min(100000, Math.floor(Number(body.qty) || 0)));
      if (qty <= 0) {
        await connection.query(
          'DELETE FROM penjualan_harian WHERE tanggal = ? AND produk_id = ?',
          [tanggal, p.id]
        );
      } else {
        await connection.query(
          `INSERT INTO penjualan_harian (tanggal, produk_id, nama_produk, qty, harga_jual, hpp_satuan, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE qty = VALUES(qty), nama_produk = VALUES(nama_produk)`,
          [tanggal, p.id, p.nama_produk, qty, p.harga_jual, p.hpp, 'hermes-agent']
        );
      }
      return NextResponse.json({ success: true, tanggal, produk_id: p.id, nama_produk: p.nama_produk, qty });
    }

    if (action === 'ADD_EXPENSE') {
      const keterangan = String(body.keterangan || '').trim().slice(0, 150);
      const nominal = Math.max(0, Number(body.nominal) || 0);
      if (!keterangan || nominal <= 0) {
        return NextResponse.json({ error: 'Keterangan dan nominal pengeluaran wajib diisi.' }, { status: 400 });
      }
      const [res] = await connection.query(
        'INSERT INTO pengeluaran_harian (tanggal, keterangan, nominal, created_by) VALUES (?, ?, ?, ?)',
        [tanggal, keterangan, nominal, 'hermes-agent']
      );
      return NextResponse.json({ success: true, id: res.insertId, tanggal, keterangan, nominal });
    }

    if (action === 'DELETE_EXPENSE') {
      const id = Number(body.id);
      if (!id) return NextResponse.json({ error: 'ID pengeluaran tidak valid.' }, { status: 400 });
      await connection.query('DELETE FROM pengeluaran_harian WHERE id = ?', [id]);
      return NextResponse.json({ success: true, id });
    }

    if (action === 'DELETE_DAY') {
      await connection.query('DELETE FROM penjualan_harian WHERE tanggal = ?', [tanggal]);
      return NextResponse.json({ success: true, tanggal });
    }

    return NextResponse.json({ error: 'Action tidak dikenali.' }, { status: 400 });
  } catch (error) {
    try {
      await connection.rollback();
    } catch {}
    return NextResponse.json({ error: error.message }, { status: 500 });
  } finally {
    connection.release();
  }
}
