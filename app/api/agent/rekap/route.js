import { NextResponse } from 'next/server';
import crypto from 'crypto';
import pool from '@/lib/db';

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

export async function GET(request) {
  if (!process.env.HERMES_API_KEY) {
    return NextResponse.json(
      { error: 'HERMES_API_KEY belum diset di Environment Variables server.' },
      { status: 500 }
    );
  }
  if (!verifyApiKey(request)) {
    return NextResponse.json({ error: 'API Key tidak valid atau tidak ditemukan.' }, { status: 401 });
  }

  try {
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
      `SELECT DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal, keterangan, nominal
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

    const [produkList] = await pool.query(
      `SELECT p.id, p.nama_produk, p.harga_jual, COALESCE(v.total_hpp, 0) AS hpp
       FROM produk p
       LEFT JOIN v_analisis_hpp_produk v ON v.produk_id = p.id
       ORDER BY p.nama_produk ASC`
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
        tanggal: e.tanggal,
        keterangan: e.keterangan,
        nominal: Number(e.nominal || 0),
      })),
      daftar_produk: produkList.map((p) => ({
        id: p.id,
        nama_produk: p.nama_produk,
        harga_jual: Number(p.harga_jual || 0),
        hpp: Number(p.hpp || 0),
      })),
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
