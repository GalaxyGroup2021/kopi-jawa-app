import { NextResponse } from 'next/server';
import pool from '@/lib/db';
import { verifySession } from '@/app/api/auth/route';
import { ensureStockTables, computeLiveStock, isValidDate, todayWib } from '@/lib/stock';

export async function GET(request) {
  const session = verifySession(request.cookies.get('kj_session')?.value);
  if (!session) {
    return NextResponse.json({ error: 'Akses ditolak. Silakan login terlebih dahulu.' }, { status: 401 });
  }
  if (session.role !== 'superadmin') {
    return NextResponse.json({ error: 'Fitur Stock Opname hanya dapat diakses oleh Superadmin!' }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const tanggal = isValidDate(searchParams.get('tanggal')) ? searchParams.get('tanggal') : todayWib();

    const live = await computeLiveStock(pool, tanggal);

    const [riwayatMasuk] = await pool.query(
      `SELECT id, DATE_FORMAT(tanggal, '%Y-%m-%d') AS tanggal, bahan_baku_id, nama_bahan, jumlah, satuan, keterangan
       FROM stok_masuk
       ORDER BY tanggal DESC, id DESC
       LIMIT 30`
    );

    const [riwayatOpname] = await pool.query(
      `SELECT s.id, DATE_FORMAT(s.tanggal_opname, '%Y-%m-%d') AS tanggal_opname, s.catatan, s.created_by,
              COUNT(i.id) AS total_bahan,
              SUM(CASE WHEN i.selisih < 0 THEN 1 ELSE 0 END) AS item_minus,
              SUM(i.selisih * COALESCE(b.harga_per_unit, 0)) AS nilai_selisih
       FROM stock_opname_sessions s
       LEFT JOIN stock_opname_items i ON i.session_id = s.id
       LEFT JOIN bahan_baku b ON b.id = i.bahan_baku_id
       GROUP BY s.id
       ORDER BY s.tanggal_opname DESC, s.id DESC
       LIMIT 15`
    );

    return NextResponse.json({
      ...live,
      riwayatMasuk: riwayatMasuk.map((m) => ({
        ...m,
        jumlah: Number(m.jumlah || 0),
      })),
      riwayatOpname: riwayatOpname.map((o) => ({
        ...o,
        total_bahan: Number(o.total_bahan || 0),
        item_minus: Number(o.item_minus || 0),
        nilai_selisih: Math.round(Number(o.nilai_selisih || 0)),
      })),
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
  if (session.role !== 'superadmin') {
    return NextResponse.json({ error: 'Hanya Superadmin yang diizinkan mengelola Stock Opname!' }, { status: 403 });
  }

  const connection = await pool.getConnection();
  try {
    await ensureStockTables(connection);
    const { action, payload } = await request.json();

    if (action === 'ADD_STOK_MASUK') {
      const tanggal = isValidDate(payload?.tanggal) ? payload.tanggal : todayWib();
      const bahanId = String(payload?.bahan_baku_id || '').trim();
      const jumlah = Number(payload?.jumlah || 0);
      const keterangan = String(payload?.keterangan || '').trim().slice(0, 200);

      if (!bahanId || !Number.isFinite(jumlah) || jumlah <= 0) {
        return NextResponse.json({ error: 'Pilih bahan baku dan isi jumlah masuk (> 0).' }, { status: 400 });
      }

      const [rows] = await connection.query(
        'SELECT id, nama_bahan, satuan FROM bahan_baku WHERE id = ?',
        [bahanId]
      );
      if (rows.length === 0) {
        return NextResponse.json({ error: 'Bahan baku tidak ditemukan.' }, { status: 404 });
      }
      const bb = rows[0];

      const [res] = await connection.query(
        `INSERT INTO stok_masuk (tanggal, bahan_baku_id, nama_bahan, jumlah, satuan, keterangan, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [tanggal, bb.id, bb.nama_bahan.trim(), jumlah, bb.satuan, keterangan, session.username || null]
      );

      return NextResponse.json({ success: true, id: res.insertId });
    }

    if (action === 'DELETE_STOK_MASUK') {
      const id = Number(payload?.id);
      if (!id) return NextResponse.json({ error: 'ID stok masuk tidak valid.' }, { status: 400 });
      await connection.query('DELETE FROM stok_masuk WHERE id = ?', [id]);
      return NextResponse.json({ success: true });
    }

    if (action === 'SAVE_OPNAME') {
      const tanggal = isValidDate(payload?.tanggal) ? payload.tanggal : todayWib();
      const catatan = String(payload?.catatan || '').trim().slice(0, 255);
      const inputItems = Array.isArray(payload?.items) ? payload.items : [];

      if (inputItems.length === 0) {
        return NextResponse.json({ error: 'Isi minimal 1 bahan baku untuk disimpan.' }, { status: 400 });
      }

      await connection.beginTransaction();

      const live = await computeLiveStock(connection, tanggal);
      const isOpeningBaseline = !live.lastSession;
      // Untuk Stok Awal pertama, patokan tanggal opname mundur 1 hari agar penjualan hari ini (tanggal 20) langsung ikut terhitung
      let effectiveTanggal = tanggal;
      if (isOpeningBaseline) {
        const d = new Date(`${tanggal}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() - 1);
        effectiveTanggal = d.toISOString().slice(0, 10);
      }

      const inputMap = new Map(inputItems.map((it) => [String(it.bahan_baku_id), it]));

      const [resSess] = await connection.query(
        'INSERT INTO stock_opname_sessions (tanggal_opname, catatan, created_by) VALUES (?, ?, ?)',
        [
          effectiveTanggal,
          catatan || (isOpeningBaseline ? `Stok Awal (mulai ${tanggal})` : ''),
          session.username || null,
        ]
      );
      const sessionId = resSess.insertId;

      for (const liveItem of live.items) {
        const provided = inputMap.get(liveItem.bahan_baku_id);
        const stokFisik =
          provided && provided.stok_fisik !== '' && provided.stok_fisik !== null && provided.stok_fisik !== undefined
            ? Number(provided.stok_fisik)
            : liveItem.estimasi_sisa;
        const selisih = isOpeningBaseline
          ? 0
          : Math.round((stokFisik - liveItem.estimasi_sisa) * 100) / 100;

        await connection.query(
          `INSERT INTO stock_opname_items
           (session_id, bahan_baku_id, nama_bahan, satuan, stok_awal, stok_masuk, pemakaian_resep, estimasi_sistem, stok_fisik, selisih)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            sessionId,
            liveItem.bahan_baku_id,
            liveItem.nama_bahan,
            liveItem.satuan,
            liveItem.stok_awal,
            liveItem.stok_masuk,
            liveItem.pemakaian_resep,
            liveItem.estimasi_sisa,
            stokFisik,
            selisih,
          ]
        );
      }

      await connection.commit();
      return NextResponse.json({ success: true, sessionId });
    }

    if (action === 'DELETE_OPNAME_SESSION') {
      const id = Number(payload?.id);
      if (!id) return NextResponse.json({ error: 'ID sesi opname tidak valid.' }, { status: 400 });
      await connection.beginTransaction();
      await connection.query('DELETE FROM stock_opname_items WHERE session_id = ?', [id]);
      await connection.query('DELETE FROM stock_opname_sessions WHERE id = ?', [id]);
      await connection.commit();
      return NextResponse.json({ success: true });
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
