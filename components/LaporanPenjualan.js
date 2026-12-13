'use client';

import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  ClipboardList,
  CalendarDays,
  Search,
  Minus,
  Plus,
  Save,
  Loader2,
  RotateCcw,
  TrendingUp,
  Wallet,
  Coins,
  Receipt,
  Trophy,
  CheckCircle2,
  AlertCircle,
  Trash2,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';

const formatRupiah = (angka) =>
  new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Number(angka) || 0);

function todayWib() {
  const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
  // Shift kafe buka 18.00 - 02.00: penjualan jam 00.00-05.59 masih dihitung hari sebelumnya
  if (wib.getUTCHours() < 6) wib.setUTCDate(wib.getUTCDate() - 1);
  return wib.toISOString().slice(0, 10);
}

function shiftDate(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function formatTanggalPanjang(dateStr) {
  if (!dateStr) return '-';
  return new Date(`${dateStr}T00:00:00Z`).toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatBulan(monthStr) {
  if (!monthStr) return '-';
  return new Date(`${monthStr}-01T00:00:00Z`).toLocaleDateString('id-ID', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function SummaryCard({ icon: Icon, label, value, sub, tone = 'sky' }) {
  const tones = {
    sky: 'bg-sky-400/20 border-sky-300/35 text-sky-300',
    amber: 'bg-amber-400/20 border-amber-300/35 text-amber-300',
    emerald: 'bg-emerald-400/20 border-emerald-300/35 text-emerald-300',
    rose: 'bg-rose-400/20 border-rose-300/35 text-rose-300',
  };
  return (
    <div className="smara-glass rounded-3xl p-4 sm:p-5 flex flex-col justify-between gap-3 min-h-[112px]">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-sky-200/80">{label}</span>
        <span className={`w-8 h-8 rounded-xl border flex items-center justify-center ${tones[tone]}`}>
          <Icon className="w-4 h-4" />
        </span>
      </div>
      <div>
        <p className="text-lg sm:text-2xl font-extrabold text-white break-all">{value}</p>
        {sub && <p className="text-[11px] text-sky-200/70 mt-0.5">{sub}</p>}
      </div>
    </div>
  );
}

export default function LaporanPenjualan({ isAdmin }) {
  const [tanggal, setTanggal] = useState(todayWib);
  const [produk, setProduk] = useState([]);
  const [qtyMap, setQtyMap] = useState({});
  const [savedSnapshot, setSavedSnapshot] = useState({});
  const [savedQtyKey, setSavedQtyKey] = useState('');
  const [pengeluaranList, setPengeluaranList] = useState([]);
  const [opsBulanan, setOpsBulanan] = useState(0);
  const [opsHarian, setOpsHarian] = useState(0);
  const [rekapHarian, setRekapHarian] = useState([]);
  const [menuTerlaris, setMenuTerlaris] = useState([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  // Form Pengeluaran Harian
  const [expKet, setExpKet] = useState('');
  const [expNominal, setExpNominal] = useState('');
  const [savingExp, setSavingExp] = useState(false);

  const bulan = tanggal.slice(0, 7);

  const loadData = useCallback(async (tgl) => {
    setLoading(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/penjualan?tanggal=${tgl}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal memuat laporan');

      setProduk(data.produk || []);
      const nextQty = {};
      const snap = {};
      (data.items || []).forEach((it) => {
        nextQty[it.produk_id] = it.qty;
        snap[it.produk_id] = { harga_jual: it.harga_jual, hpp_satuan: it.hpp_satuan, nama_produk: it.nama_produk };
      });
      setQtyMap(nextQty);
      setSavedSnapshot(snap);
      setSavedQtyKey(JSON.stringify(nextQty));
      setPengeluaranList(data.pengeluaranHarian || []);
      setOpsBulanan(Number(data.opsBulanan || 0));
      setOpsHarian(Number(data.opsHarian || 0));
      setRekapHarian(data.rekapHarian || []);
      setMenuTerlaris(data.menuTerlaris || []);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(tanggal);
  }, [tanggal, loadData]);

  const isDirty =
    JSON.stringify(Object.fromEntries(Object.entries(qtyMap).filter(([, q]) => q > 0))) !==
    JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(savedQtyKey || '{}')).filter(([, q]) => q > 0)));

  const setQty = (pid, value) => {
    if (!isAdmin) return;
    const qty = Math.max(0, Math.min(100000, Math.floor(Number(value) || 0)));
    setQtyMap((prev) => ({ ...prev, [pid]: qty }));
  };

  // Ringkasan hari yang sedang dibuka: Omzet - HPP - Pengeluaran Harian - (Ops Bulanan / 30) = Margin
  const summary = useMemo(() => {
    let omzet = 0;
    let hpp = 0;
    let cups = 0;
    const lines = [];
    produk.forEach((p) => {
      const qty = Number(qtyMap[p.id] || 0);
      if (qty <= 0) return;
      const snap = savedSnapshot[p.id];
      const harga = snap ? snap.harga_jual : p.harga_jual;
      const hppSatuan = snap ? snap.hpp_satuan : p.hpp;
      omzet += qty * harga;
      hpp += qty * hppSatuan;
      cups += qty;
      lines.push({ ...p, qty, harga, hppSatuan, subtotal: qty * harga, laba: qty * (harga - hppSatuan) });
    });
    const pengeluaranHarian = pengeluaranList.reduce((s, e) => s + Number(e.nominal || 0), 0);
    const totalBeban = pengeluaranHarian + opsHarian;
    const laba = omzet - hpp - pengeluaranHarian - opsHarian;
    return {
      omzet,
      hpp,
      pengeluaranHarian,
      totalBeban,
      laba,
      cups,
      marginPct: omzet > 0 ? (laba / omzet) * 100 : 0,
      lines: lines.sort((a, b) => b.qty - a.qty),
    };
  }, [produk, qtyMap, savedSnapshot, pengeluaranList, opsHarian]);

  const rekapBulan = useMemo(() => {
    const omzet = rekapHarian.reduce((s, d) => s + d.omzet, 0);
    const hpp = rekapHarian.reduce((s, d) => s + d.total_hpp, 0);
    const pengeluaran = rekapHarian.reduce((s, d) => s + Number(d.pengeluaran_harian || 0), 0);
    const ops = rekapHarian.reduce((s, d) => s + Number(d.ops_harian || 0), 0);
    const laba = rekapHarian.reduce((s, d) => s + Number(d.laba || 0), 0);
    const qty = rekapHarian.reduce((s, d) => s + d.total_qty, 0);
    return {
      omzet,
      hpp,
      pengeluaran,
      ops,
      laba,
      qty,
      hari: rekapHarian.length,
      rataOmzet: rekapHarian.length ? omzet / rekapHarian.length : 0,
    };
  }, [rekapHarian]);

  const filteredProduk = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return produk;
    return produk.filter((p) => p.nama_produk.toLowerCase().includes(q));
  }, [produk, search]);

  const handleSave = async () => {
    if (!isAdmin || saving) return;
    setSaving(true);
    setMessage(null);
    try {
      const items = Object.entries(qtyMap)
        .filter(([, q]) => Number(q) > 0)
        .map(([produk_id, qty]) => ({ produk_id: Number(produk_id), qty: Number(qty) }));
      const res = await fetch('/api/penjualan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'SAVE_DAY', payload: { tanggal, items } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menyimpan');
      await loadData(tanggal);
      setMessage({ type: 'success', text: `Laporan ${formatTanggalPanjang(tanggal)} berhasil disimpan!` });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteDay = async () => {
    if (!isAdmin || saving) return;
    if (!window.confirm(`Hapus semua data penjualan ${formatTanggalPanjang(tanggal)}?`)) return;
    setSaving(true);
    try {
      const res = await fetch('/api/penjualan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'DELETE_DAY', payload: { tanggal } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menghapus');
      await loadData(tanggal);
      setMessage({ type: 'success', text: 'Data penjualan hari ini dihapus.' });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSaving(false);
    }
  };

  const handleAddExpense = async (e) => {
    e.preventDefault();
    if (!isAdmin || savingExp) return;
    setSavingExp(true);
    setMessage(null);
    try {
      const res = await fetch('/api/penjualan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'ADD_EXPENSE',
          payload: { tanggal, keterangan: expKet.trim(), nominal: Number(expNominal) },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menambah pengeluaran');
      setExpKet('');
      setExpNominal('');
      await loadData(tanggal);
      setMessage({ type: 'success', text: 'Catatan pengeluaran harian ditambahkan.' });
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSavingExp(false);
    }
  };

  const handleDeleteExpense = async (id, ket) => {
    if (!isAdmin || savingExp) return;
    if (!window.confirm(`Hapus pengeluaran "${ket}"?`)) return;
    setSavingExp(true);
    try {
      const res = await fetch('/api/penjualan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'DELETE_EXPENSE', payload: { id } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gagal menghapus');
      await loadData(tanggal);
    } catch (err) {
      setMessage({ type: 'error', text: err.message });
    } finally {
      setSavingExp(false);
    }
  };

  const hasSavedData = Object.keys(savedSnapshot).length > 0;

  return (
    <div className="space-y-5 smara-animate-tab">
      {/* HEADER & PILIH TANGGAL */}
      <div className="smara-glass rounded-3xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="w-10 h-10 rounded-2xl bg-sky-400/20 border border-sky-300/35 flex items-center justify-center shrink-0">
            <ClipboardList className="w-5 h-5 text-sky-300" />
          </span>
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-sky-300">Laporan Penjualan Harian</p>
            <h3 className="text-base sm:text-lg font-extrabold text-white">{formatTanggalPanjang(tanggal)}</h3>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTanggal((t) => shiftDate(t, -1))}
            className="p-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-sky-100 transition cursor-pointer"
            title="Hari sebelumnya"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <div className="relative">
            <CalendarDays className="w-4 h-4 text-sky-300 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="date"
              value={tanggal}
              onChange={(e) => e.target.value && setTanggal(e.target.value)}
              className="smara-input pl-9 pr-3 py-2.5 rounded-xl text-sm font-semibold [color-scheme:dark]"
            />
          </div>
          <button
            type="button"
            onClick={() => setTanggal((t) => shiftDate(t, 1))}
            className="p-2.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-sky-100 transition cursor-pointer"
            title="Hari berikutnya"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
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

      {/* RINGKASAN HARI INI */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <SummaryCard icon={Wallet} label="Omzet" value={formatRupiah(summary.omzet)} sub={`${summary.cups} item terjual`} tone="sky" />
        <SummaryCard icon={Coins} label="Total HPP" value={formatRupiah(summary.hpp)} sub="Modal bahan baku" tone="amber" />
        <SummaryCard
          icon={Receipt}
          label="Pengeluaran + Ops/30"
          value={formatRupiah(summary.totalBeban)}
          sub={`Harian ${formatRupiah(summary.pengeluaranHarian)} • Ops ${formatRupiah(opsHarian)}`}
          tone="rose"
        />
        <SummaryCard
          icon={TrendingUp}
          label="Margin Bersih"
          value={formatRupiah(summary.laba)}
          sub={`Net ${summary.marginPct.toFixed(1)}% dari omzet`}
          tone={summary.laba >= 0 ? 'emerald' : 'rose'}
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-5 gap-5 items-start">
        {/* KOLOM KIRI HARIAN: INPUT MENU TERJUAL + PENGELUARAN HARIAN */}
        <div className="xl:col-span-3 space-y-5">
          {/* INPUT MENU TERJUAL */}
          <div className="smara-glass rounded-3xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h4 className="font-bold text-white">Input Menu Terjual</h4>
              <p className="text-[11px] text-sky-200/75">
                {isAdmin ? 'Isi jumlah terjual tiap menu, lalu tekan Simpan.' : 'Mode View-Only: hanya bisa melihat laporan.'}
              </p>
            </div>
            <div className="relative sm:w-56">
              <Search className="w-4 h-4 text-sky-300/80 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari menu..."
                className="smara-input w-full pl-9 pr-3 py-2.5 rounded-xl text-sm"
              />
            </div>
          </div>

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sky-200 text-sm">
              <Loader2 className="w-4 h-4 animate-spin" /> Memuat data penjualan...
            </div>
          ) : (
            <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1 smara-scroll">
              {filteredProduk.map((p) => {
                const qty = Number(qtyMap[p.id] || 0);
                const snap = savedSnapshot[p.id];
                const harga = snap ? snap.harga_jual : p.harga_jual;
                return (
                  <div
                    key={p.id}
                    className={`p-3 rounded-2xl border flex items-center justify-between gap-3 transition ${
                      qty > 0 ? 'bg-sky-400/15 border-sky-300/45' : 'smara-glass-soft'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="font-bold text-sm text-white truncate">{p.nama_produk}</p>
                      <p className="text-[11px] text-sky-200/75">
                        {formatRupiah(harga)}
                        {qty > 0 && (
                          <span className="text-sky-100 font-semibold"> • Subtotal {formatRupiah(qty * harga)}</span>
                        )}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={!isAdmin || qty <= 0}
                        onClick={() => setQty(p.id, qty - 1)}
                        className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-35 border border-white/15 text-white flex items-center justify-center transition cursor-pointer"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <input
                        type="number"
                        inputMode="numeric"
                        min="0"
                        disabled={!isAdmin}
                        value={qty === 0 ? '' : qty}
                        placeholder="0"
                        onChange={(e) => setQty(p.id, e.target.value)}
                        className="smara-input w-14 py-2 rounded-xl text-center text-sm font-extrabold [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                      />
                      <button
                        type="button"
                        disabled={!isAdmin}
                        onClick={() => setQty(p.id, qty + 1)}
                        className="w-9 h-9 rounded-xl bg-sky-400/25 hover:bg-sky-400/40 disabled:opacity-35 border border-sky-300/40 text-white flex items-center justify-center transition cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
              {filteredProduk.length === 0 && (
                <p className="text-center text-xs text-sky-200/70 py-8">Menu tidak ditemukan.</p>
              )}
            </div>
          )}

          {isAdmin && (
            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || loading || !isDirty}
                className="flex-1 py-3 rounded-2xl bg-gradient-to-r from-sky-400 to-blue-500 hover:from-sky-300 hover:to-blue-400 disabled:opacity-50 text-[#041226] font-extrabold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                {isDirty ? 'Simpan Laporan Hari Ini' : 'Tersimpan'}
              </button>
              <button
                type="button"
                onClick={() => loadData(tanggal)}
                disabled={saving || loading || !isDirty}
                className="px-4 py-3 rounded-2xl bg-white/10 hover:bg-white/20 disabled:opacity-40 border border-white/15 text-sky-100 text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Batalkan
              </button>
              {hasSavedData && (
                <button
                  type="button"
                  onClick={handleDeleteDay}
                  disabled={saving}
                  className="px-4 py-3 rounded-2xl bg-rose-500/20 hover:bg-rose-500/35 border border-rose-300/30 text-rose-100 text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Hapus Hari Ini
                </button>
              )}
            </div>
          )}
          </div>

          {/* PENGELUARAN HARIAN (LANGSUNG DI BAWAH INPUT PENJUALAN HARIAN, MENGIKUTI TANGGAL AKTIF) */}
          <div className="smara-glass rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-xl bg-rose-500/20 border border-rose-300/35 flex items-center justify-center shrink-0">
                  <Receipt className="w-4 h-4 text-rose-300" />
                </span>
                <div>
                  <h4 className="font-bold text-white text-sm sm:text-base">Pengeluaran Harian (Jika Ada)</h4>
                  <p className="text-[11px] text-sky-200/75">
                    Tanggal: <strong className="text-sky-100">{formatTanggalPanjang(tanggal)}</strong> • Otomatis mengurangi Margin Bersih
                  </p>
                </div>
              </div>
              <span className="px-3 py-1 rounded-full bg-rose-500/20 border border-rose-300/35 text-xs font-mono font-extrabold text-rose-200">
                Total: {formatRupiah(summary.pengeluaranHarian)}
              </span>
            </div>

            {isAdmin && (
              <form onSubmit={handleAddExpense} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                <input
                  type="text"
                  required
                  value={expKet}
                  onChange={(e) => setExpKet(e.target.value)}
                  placeholder="Keterangan (contoh: Beli Es Batu 2 Kantong)"
                  className="smara-input sm:col-span-6 px-3.5 py-2.5 rounded-xl text-sm"
                />
                <input
                  type="number"
                  required
                  min="1"
                  inputMode="numeric"
                  value={expNominal}
                  onChange={(e) => setExpNominal(e.target.value)}
                  placeholder="Nominal (Rp)"
                  className="smara-input sm:col-span-4 px-3.5 py-2.5 rounded-xl text-sm font-semibold [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
                />
                <button
                  type="submit"
                  disabled={savingExp || !expKet.trim() || Number(expNominal) <= 0}
                  className="sm:col-span-2 py-2.5 px-4 rounded-xl bg-rose-500/25 hover:bg-rose-500/40 disabled:opacity-45 border border-rose-300/40 text-rose-100 font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  {savingExp ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  Tambah
                </button>
              </form>
            )}

            {pengeluaranList.length === 0 ? (
              <p className="text-xs text-sky-200/65 py-2 text-center">
                Belum ada pengeluaran harian untuk {formatTanggalPanjang(tanggal)}.
              </p>
            ) : (
              <div className="space-y-2">
                {pengeluaranList.map((exp) => (
                  <div
                    key={exp.id}
                    className="smara-glass-soft px-4 py-2.5 rounded-2xl flex items-center justify-between gap-3 text-xs sm:text-sm"
                  >
                    <span className="font-semibold text-white truncate">{exp.keterangan}</span>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-mono font-bold text-rose-300">− {formatRupiah(exp.nominal)}</span>
                      {isAdmin && (
                        <button
                          type="button"
                          disabled={savingExp}
                          onClick={() => handleDeleteExpense(exp.id, exp.keterangan)}
                          className="p-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 transition cursor-pointer disabled:opacity-45"
                          title="Hapus pengeluaran"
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

        {/* STRUK RINGKAS HARI INI */}
        <div className="xl:col-span-2 xl:sticky xl:top-4 smara-glass rounded-3xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="font-bold text-white">Rincian Hari Ini</h4>
            {isDirty && (
              <span className="px-2 py-0.5 rounded-full bg-amber-400/20 border border-amber-300/35 text-[10px] font-bold text-amber-200">
                Belum disimpan
              </span>
            )}
          </div>

          {summary.lines.length === 0 ? (
            <p className="text-xs text-sky-200/70 py-6 text-center">Belum ada menu terjual di tanggal ini.</p>
          ) : (
            <div className="space-y-1.5">
              <div className="grid grid-cols-12 text-[10px] font-bold uppercase tracking-wider text-sky-300/80 px-2">
                <span className="col-span-6">Menu</span>
                <span className="col-span-2 text-center">Qty</span>
                <span className="col-span-4 text-right">Laba Kotor</span>
              </div>
              {summary.lines.map((l) => (
                <div key={l.id} className="grid grid-cols-12 items-center px-2 py-1.5 rounded-xl bg-white/5 text-xs">
                  <span className="col-span-6 text-white font-semibold truncate">{l.nama_produk}</span>
                  <span className="col-span-2 text-center text-sky-100 font-mono">{l.qty}</span>
                  <span className={`col-span-4 text-right font-mono font-bold ${l.laba >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {formatRupiah(l.laba)}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* HITUNGAN MARGIN BERSIH */}
          <div className="border-t border-white/15 pt-3 space-y-1.5 text-xs px-2">
            <div className="flex justify-between text-sky-100">
              <span>Omzet</span>
              <span className="font-mono font-bold">{formatRupiah(summary.omzet)}</span>
            </div>
            <div className="flex justify-between text-amber-200/90">
              <span>Total HPP</span>
              <span className="font-mono font-bold">− {formatRupiah(summary.hpp)}</span>
            </div>
            <div className="flex justify-between text-rose-200/90">
              <span>Pengeluaran Harian</span>
              <span className="font-mono font-bold">− {formatRupiah(summary.pengeluaranHarian)}</span>
            </div>
            <div className="flex justify-between text-rose-200/90">
              <span>Ops Bulanan ({formatRupiah(opsBulanan)} ÷ 30)</span>
              <span className="font-mono font-bold">− {formatRupiah(opsHarian)}</span>
            </div>
            <div className="border-t border-white/15 pt-2 flex justify-between text-white text-sm">
              <span className="font-extrabold">Margin Bersih</span>
              <span className={`font-mono font-extrabold ${summary.laba >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                {formatRupiah(summary.laba)}
              </span>
            </div>
          </div>

          <p className="text-[10px] text-sky-200/55 leading-relaxed">
            HPP diambil dari resep saat pertama kali disimpan. Menu tanpa resep (mis. Add-Ons) dihitung HPP Rp0.
          </p>
        </div>
      </div>

      {/* REKAP BULANAN */}
      <div className="grid grid-cols-1 xl:grid-cols-5 gap-5">
        <div className="xl:col-span-3 smara-glass rounded-3xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h4 className="font-bold text-white">Rekap {formatBulan(bulan)}</h4>
            <span className="text-[11px] text-sky-200/75">{rekapBulan.hari} hari tercatat • {rekapBulan.qty} item</span>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="smara-glass-soft rounded-2xl p-3">
              <p className="text-[10px] uppercase font-bold text-sky-200/75">Omzet</p>
              <p className="text-sm sm:text-base font-extrabold text-white mt-1 break-all">{formatRupiah(rekapBulan.omzet)}</p>
            </div>
            <div className="smara-glass-soft rounded-2xl p-3">
              <p className="text-[10px] uppercase font-bold text-sky-200/75">HPP + Beban</p>
              <p className="text-sm sm:text-base font-extrabold text-amber-200 mt-1 break-all">
                {formatRupiah(rekapBulan.hpp + rekapBulan.pengeluaran + rekapBulan.ops)}
              </p>
            </div>
            <div className="smara-glass-soft rounded-2xl p-3">
              <p className="text-[10px] uppercase font-bold text-sky-200/75">Margin Bersih</p>
              <p className={`text-sm sm:text-base font-extrabold mt-1 break-all ${rekapBulan.laba >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                {formatRupiah(rekapBulan.laba)}
              </p>
            </div>
          </div>
          <p className="text-[11px] text-sky-200/70">Rata-rata omzet per hari: <strong className="text-white">{formatRupiah(rekapBulan.rataOmzet)}</strong></p>

          {rekapHarian.length === 0 ? (
            <p className="text-xs text-sky-200/70 py-6 text-center">Belum ada laporan di bulan ini.</p>
          ) : (
            <div className="space-y-1.5 max-h-[320px] overflow-y-auto pr-1 smara-scroll">
              <div className="grid grid-cols-12 text-[10px] font-bold uppercase tracking-wider text-sky-300/80 px-3">
                <span className="col-span-4">Tanggal</span>
                <span className="col-span-4 text-right">Omzet</span>
                <span className="col-span-4 text-right">Margin Bersih</span>
              </div>
              {rekapHarian.map((d) => (
                <button
                  type="button"
                  key={d.tanggal}
                  onClick={() => setTanggal(d.tanggal)}
                  className={`w-full grid grid-cols-12 items-center px-3 py-2 rounded-xl text-xs transition cursor-pointer text-left ${
                    d.tanggal === tanggal ? 'bg-sky-400/20 border border-sky-300/45' : 'bg-white/5 hover:bg-white/10 border border-transparent'
                  }`}
                >
                  <span className="col-span-4 text-white font-semibold">
                    {new Date(`${d.tanggal}T00:00:00Z`).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', timeZone: 'UTC' })}
                    <span className="text-sky-200/60 font-normal"> • {d.total_qty}</span>
                  </span>
                  <span className="col-span-4 text-right font-mono text-sky-100">{formatRupiah(d.omzet)}</span>
                  <span className={`col-span-4 text-right font-mono font-bold ${d.laba >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {formatRupiah(d.laba)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="xl:col-span-2 smara-glass rounded-3xl p-5 space-y-3">
          <h4 className="font-bold text-white flex items-center gap-2">
            <Trophy className="w-4 h-4 text-amber-300" /> Menu Terlaris Bulan Ini
          </h4>
          {menuTerlaris.length === 0 ? (
            <p className="text-xs text-sky-200/70 py-6 text-center">Belum ada data.</p>
          ) : (
            <div className="space-y-1.5">
              {menuTerlaris.map((m, idx) => (
                <div key={m.produk_id} className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/5 text-xs">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-6 h-6 rounded-full flex items-center justify-center font-extrabold text-[10px] shrink-0 ${
                        idx === 0 ? 'bg-amber-400 text-[#041226]' : idx < 3 ? 'bg-sky-400 text-[#041226]' : 'bg-white/10 text-sky-200'
                      }`}
                    >
                      {idx + 1}
                    </span>
                    <span className="text-white font-semibold truncate">{m.nama_produk}</span>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-mono font-bold text-sky-100">{m.total_qty} terjual</p>
                    <p className="font-mono text-[10px] text-emerald-300">{formatRupiah(m.laba)}</p>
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
