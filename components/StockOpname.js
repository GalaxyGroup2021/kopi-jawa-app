'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Scale,
  PackagePlus,
  Search,
  Save,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Trash2,
  CalendarDays,
  History,
  AlertTriangle,
  Boxes,
  ArrowDownRight,
  ArrowUpRight,
} from 'lucide-react';

const formatNum = (n) =>
  new Intl.NumberFormat('id-ID', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number(n) || 0);

const formatRupiah = (angka) =>
  new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Number(angka) || 0);

function todayWib() {
  const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
  if (wib.getUTCHours() < 6) wib.setUTCDate(wib.getUTCDate() - 1);
  return wib.toISOString().slice(0, 10);
}

function formatTanggal(dateStr) {
  if (!dateStr) return '-';
  return new Date(`${dateStr}T00:00:00Z`).toLocaleDateString('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export default function StockOpname({ isAdmin }) {
  const [tanggal, setTanggal] = useState(todayWib);
  const [items, setItems] = useState([]);
  const [lastSession, setLastSession] = useState(null);
  const [riwayatMasuk, setRiwayatMasuk] = useState([]);
  const [riwayatOpname, setRiwayatOpname] = useState([]);

  const [fisikMap, setFisikMap] = useState({}); // { [bahan_baku_id]: string }
  const [opnameCatatan, setOpnameCatatan] = useState('');
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState('all'); // 'all' | 'used' | 'minus'

  // Form Stok Masuk
  const [masukBahanId, setMasukBahanId] = useState('');
  const [masukMode, setMasukMode] = useState('dasar'); // 'dasar' | 'kemasan'
  const [masukJumlah, setMasukJumlah] = useState('');
  const [masukTanggal, setMasukTanggal] = useState(todayWib);
  const [masukKet, setMasukKet] = useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingMasuk, setSavingMasuk] = useState(false);
  const [message, setMessage] = useState(null);

  const loadData = useCallback(async (tgl) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/stock-opname?tanggal=${tgl}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal memuat data stok');
      setItems(data.items || []);
      setLastSession(data.lastSession || null);
      setRiwayatMasuk(data.riwayatMasuk || []);
      setRiwayatOpname(data.riwayatOpname || []);
      if (!masukBahanId && (data.items || []).length > 0) {
        setMasukBahanId(data.items[0].bahan_baku_id);
      }
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, [masukBahanId]);

  useEffect(() => {
    loadData(tanggal);
  }, [tanggal, loadData]);

  const selectedMasukBahan = useMemo(
    () => items.find((it) => it.bahan_baku_id === masukBahanId) || null,
    [items, masukBahanId]
  );

  const computedMasukDasar = useMemo(() => {
    const val = Number(masukJumlah || 0);
    if (!selectedMasukBahan || val <= 0) return 0;
    return masukMode === 'kemasan' ? val * (selectedMasukBahan.ukuran_kemasan || 1) : val;
  }, [masukJumlah, masukMode, selectedMasukBahan]);

  const stats = useMemo(() => {
    let minusCount = 0;
    let usedCount = 0;
    let filledFisik = 0;
    let selisihRupiah = 0;

    for (const it of items) {
      if (it.estimasi_sisa < 0) minusCount += 1;
      if (it.pemakaian_resep > 0) usedCount += 1;
      const raw = fisikMap[it.bahan_baku_id];
      if (raw !== undefined && raw !== '') {
        filledFisik += 1;
        const selisih = Number(raw) - it.estimasi_sisa;
        selisihRupiah += selisih * (it.harga_per_unit || 0);
      }
    }

    return {
      total: items.length,
      minusCount,
      usedCount,
      filledFisik,
      selisihRupiah: Math.round(selisihRupiah),
    };
  }, [items, fisikMap]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (q && !it.nama_bahan.toLowerCase().includes(q)) return false;
      if (filterMode === 'used' && it.pemakaian_resep <= 0 && it.stok_masuk <= 0) return false;
      if (filterMode === 'minus' && it.estimasi_sisa >= 0) return false;
      return true;
    });
  }, [items, search, filterMode]);

  const handleAddStokMasuk = async (e) => {
    e.preventDefault();
    if (!isAdmin || savingMasuk || computedMasukDasar <= 0) return;
    setSavingMasuk(true);
    setMessage(null);
    try {
      const res = await fetch('/api/stock-opname', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ADD_STOK_MASUK',
          payload: {
            tanggal: masukTanggal,
            bahan_baku_id: masukBahanId,
            jumlah: computedMasukDasar,
            keterangan:
              masukKet.trim() ||
              (masukMode === 'kemasan' ? `${masukJumlah} kemasan` : ''),
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal mencatat stok masuk');
      setMasukJumlah('');
      setMasukKet('');
      await loadData(tanggal);
      setMessage({
        type: 'success',
        text: `Stok masuk ${selectedMasukBahan?.nama_bahan} (+${formatNum(computedMasukDasar)} ${selectedMasukBahan?.satuan}) dicatat!`,
      });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSavingMasuk(false);
    }
  };

  const handleDeleteStokMasuk = async (id, nama) => {
    if (!isAdmin || savingMasuk) return;
    if (!window.confirm(`Hapus catatan stok masuk "${nama}"?`)) return;
    setSavingMasuk(true);
    try {
      const res = await fetch('/api/stock-opname', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'DELETE_STOK_MASUK', payload: { id } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menghapus');
      await loadData(tanggal);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSavingMasuk(false);
    }
  };

  const handleSaveOpname = async () => {
    if (!isAdmin || saving) return;
    const filledEntries = Object.entries(fisikMap).filter(([, val]) => val !== '' && val !== undefined);
    if (filledEntries.length === 0) {
      setMessage({ type: 'error', text: 'Isi minimal 1 angka Stok Fisik hasil timbang sebelum menyimpan.' });
      return;
    }

    const msgConfirm =
      filledEntries.length < items.length
        ? `Anda baru mengisi ${filledEntries.length} dari ${items.length} bahan. Bahan yang dikosongkan akan mengikuti Estimasi Sisa sebagai Stok Awal baru. Lanjut simpan Stock Opname per ${formatTanggal(tanggal)}?`
        : `Simpan Stock Opname (${items.length} bahan) per ${formatTanggal(tanggal)} dan jadikan Stok Awal minggu berikutnya?`;

    if (!window.confirm(msgConfirm)) return;

    setSaving(true);
    setMessage(null);
    try {
      const payloadItems = filledEntries.map(([bahan_baku_id, val]) => ({
        bahan_baku_id,
        stok_fisik: Number(val),
      }));
      const res = await fetch('/api/stock-opname', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'SAVE_OPNAME',
          payload: { tanggal, catatan: opnameCatatan.trim(), items: payloadItems },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menyimpan opname');
      setFisikMap({});
      setOpnameCatatan('');
      await loadData(tanggal);
      setMessage({
        type: 'success',
        text: `Stock Opname per ${formatTanggal(tanggal)} berhasil disimpan! Hasil fisik kini menjadi Stok Awal baru.`,
      });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteOpnameSession = async (id, tgl) => {
    if (!isAdmin || saving) return;
    if (!window.confirm(`Hapus sesi Stock Opname tanggal ${formatTanggal(tgl)}?`)) return;
    setSaving(true);
    try {
      const res = await fetch('/api/stock-opname', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'DELETE_OPNAME_SESSION', payload: { id } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menghapus sesi opname');
      await loadData(tanggal);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const fillAllWithEstimate = () => {
    if (!isAdmin) return;
    const next = {};
    items.forEach((it) => {
      next[it.bahan_baku_id] = String(it.estimasi_sisa);
    });
    setFisikMap(next);
  };

  return (
    <div className="space-y-5 smara-animate-tab">
      {/* HEADER & TANGGAL ACUAN */}
      <div className="smara-glass rounded-3xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="w-10 h-10 rounded-2xl bg-amber-400/20 border border-amber-300/35 flex items-center justify-center shrink-0">
            <Scale className="w-5 h-5 text-amber-300" />
          </span>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
              Stock Opname &amp; Balancing Resep
            </p>
            <h3 className="text-base sm:text-lg font-extrabold text-white">
              {lastSession
                ? `Patokan Opname: ${formatTanggal(lastSession.tanggal_opname)}${lastSession.catatan ? ` (${lastSession.catatan})` : ''}`
                : 'Pembukaan Stok Awal (Riwayat Minggu 1 Tidak Dihitung)'}
            </h3>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-sky-200/80 hidden sm:inline">Hitung s/d:</span>
          <div className="relative">
            <CalendarDays className="w-4 h-4 text-sky-300 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="date"
              value={tanggal}
              onChange={(e) => e.target.value && setTanggal(e.target.value)}
              className="smara-input pl-9 pr-3 py-2.5 rounded-xl text-sm font-semibold [color-scheme:dark]"
            />
          </div>
        </div>
      </div>

      {message && (
        <div
          className={`p-3.5 rounded-2xl text-xs font-semibold flex items-center gap-2 border ${
            message.type === 'success'
              ? 'bg-emerald-500/15 border-emerald-300/35 text-emerald-100'
              : 'bg-rose-500/15 border-rose-300/35 text-rose-100'
          }`}
        >
          {message.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-300 shrink-0" />
          )}
          {message.text}
        </div>
      )}

      {/* KARTU RINGKASAN */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="smara-glass rounded-3xl p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-sky-200/80">
            <span>Total Bahan</span>
            <Boxes className="w-4 h-4 text-sky-300" />
          </div>
          <p className="text-2xl font-extrabold text-white">{stats.total}</p>
          <p className="text-[11px] text-sky-200/70">{stats.usedCount} bahan terpakai</p>
        </div>

        <div className="smara-glass rounded-3xl p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-rose-200/90">
            <span>Estimasi Minus</span>
            <AlertTriangle className="w-4 h-4 text-rose-300" />
          </div>
          <p className={`text-2xl font-extrabold ${stats.minusCount > 0 ? 'text-rose-300' : 'text-emerald-300'}`}>
            {stats.minusCount}
          </p>
          <p className="text-[11px] text-sky-200/70">Pemakaian &gt; stok awal+masuk</p>
        </div>

        <div className="smara-glass rounded-3xl p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-amber-200/90">
            <span>Ditimbang</span>
            <Scale className="w-4 h-4 text-amber-300" />
          </div>
          <p className="text-2xl font-extrabold text-white">
            {stats.filledFisik} / {stats.total}
          </p>
          <p className="text-[11px] text-sky-200/70">Input stok fisik gudang</p>
        </div>

        <div className="smara-glass rounded-3xl p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-emerald-200/90">
            <span>Nilai Selisih</span>
            {stats.selisihRupiah >= 0 ? (
              <ArrowUpRight className="w-4 h-4 text-emerald-300" />
            ) : (
              <ArrowDownRight className="w-4 h-4 text-rose-300" />
            )}
          </div>
          <p
            className={`text-lg sm:text-xl font-extrabold break-all ${
              stats.selisihRupiah < 0 ? 'text-rose-300' : 'text-emerald-300'
            }`}
          >
            {formatRupiah(stats.selisihRupiah)}
          </p>
          <p className="text-[11px] text-sky-200/70">Fisik − Estimasi sistem</p>
        </div>
      </div>

      {/* FORM STOK MASUK (RESTOCK) */}
      {isAdmin && (
        <div className="smara-glass rounded-3xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-300/35 flex items-center justify-center shrink-0">
                <PackagePlus className="w-4 h-4 text-emerald-300" />
              </span>
              <div>
                <h4 className="font-bold text-white text-sm sm:text-base">Catat Stok Masuk (Restock Bahan)</h4>
                <p className="text-[11px] text-sky-200/75">
                  Belanja bahan baru di tengah minggu otomatis menambah Estimasi Sisa.
                </p>
              </div>
            </div>
            {selectedMasukBahan && computedMasukDasar > 0 && (
              <span className="px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-300/35 text-xs font-mono font-bold text-emerald-200">
                +{formatNum(computedMasukDasar)} {selectedMasukBahan.satuan}
              </span>
            )}
          </div>

          <form onSubmit={handleAddStokMasuk} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
            <select
              value={masukBahanId}
              onChange={(e) => setMasukBahanId(e.target.value)}
              className="smara-input sm:col-span-4 px-3 py-2.5 rounded-xl text-sm font-semibold"
            >
              {items.map((it) => (
                <option key={it.bahan_baku_id} value={it.bahan_baku_id}>
                  {it.nama_bahan} ({it.satuan} • 1 kems = {formatNum(it.ukuran_kemasan)})
                </option>
              ))}
            </select>

            <select
              value={masukMode}
              onChange={(e) => setMasukMode(e.target.value)}
              className="smara-input sm:col-span-2 px-3 py-2.5 rounded-xl text-xs font-semibold"
            >
              <option value="dasar">Satuan ({selectedMasukBahan?.satuan || 'gr'})</option>
              <option value="kemasan">Kemasan (×{formatNum(selectedMasukBahan?.ukuran_kemasan || 1)})</option>
            </select>

            <input
              type="number"
              step="any"
              min="0.01"
              required
              value={masukJumlah}
              onChange={(e) => setMasukJumlah(e.target.value)}
              placeholder={masukMode === 'kemasan' ? 'Jml Kemasan' : `Jml (${selectedMasukBahan?.satuan || ''})`}
              className="smara-input sm:col-span-2 px-3 py-2.5 rounded-xl text-sm font-semibold"
            />

            <input
              type="date"
              required
              value={masukTanggal}
              onChange={(e) => setMasukTanggal(e.target.value)}
              className="smara-input sm:col-span-2 px-3 py-2.5 rounded-xl text-xs font-semibold [color-scheme:dark]"
            />

            <button
              type="submit"
              disabled={savingMasuk || computedMasukDasar <= 0}
              className="sm:col-span-2 py-2.5 px-4 rounded-xl bg-emerald-400 hover:bg-emerald-300 disabled:opacity-45 text-[#041226] font-extrabold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
            >
              {savingMasuk ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PackagePlus className="w-3.5 h-3.5" />}
              Tambah
            </button>

            <input
              type="text"
              value={masukKet}
              onChange={(e) => setMasukKet(e.target.value)}
              placeholder="Catatan belanja opsional (contoh: Beli 2 kotak UHT di Indomaret)"
              className="smara-input sm:col-span-12 px-3.5 py-2 rounded-xl text-xs"
            />
          </form>
        </div>
      )}

      {/* TABEL STOCK OPNAME & BALANCING */}
      <div className="smara-glass rounded-3xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h4 className="font-bold text-white text-base">Tabel Stock Opname &amp; Estimasi Bahan Baku</h4>
            <p className="text-[11px] text-sky-200/75">
              Rumus: <strong>Estimasi Sisa = Stok Awal + Masuk − Pemakaian Resep</strong>. Isi kolom <strong>Stok Fisik</strong> saat menimbang di gudang.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-sky-300/80 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari bahan..."
                className="smara-input pl-8 pr-3 py-2 rounded-xl text-xs w-40 sm:w-48"
              />
            </div>

            <div className="flex rounded-xl bg-white/5 border border-white/10 p-0.5 text-[11px] font-bold">
              {[
                { id: 'all', label: 'Semua' },
                { id: 'used', label: 'Terpakai' },
                { id: 'minus', label: 'Minus' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilterMode(f.id)}
                  className={`px-2.5 py-1.5 rounded-lg transition cursor-pointer ${
                    filterMode === f.id ? 'bg-sky-400 text-[#041226]' : 'text-sky-200 hover:text-white'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-sky-200 text-sm">
            <Loader2 className="w-4 h-4 animate-spin" /> Menghitung pemakaian resep &amp; stok...
          </div>
        ) : (
          <div className="overflow-x-auto smara-scroll">
            <table className="w-full text-left border-collapse min-w-[740px]">
              <thead>
                <tr className="border-b border-white/15 text-[10px] font-bold uppercase tracking-wider text-sky-300/85">
                  <th className="py-2.5 px-2">Bahan Baku</th>
                  <th className="py-2.5 px-2 text-right">Stok Awal</th>
                  <th className="py-2.5 px-2 text-right">Masuk (+)</th>
                  <th className="py-2.5 px-2 text-right">Terpakai (−)</th>
                  <th className="py-2.5 px-2 text-right">Estimasi Sisa</th>
                  <th className="py-2.5 px-2 text-center w-36">Stok Fisik</th>
                  <th className="py-2.5 px-2 text-right">Selisih</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 text-xs">
                {filteredItems.map((it) => {
                  const rawFisik = fisikMap[it.bahan_baku_id] ?? '';
                  const hasFisik = rawFisik !== '';
                  const selisih = hasFisik ? Number(rawFisik) - it.estimasi_sisa : null;

                  return (
                    <tr key={it.bahan_baku_id} className="hover:bg-white/[0.04] transition">
                      <td className="py-2.5 px-2">
                        <p className="font-bold text-white">{it.nama_bahan}</p>
                        <p className="text-[10px] text-sky-200/65">
                          Satuan: {it.satuan} • 1 kemasan = {formatNum(it.ukuran_kemasan)} {it.satuan}
                        </p>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono text-sky-100">
                        {formatNum(it.stok_awal)} <span className="text-[10px] text-sky-200/60">{it.satuan}</span>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono text-emerald-300">
                        {it.stok_masuk > 0 ? `+${formatNum(it.stok_masuk)}` : '0'}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono text-amber-200">
                        {it.pemakaian_resep > 0 ? `−${formatNum(it.pemakaian_resep)}` : '0'}
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono font-extrabold ${
                          it.estimasi_sisa < 0 ? 'text-rose-300' : 'text-sky-200'
                        }`}
                      >
                        {formatNum(it.estimasi_sisa)} {it.satuan}
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="number"
                          step="any"
                          disabled={!isAdmin}
                          value={rawFisik}
                          placeholder={String(it.estimasi_sisa)}
                          onChange={(e) =>
                            setFisikMap((prev) => ({ ...prev, [it.bahan_baku_id]: e.target.value }))
                          }
                          className="smara-input w-full px-2.5 py-1.5 rounded-xl text-center font-mono text-xs font-bold"
                        />
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono font-bold ${
                          selisih === null
                            ? 'text-sky-200/40'
                            : selisih === 0
                            ? 'text-emerald-300'
                            : selisih < 0
                            ? 'text-rose-300'
                            : 'text-sky-300'
                        }`}
                      >
                        {selisih === null
                          ? '-'
                          : `${selisih > 0 ? '+' : ''}${formatNum(selisih)} ${it.satuan}`}
                      </td>
                    </tr>
                  );
                })}
                {filteredItems.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-xs text-sky-200/70">
                      Tidak ada bahan baku yang cocok dengan filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {isAdmin && (
          <div className="pt-2 border-t border-white/15 flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              value={opnameCatatan}
              onChange={(e) => setOpnameCatatan(e.target.value)}
              placeholder="Catatan sesi opname (misal: Opname Pembukaan Minggu 2)"
              className="smara-input flex-1 px-3.5 py-2.5 rounded-xl text-xs"
            />
            <button
              type="button"
              onClick={fillAllWithEstimate}
              disabled={loading || items.length === 0}
              className="px-3.5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-sky-100 text-xs font-bold transition cursor-pointer"
            >
              Isi Sesuai Estimasi
            </button>
            <button
              type="button"
              onClick={handleSaveOpname}
              disabled={saving || loading}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-400 hover:from-amber-300 hover:to-orange-300 disabled:opacity-50 text-[#041226] font-extrabold text-xs flex items-center justify-center gap-2 transition cursor-pointer"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              {lastSession ? 'Simpan Stock Opname' : 'Simpan Stok Awal (Mulai Hari Ini)'}
            </button>
          </div>
        )}
      </div>

      {/* RIWAYAT OPNAME & STOK MASUK */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="smara-glass rounded-3xl p-5 space-y-3">
          <h4 className="font-bold text-white flex items-center gap-2 text-sm">
            <History className="w-4 h-4 text-amber-300" /> Riwayat Sesi Stock Opname
          </h4>
          {riwayatOpname.length === 0 ? (
            <p className="text-xs text-sky-200/70 py-6 text-center">Belum pernah menyimpan sesi Stock Opname.</p>
          ) : (
            <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1 smara-scroll">
              {riwayatOpname.map((o) => (
                <div
                  key={o.id}
                  className="smara-glass-soft px-4 py-3 rounded-2xl flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-white">{formatTanggal(o.tanggal_opname)}</p>
                    <p className="text-[11px] text-sky-200/75 truncate">
                      {o.catatan || `${o.total_bahan} bahan dicek`} • {o.item_minus} selisih kurang
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span
                      className={`font-mono font-bold ${
                        o.nilai_selisih < 0 ? 'text-rose-300' : 'text-emerald-300'
                      }`}
                    >
                      {formatRupiah(o.nilai_selisih)}
                    </span>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => handleDeleteOpnameSession(o.id, o.tanggal_opname)}
                        className="p-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 cursor-pointer"
                        title="Hapus sesi opname"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="smara-glass rounded-3xl p-5 space-y-3">
          <h4 className="font-bold text-white flex items-center gap-2 text-sm">
            <PackagePlus className="w-4 h-4 text-emerald-300" /> Riwayat Stok Masuk Terbaru
          </h4>
          {riwayatMasuk.length === 0 ? (
            <p className="text-xs text-sky-200/70 py-6 text-center">Belum ada catatan stok masuk.</p>
          ) : (
            <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1 smara-scroll">
              {riwayatMasuk.map((m) => (
                <div
                  key={m.id}
                  className="smara-glass-soft px-4 py-2.5 rounded-2xl flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-white truncate">{m.nama_bahan}</p>
                    <p className="text-[11px] text-sky-200/75 truncate">
                      {formatTanggal(m.tanggal)}
                      {m.keterangan ? ` • ${m.keterangan}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span className="font-mono font-bold text-emerald-300">
                      +{formatNum(m.jumlah)} {m.satuan}
                    </span>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => handleDeleteStokMasuk(m.id, m.nama_bahan)}
                        className="p-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 cursor-pointer"
                        title="Hapus stok masuk"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
