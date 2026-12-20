import pool from '@/lib/db';

let tablesReady = false;

export async function ensureStockTables(conn = pool) {
  if (tablesReady) return;
  await conn.query(`
    CREATE TABLE IF NOT EXISTS stock_opname_sessions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      tanggal_opname DATE NOT NULL,
      catatan VARCHAR(255) DEFAULT '',
      created_by VARCHAR(50) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_tgl_opname (tanggal_opname, id)
    )
  `);
  await conn.query(`
    CREATE TABLE IF NOT EXISTS stock_opname_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      session_id INT NOT NULL,
      bahan_baku_id VARCHAR(20) NOT NULL,
      nama_bahan VARCHAR(100) NOT NULL,
      satuan VARCHAR(20) NOT NULL,
      stok_awal DECIMAL(12,2) NOT NULL DEFAULT 0,
      stok_masuk DECIMAL(12,2) NOT NULL DEFAULT 0,
      pemakaian_resep DECIMAL(12,2) NOT NULL DEFAULT 0,
      estimasi_sistem DECIMAL(12,2) NOT NULL DEFAULT 0,
      stok_fisik DECIMAL(12,2) NOT NULL DEFAULT 0,
      selisih DECIMAL(12,2) NOT NULL DEFAULT 0,
      INDEX idx_session (session_id),
      INDEX idx_bahan (bahan_baku_id)
    )
  `);
  await conn.query(`
    CREATE TABLE IF NOT EXISTS stok_masuk (
      id INT AUTO_INCREMENT PRIMARY KEY,
      tanggal DATE NOT NULL,
      bahan_baku_id VARCHAR(20) NOT NULL,
      nama_bahan VARCHAR(100) NOT NULL,
      jumlah DECIMAL(12,2) NOT NULL DEFAULT 0,
      satuan VARCHAR(20) NOT NULL,
      keterangan VARCHAR(200) DEFAULT '',
      created_by VARCHAR(50) DEFAULT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_tgl_masuk (tanggal)
    )
  `);
  tablesReady = true;
}

export function isValidDate(str) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(str || ''));
}

export function todayWib() {
  const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
  if (wib.getUTCHours() < 6) wib.setUTCDate(wib.getUTCDate() - 1);
  return wib.toISOString().slice(0, 10);
}

function convertUnit(amount, fromUnit, toUnit) {
  const val = Number(amount || 0);
  const f = String(fromUnit || '').trim().toLowerCase();
  const t = String(toUnit || '').trim().toLowerCase();
  if (!f || !t || f === t) return val;
  if (f === 'kg' && (t === 'gr' || t === 'gram' || t === 'g')) return val * 1000;
  if ((f === 'gr' || f === 'gram' || f === 'g') && t === 'kg') return val / 1000;
  if ((f === 'l' || f === 'liter') && t === 'ml') return val * 1000;
  if (f === 'ml' && (t === 'l' || t === 'liter')) return val / 1000;
  return val;
}

/**
 * Hitung posisi stok live semua bahan baku per tanggal `asOf`:
 * Estimasi Sisa = Stok Awal (opname terakhir) + Stok Masuk - Pemakaian Resep (penjualan_harian x resep_detail)
 * Catatan: stok boleh minus jika pemakaian melebihi stok awal + masuk.
 */
export async function computeLiveStock(conn = pool, asOf = todayWib()) {
  await ensureStockTables(conn);

  const [bahanList] = await conn.query(
    'SELECT id, nama_bahan, ukuran_kemasan, satuan, harga_per_unit FROM bahan_baku ORDER BY nama_bahan ASC'
  );

  const [sessionRows] = await conn.query(
    `SELECT id, DATE_FORMAT(tanggal_opname, '%Y-%m-%d') AS tanggal_opname, catatan, created_by, created_at
     FROM stock_opname_sessions
     WHERE tanggal_opname <= ?
     ORDER BY tanggal_opname DESC, id DESC
     LIMIT 1`,
    [asOf]
  );
  const lastSession = sessionRows[0] || null;

  // Jika belum ada sesi Stock Opname pembukaan sama sekali, jangan tarik pemakaian minggu pertama!
  if (!lastSession) {
    return {
      lastSession: null,
      sinceDate: null,
      asOf,
      items: bahanList.map((b) => ({
        bahan_baku_id: b.id,
        nama_bahan: b.nama_bahan.trim(),
        ukuran_kemasan: Number(b.ukuran_kemasan || 0),
        satuan: b.satuan,
        harga_per_unit: Number(b.harga_per_unit || 0),
        stok_awal: 0,
        stok_masuk: 0,
        pemakaian_resep: 0,
        estimasi_sisa: 0,
      })),
    };
  }

  const sinceDate = lastSession.tanggal_opname;

  const awalMap = new Map();
  if (lastSession) {
    const [lastItems] = await conn.query(
      'SELECT bahan_baku_id, stok_fisik FROM stock_opname_items WHERE session_id = ?',
      [lastSession.id]
    );
    for (const it of lastItems) {
      awalMap.set(it.bahan_baku_id, Number(it.stok_fisik || 0));
    }
  }

  const [masukRows] = await conn.query(
    `SELECT bahan_baku_id, SUM(jumlah) AS total_masuk
     FROM stok_masuk
     WHERE tanggal > ? AND tanggal <= ?
     GROUP BY bahan_baku_id`,
    [sinceDate, asOf]
  );
  const masukMap = new Map(masukRows.map((r) => [r.bahan_baku_id, Number(r.total_masuk || 0)]));

  const [usageRows] = await conn.query(
    `SELECT rd.bahan_baku_id, rd.satuan_pemakaian,
            SUM(ph.qty * rd.jumlah_pemakaian) AS total_pakai
     FROM penjualan_harian ph
     JOIN resep_detail rd ON rd.produk_id = ph.produk_id
     WHERE ph.tanggal > ? AND ph.tanggal <= ?
     GROUP BY rd.bahan_baku_id, rd.satuan_pemakaian`,
    [sinceDate, asOf]
  ).catch(() => [[]]);

  const bahanUnitMap = new Map(bahanList.map((b) => [b.id, b.satuan]));
  const pakaiMap = new Map();
  for (const u of usageRows) {
    const targetUnit = bahanUnitMap.get(u.bahan_baku_id) || u.satuan_pemakaian;
    const converted = convertUnit(u.total_pakai, u.satuan_pemakaian, targetUnit);
    pakaiMap.set(u.bahan_baku_id, (pakaiMap.get(u.bahan_baku_id) || 0) + converted);
  }

  const items = bahanList.map((b) => {
    const stokAwal = awalMap.get(b.id) ?? 0;
    const stokMasuk = masukMap.get(b.id) ?? 0;
    const pemakaian = Math.round((pakaiMap.get(b.id) ?? 0) * 100) / 100;
    const estimasiSisa = Math.round((stokAwal + stokMasuk - pemakaian) * 100) / 100;
    return {
      bahan_baku_id: b.id,
      nama_bahan: b.nama_bahan.trim(),
      ukuran_kemasan: Number(b.ukuran_kemasan || 0),
      satuan: b.satuan,
      harga_per_unit: Number(b.harga_per_unit || 0),
      stok_awal: stokAwal,
      stok_masuk: stokMasuk,
      pemakaian_resep: pemakaian,
      estimasi_sisa: estimasiSisa,
    };
  });

  return { lastSession, sinceDate, asOf, items };
}
