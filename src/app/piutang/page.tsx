'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { HandCoins, RefreshCw, CheckCircle, Clock, PlusCircle, Calendar, AlertTriangle, ShieldAlert, Pencil, Trash2, Wallet } from 'lucide-react';
import CurrencyInput from '@/components/CurrencyInput';
import { getWIBDateString } from '@/lib/dateUtils';
import { computeFinancialBalances } from '@/lib/balanceUtils';

export default function PiutangPage() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [piutangData, setPiutangData] = useState<any[]>([]);
  const [errorMsg, setErrorMsg] = useState('');

  // Add Piutang Form States
  const [nama, setNama] = useState('');
  const [nominal, setNominal] = useState<string>('');
  const [sumber, setSumber] = useState<'Bank' | 'Cash' | 'E-Wallet'>('Bank');
  const [saldoBank, setSaldoBank] = useState<number>(0);
  const [uangCash, setUangCash] = useState<number>(0);
  const [saldoEwallet, setSaldoEwallet] = useState<number>(0);
  const [tenggat, setTenggat] = useState(() => {
    const nextWeek = new Date();
    nextWeek.setDate(nextWeek.getDate() + 7);
    return getWIBDateString(nextWeek);
  });
  const [catatan, setCatatan] = useState('');
  const [formLoading, setFormLoading] = useState(false);
  const [formError, setFormError] = useState('');
  const [formSuccess, setFormSuccess] = useState('');

  // Pelunasan modal/inline state
  const [lunasTarget, setLunasTarget] = useState<any | null>(null);
  const [sumberKembali, setSumberKembali] = useState<'Bank' | 'Cash' | 'E-Wallet'>('Bank');
  const [editingPiutang, setEditingPiutang] = useState<any | null>(null);

  const fetchPiutang = useCallback(async (isSilent = false) => {
    if (!isSilent) setLoading(true);
    else setRefreshing(true);
    setErrorMsg('');

    try {
      const [piutangRes, txnRes] = await Promise.all([
        supabase.from('piutang').select('*').order('created_at', { ascending: false }),
        supabase.from('transaksi').select('*')
      ]);

      if (piutangRes.error) {
        if (piutangRes.error.code === '42P01') {
          throw new Error('Tabel piutang belum dibuat di Supabase.');
        }
        throw piutangRes.error;
      }
      setPiutangData(piutangRes.data || []);

      if (txnRes.data) {
        const balances = computeFinancialBalances(txnRes.data);
        setSaldoBank(balances.saldoBank);
        setUangCash(balances.uangCash);
        setSaldoEwallet(balances.saldoEwallet);
      }
    } catch (e: any) {
      console.error(e);
      setErrorMsg(e.message || 'Gagal mengambil data piutang.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchPiutang();
  }, [fetchPiutang]);

  const handleAddPiutang = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nama || !nominal || Number(nominal) <= 0) {
      setFormError('⚠️ Isi nama peminjam dan nominal > 0');
      return;
    }

    setFormLoading(true);
    setFormError('');
    setFormSuccess('');

    try {
      const todayStr = getWIBDateString();
      const parsedNominal = Number(nominal);

      // Check balance sufficiency before lending funds
      const available = sumber === 'Bank' ? saldoBank : sumber === 'Cash' ? uangCash : saldoEwallet;
      if (parsedNominal > available) {
        setFormError(`⚠️ Saldo ${sumber} tidak mencukupi untuk meminjamkan piutang!\nSaldo saat ini: Rp ${available.toLocaleString('id-ID')}\nNominal piutang: Rp ${parsedNominal.toLocaleString('id-ID')}`);
        setFormLoading(false);
        return;
      }

      // 1. Insert to 'piutang' table (Lowercase keys, omit non-existent 'tanggal' and 'sumber' columns)
      const newPiutangObj = {
        nama: nama,
        nominal: parsedNominal,
        catatan: catatan,
        status: 'Belum Lunas',
        tenggat: tenggat,
        tanggal_lunas: null
      };

      const { error: piutangErr } = await supabase
        .from('piutang')
        .insert([newPiutangObj]);

      if (piutangErr) throw piutangErr;

      // 2. Insert transaction log to 'transaksi' (lowercase keys, including 'sumber')
      const txnObj = {
        tanggal: todayStr,
        tipe: 'Pengeluaran',
        kategori: 'Piutang',
        nominal: parsedNominal,
        catatan: `Piutang ke ${nama}: ${catatan}`.trim(),
        status: 'Cleared',
        tenggat_waktu: '',
        tanggal_bayar: todayStr,
        sumber: sumber
      };

      const { error: txnErr } = await supabase
        .from('transaksi')
        .insert([txnObj]);

      if (txnErr) throw txnErr;

      setFormSuccess(`✅ Piutang ke ${nama} berhasil dicatat!`);
      setNama('');
      setNominal('');
      setCatatan('');
      fetchPiutang(true);
    } catch (err: any) {
      console.error(err);
      setFormError(`❌ Error: ${err.message}`);
    } finally {
      setFormLoading(false);
    }
  };

  const handleLunas = async () => {
    if (!lunasTarget) return;

    try {
      const todayStr = getWIBDateString();

      // 1. Update piutang status to Lunas (Omit 'sumber' since it doesn't exist in piutang table)
      const { error: piutangErr } = await supabase
        .from('piutang')
        .update({
          status: 'Lunas',
          tanggal_lunas: todayStr
        })
        .eq('id', lunasTarget.id);

      if (piutangErr) throw piutangErr;

      // 2. Insert to transaksi as Pemasukan (lowercase keys, including destination 'sumber')
      const txnObj = {
        tanggal: todayStr,
        tipe: 'Pemasukan',
        kategori: 'Piutang Kembali',
        nominal: Number(lunasTarget.nominal || lunasTarget.Nominal),
        catatan: `Pelunasan Piutang: ${lunasTarget.nama || lunasTarget.Nama}`.trim(),
        status: 'Cleared',
        tenggat_waktu: '',
        tanggal_bayar: todayStr,
        sumber: sumberKembali
      };

      const { error: txnErr } = await supabase
        .from('transaksi')
        .insert([txnObj]);

      if (txnErr) throw txnErr;

      alert(`✅ Berhasil mencatat pelunasan piutang ke ${sumberKembali}!`);
      setLunasTarget(null);
      fetchPiutang(true);
    } catch (err: any) {
      console.error(err);
      alert(`Gagal melunasi: ${err.message}`);
    }
  };

  const handleExtend = async (id: number, currentTenggat: string) => {
    try {
      const baseDate = currentTenggat || getWIBDateString();
      const [y, m, d] = baseDate.split('-').map(Number);
      const nextDate = new Date(Date.UTC(y, m - 1, d + 7));
      const newTenggat = nextDate.toISOString().split('T')[0];

      const { error } = await supabase
        .from('piutang')
        .update({ tenggat: newTenggat })
        .eq('id', id);

      if (error) throw error;
      fetchPiutang(true);
    } catch (err: any) {
      console.error(err);
      alert(`Gagal memperpanjang tenggat: ${err.message}`);
    }
  };

  const handleDelete = async (id: number) => {
    if (!confirm('Hapus piutang ini secara permanen? (Tindakan ini tidak mencatat log transaksi)')) return;

    try {
      const { error } = await supabase.from('piutang').delete().eq('id', id);
      if (error) throw error;
      fetchPiutang(true);
    } catch (err: any) {
      console.error(err);
      alert(`Gagal menghapus: ${err.message}`);
    }
  };

  const handleUpdatePiutang = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPiutang) return;
    try {
      const { error } = await supabase
        .from('piutang')
        .update({
          nama: editingPiutang.nama,
          nominal: Number(editingPiutang.nominal),
          catatan: editingPiutang.catatan,
          tenggat: editingPiutang.tenggat,
          status: editingPiutang.status,
          tanggal_lunas: editingPiutang.tanggal_lunas || null
        })
        .eq('id', editingPiutang.id);

      if (error) throw error;
      setEditingPiutang(null);
      fetchPiutang(true);
    } catch (err: any) {
      console.error(err);
      alert(`Gagal memperbarui data piutang: ${err.message}`);
    }
  };

  // Safe checks for lowercase/uppercase key fallbacks
  const activePiutang = piutangData.filter(p => (p.status || p.Status) === 'Belum Lunas');
  const historyPiutang = piutangData.filter(p => (p.status || p.Status) === 'Lunas');
  const totalActive = activePiutang.reduce((s, i) => s + Number(i.nominal || i.Nominal || 0), 0);

  // Check deadline safely using ISO comparison against WIB date
  const isOverdue = (tenggatStr: string) => {
    if (!tenggatStr) return false;
    return tenggatStr < getWIBDateString();
  };

  const overdueCount = activePiutang.filter(p => isOverdue(p.tenggat || p.Tenggat)).length;

  if (loading) return <div className="text-center text-emerald-400 py-20 animate-pulse">Memuat daftar piutang...</div>;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">

      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <HandCoins className="w-6 h-6 text-emerald-400" /> Tracker Piutang (Pinjaman ke Orang)
          </h1>
          <p className="text-sm text-slate-400">Daftar uang Anda yang dipinjam atau dipegang orang lain.</p>
        </div>

        <button
          onClick={() => fetchPiutang(true)}
          className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-sm flex items-center gap-2 transition"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {errorMsg ? (
        <div className="glass-card p-6 border-rose-500/50 bg-rose-500/10">
          <h3 className="text-rose-400 font-bold mb-2">⚠️ Error Data Piutang</h3>
          <p className="text-sm text-slate-300">{errorMsg}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          <div className="lg:col-span-2 space-y-6">

            {overdueCount > 0 && (
              <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-xl flex items-center gap-3 text-rose-400 text-xs font-bold animate-pulse">
                <AlertTriangle className="w-5 h-5 flex-shrink-0" />
                <span>💸 Perhatian! Ada {overdueCount} piutang aktif yang telah melewati batas waktu (deadline)!</span>
              </div>
            )}

            {/* Active Piutang */}
            <div className="glass-card p-5 border-slate-700/50">
              <h3 className="font-bold text-lg text-emerald-400 mb-4 flex items-center gap-2">
                <Clock className="w-5 h-5" /> Piutang Aktif (Belum Lunas)
              </h3>

              <div className="space-y-3">
                {activePiutang.length > 0 ? (
                  activePiutang.map(p => {
                    const pTenggat = p.tenggat || p.Tenggat || '';
                    const pNama = p.nama || p.Nama || '';
                    const pNominal = p.nominal || p.Nominal || 0;
                    const pCatatan = p.catatan || p.Catatan || '';
                    const pTanggal = p.created_at ? p.created_at.split('T')[0] : (p.tanggal || p.Tanggal || '');
                    const overdue = isOverdue(pTenggat);
                    return (
                      <div key={p.id} className="p-4 bg-slate-900/60 rounded-xl border border-slate-800/80 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3">
                        <div>
                          <p className="font-bold text-slate-100 flex items-center gap-2">
                            {pNama}
                            {overdue && <span className="px-1.5 py-0.5 bg-rose-500/20 text-rose-400 text-[8px] rounded uppercase font-black">Overdue</span>}
                          </p>
                          <p className="text-[11px] text-slate-400 mt-1">
                            Dicatat: {pTanggal} • Deadline: <span className={overdue ? 'text-rose-400 font-bold' : 'text-slate-300 font-semibold'}>{pTenggat}</span>
                          </p>
                          {pCatatan && <p className="text-[10px] text-slate-500 italic mt-1">&ldquo;{pCatatan}&rdquo;</p>}
                        </div>
                        <div className="flex flex-row sm:flex-col items-center sm:items-end justify-between sm:justify-center gap-2">
                          <p className="font-black text-amber-400">Rp {Number(pNominal).toLocaleString('id-ID')}</p>
                          <div className="flex gap-1.5">
                            <button
                              onClick={() => setLunasTarget(p)}
                              className="px-2 py-1 bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-[10px] font-extrabold rounded transition cursor-pointer"
                            >
                              Lunas
                            </button>
                            <button
                              onClick={() => setEditingPiutang(p)}
                              title="Edit"
                              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-bold rounded transition cursor-pointer"
                            >
                              ✏️
                            </button>
                            <button
                              onClick={() => handleExtend(p.id, pTenggat)}
                              title="Perpanjang 7 hari"
                              className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10px] font-bold rounded transition cursor-pointer"
                            >
                              ⏳+
                            </button>
                            <button
                              onClick={() => handleDelete(p.id)}
                              className="px-2 py-1 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-[10px] font-bold rounded transition cursor-pointer"
                            >
                              🗑️
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <p className="text-sm text-slate-500 italic py-4 text-center">Tidak ada piutang aktif.</p>
                )}
              </div>
            </div>

            {/* History Piutang */}
            <div className="glass-card p-5 border-slate-700/50">
              <h3 className="font-bold text-lg text-slate-300 mb-4 flex items-center gap-2">
                <CheckCircle className="w-5 h-5" /> Riwayat Lunas
              </h3>

              <div className="space-y-3">
                {historyPiutang.length > 0 ? (
                  historyPiutang.slice(0, 10).map(p => {
                    const pNama = p.nama || p.Nama || '';
                    const pTanggalLunas = p.tanggal_lunas || p.Tanggal_Lunas || '';
                    const pSumber = p.sumber || p.Sumber || 'Bank/Cash';
                    const pNominal = p.nominal || p.Nominal || 0;
                    return (
                      <div key={p.id} className="p-3 bg-slate-900/30 rounded-xl border border-slate-800 flex justify-between items-center opacity-70 group hover:opacity-100 transition">
                        <div>
                          <p className="font-bold text-slate-300 line-through">{pNama}</p>
                          <p className="text-[10px] text-slate-500">Lunas pada: {pTanggalLunas} {pSumber ? `(Masuk ke ${pSumber})` : ''}</p>
                        </div>
                        <div className="flex items-center gap-3">
                          <p className="font-bold text-emerald-400/70">Rp {Number(pNominal).toLocaleString('id-ID')}</p>
                          <div className="flex gap-1">
                            <button
                              onClick={() => setEditingPiutang(p)}
                              title="Edit"
                              className="p-1 hover:bg-slate-800 rounded text-slate-400 hover:text-emerald-400 transition cursor-pointer text-xs"
                            >
                              ✏️
                            </button>
                            <button
                              onClick={() => handleDelete(p.id)}
                              title="Hapus"
                              className="p-1 hover:bg-slate-800 rounded text-slate-400 hover:text-rose-400 transition cursor-pointer text-xs"
                            >
                              🗑️
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <p className="text-sm text-slate-500 italic py-4 text-center">Belum ada riwayat lunas.</p>
                )}
              </div>
            </div>

          </div>

          <div className="space-y-4">

            {/* Summary */}
            <div className="glass-card p-5 border-amber-500/30 bg-slate-900/10">
              <h3 className="text-sm font-bold text-amber-400 mb-2">Total Piutang</h3>
              <p className="text-3xl font-black text-white">Rp {totalActive.toLocaleString('id-ID')}</p>
              <p className="text-[10px] text-slate-400 mt-2">
                Dana ini tidak dihitung dalam Saldo Cash atau Saldo Bank Anda sampai ditandai Lunas.
              </p>
            </div>

            {/* Add New Piutang Form */}
            <div className="glass-card p-5 border-slate-700/50 space-y-4">
              <h3 className="text-sm font-bold text-slate-200 flex items-center gap-2">
                <PlusCircle className="w-4 h-4 text-emerald-400" /> Catat Piutang Baru
              </h3>

              {formError && <div className="p-2 bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs rounded">{formError}</div>}
              {formSuccess && <div className="p-2 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs rounded">{formSuccess}</div>}

              <form onSubmit={handleAddPiutang} className="space-y-3 text-xs">
                <div className="flex flex-col gap-1">
                  <label className="text-[10px] font-semibold text-slate-400">Nama Peminjam</label>
                  <input
                    type="text"
                    placeholder="Nama orang..."
                    value={nama}
                    onChange={e => setNama(e.target.value)}
                    className="bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white focus:outline-none focus:border-emerald-500 text-xs"
                    required
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <label className="text-[10px] font-semibold text-slate-400">Nominal (Rp)</label>
                  <CurrencyInput
                    placeholder="0"
                    value={nominal}
                    onChangeValue={val => setNominal(val)}
                    className="bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white focus:outline-none focus:border-emerald-500 text-xs font-bold w-full"
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="flex flex-col gap-1">
                    <label className="text-[10px] font-semibold text-slate-400">Sumber Dana</label>
                    <select
                      value={sumber}
                      onChange={e => setSumber(e.target.value as 'Bank' | 'Cash' | 'E-Wallet')}
                      className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-white focus:outline-none"
                    >
                      <option value="Bank">Bank (Rp {saldoBank.toLocaleString('id-ID')})</option>
                      <option value="Cash">Cash (Rp {uangCash.toLocaleString('id-ID')})</option>
                      <option value="E-Wallet">E-Wallet (Rp {saldoEwallet.toLocaleString('id-ID')})</option>
                    </select>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label className="text-[10px] font-semibold text-slate-400">Deadline</label>
                    <input
                      type="date"
                      value={tenggat}
                      onChange={e => setTenggat(e.target.value)}
                      onClick={(e) => (e.target as any).showPicker()}
                      className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-white focus:outline-none focus:border-emerald-500 text-[10px] cursor-pointer"
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <label className="text-[10px] font-semibold text-slate-400">Catatan / Jaminan</label>
                  <textarea
                    placeholder="Catatan opsional..."
                    value={catatan}
                    onChange={e => setCatatan(e.target.value)}
                    className="bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white focus:outline-none focus:border-emerald-500 text-xs min-h-[50px] resize-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={formLoading}
                  className="w-full py-2 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-extrabold rounded-lg flex items-center justify-center gap-1.5 transition mt-2 disabled:opacity-50 cursor-pointer text-xs"
                >
                  {formLoading ? 'Menyimpan...' : '💾 Simpan Piutang'}
                </button>
              </form>
            </div>

          </div>

        </div>
      )}

      {/* Pelunasan Dialog Modal Overlay */}
      {lunasTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fadeIn">
          <div className="glass-card p-6 max-w-sm w-full border-slate-700/50 space-y-4">
            <h3 className="font-bold text-lg text-emerald-400">💰 Konfirmasi Pelunasan</h3>
            <p className="text-xs text-slate-300">
              Piutang dari <strong>{lunasTarget.nama || lunasTarget.Nama}</strong> senilai <strong>Rp {Number(lunasTarget.nominal || lunasTarget.Nominal || 0).toLocaleString('id-ID')}</strong> akan ditandai Lunas.
            </p>

            <div className="flex flex-col gap-1 text-xs">
              <label className="text-[10px] font-semibold text-slate-400">Masuk ke Rekening Mana?</label>
              <select
                value={sumberKembali}
                onChange={e => setSumberKembali(e.target.value as 'Bank' | 'Cash' | 'E-Wallet')}
                className="bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white focus:outline-none"
              >
                <option value="Bank">Bank / ATM</option>
                <option value="Cash">Uang Cash</option>
                <option value="E-Wallet">E-Wallet</option>
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2 text-xs">
              <button
                onClick={() => setLunasTarget(null)}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded"
              >
                Batal
              </button>
              <button
                onClick={handleLunas}
                className="px-3 py-1.5 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded"
              >
                Konfirmasi
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Piutang Modal */}
      {editingPiutang && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 z-50 animate-fadeIn text-sm">
          <div className="glass-card max-w-md w-full p-6 border-slate-700/50 space-y-4">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <h3 className="font-bold text-white flex items-center gap-2">
                <Pencil className="w-4 h-4 text-emerald-400" /> Edit Data Piutang
              </h3>
              <button
                onClick={() => setEditingPiutang(null)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleUpdatePiutang} className="space-y-4">
              <div className="flex flex-col gap-1">
                <label className="text-xs font-semibold text-slate-400">Nama Peminjam</label>
                <input
                  type="text"
                  value={editingPiutang.nama}
                  onChange={e => setEditingPiutang({ ...editingPiutang, nama: e.target.value })}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white outline-none focus:border-emerald-500 text-xs"
                  required
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className="text-xs font-semibold text-slate-400">Nominal (Rp)</label>
                <CurrencyInput
                  placeholder="0"
                  value={editingPiutang.nominal}
                  onChangeValue={val => setEditingPiutang({ ...editingPiutang, nominal: val })}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white outline-none focus:border-emerald-500 text-xs w-full font-bold"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-semibold text-slate-400">Status</label>
                  <select
                    value={editingPiutang.status}
                    onChange={e => setEditingPiutang({ ...editingPiutang, status: e.target.value, tanggal_lunas: e.target.value === 'Lunas' ? new Date().toISOString().split('T')[0] : null })}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white outline-none focus:border-emerald-500 text-xs"
                  >
                    <option value="Belum Lunas">Belum Lunas</option>
                    <option value="Lunas">Lunas</option>
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <label className="text-xs font-semibold text-slate-400">Deadline</label>
                  <input
                    type="date"
                    value={editingPiutang.tenggat || ''}
                    onChange={e => setEditingPiutang({ ...editingPiutang, tenggat: e.target.value })}
                    onClick={(e) => (e.target as any).showPicker()}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white outline-none focus:border-emerald-500 text-xs cursor-pointer"
                  />
                </div>
              </div>

              {editingPiutang.status === 'Lunas' && (
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-semibold text-slate-400">Tanggal Lunas</label>
                  <input
                    type="date"
                    value={editingPiutang.tanggal_lunas || ''}
                    onChange={e => setEditingPiutang({ ...editingPiutang, tanggal_lunas: e.target.value })}
                    onClick={(e) => (e.target as any).showPicker()}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white outline-none focus:border-emerald-500 text-xs cursor-pointer"
                  />
                </div>
              )}

              <div className="flex flex-col gap-1">
                <label className="text-xs font-semibold text-slate-400">Catatan / Jaminan</label>
                <input
                  type="text"
                  value={editingPiutang.catatan || ''}
                  onChange={e => setEditingPiutang({ ...editingPiutang, catatan: e.target.value })}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white outline-none focus:border-emerald-500 text-xs"
                />
              </div>

              <div className="flex gap-2 pt-2 justify-end">
                <button
                  type="button"
                  onClick={() => setEditingPiutang(null)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-xs font-bold transition cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-slate-950 rounded-lg text-xs font-black transition cursor-pointer"
                >
                  Simpan Perubahan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
