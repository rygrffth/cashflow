'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { KATEGORI_HISTORY_OPTIONS as KATEGORI_OPTIONS } from '@/config/categories';
import { RefreshCw, Trash2, Calendar, Filter, Download, History, Search, CreditCard, Tag, ChevronLeft, ChevronRight } from 'lucide-react';
import CurrencyInput from '@/components/CurrencyInput';
import { getPaydayCycleRange } from '@/lib/gajianUtils';
import { getWIBDateString } from '@/lib/dateUtils';

export default function HistoryPage() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [transactions, setTransactions] = useState<any[]>([]);

  // Filter states
  const [filterType, setFilterType] = useState('Semua');
  const [filterSumber, setFilterSumber] = useState('Semua');
  const [filterKategori, setFilterKategori] = useState('Semua');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMonth, setFilterMonth] = useState(() => getWIBDateString().substring(0, 7)); // YYYY-MM (WIB)
  const [filterDateMode, setFilterDateMode] = useState<'bulan' | 'gajian' | 'range'>('bulan');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [gajianDate, setGajianDate] = useState('25');
  const [gajianCycleOffset, setGajianCycleOffset] = useState(0);

  // Edit Mode States
  const [isEditMode, setIsEditMode] = useState(false);
  const [editedTransactions, setEditedTransactions] = useState<Record<number, any>>({});
  const [isSavingMassal, setIsSavingMassal] = useState(false);

  // Bulk Delete States
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [isDeletingMassal, setIsDeletingMassal] = useState(false);

  const fetchHistory = useCallback(async (isSilent = false) => {
    if (!isSilent) setLoading(true);
    else setRefreshing(true);

    try {
      const { data, error } = await supabase
        .from('transaksi')
        .select('*')
        .order('tanggal', { ascending: false })
        .order('id', { ascending: false });

      if (error) throw error;
      setTransactions(data || []);

      // Fetch settings for payday cycle
      const { data: setts } = await supabase.from('settings').select('*');
      if (setts) {
        const gSet = setts.find(s => s.key === 'tanggal_gajian');
        if (gSet && gSet.value) setGajianDate(gSet.value);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchHistory();
    const handleSaved = () => fetchHistory(true);
    window.addEventListener('transaction-saved', handleSaved);
    return () => window.removeEventListener('transaction-saved', handleSaved);
  }, [fetchHistory]);

  const handleDelete = async (id: number) => {
    if (!confirm('Hapus transaksi ini secara permanen?')) return;

    try {
      // 1. Check if linked to tabungan_id and sync balance
      const targetTxn = transactions.find(t => t.id === id);
      if (targetTxn) {
        let tabId = targetTxn.tabungan_id;
        if (!tabId && (targetTxn.kategori === 'Menabung' || targetTxn.kategori === 'Tarik Tabungan')) {
          const { data: allTabs } = await supabase.from('tabungan').select('id, nama');
          const match = allTabs?.find(tb => (targetTxn.catatan || '').toLowerCase().includes(tb.nama.toLowerCase()));
          if (match) tabId = match.id;
          else if (allTabs && allTabs.length === 1) tabId = allTabs[0].id;
        }

        if (tabId) {
          try {
            const { data: targetTabungan } = await supabase
              .from('tabungan')
              .select('*')
              .eq('id', tabId)
              .single();

            if (targetTabungan) {
              const curTerkumpul = Number(targetTabungan.nominal_terkumpul) || 0;
              const nom = Number(targetTxn.nominal) || 0;
              const isSetor = targetTxn.kategori === 'Menabung' || targetTxn.tipe === 'Pengeluaran';
              const newTerkumpul = isSetor ? Math.max(0, curTerkumpul - nom) : curTerkumpul + nom;
              const newStatus = newTerkumpul >= Number(targetTabungan.target_nominal) ? 'Selesai' : 'Aktif';

              await supabase.from('tabungan').update({
                nominal_terkumpul: newTerkumpul,
                status: newStatus
              }).eq('id', tabId);

              try {
                await supabase.from('transaksi_tabungan').delete().match({
                  tabungan_id: tabId,
                  nominal: nom,
                  tanggal: targetTxn.tanggal
                });
              } catch (subErr) {
                // ignore sub table
              }
            }
          } catch (syncErr) {
            console.warn('Tabungan sync skipped:', syncErr);
          }
        }
      }

      // 2. Check if this is a Transfer Aset transaction (paired transfer between Bank & Cash)
      let pairedTxnId: number | null = null;
      if (targetTxn && (targetTxn.kategori || '').trim().toLowerCase() === 'transfer aset') {
        const isOutbound = targetTxn.tipe === 'Pengeluaran';
        const partnerType = isOutbound ? 'Pemasukan' : 'Pengeluaran';
        const partnerSumber = targetTxn.sumber === 'Bank' ? 'Cash' : 'Bank';
        const targetNom = Number(targetTxn.nominal) || 0;

        // Find the paired transaction on the same date with same nominal
        const partner = transactions.find(t =>
          t.id !== targetTxn.id &&
          (t.kategori || '').trim().toLowerCase() === 'transfer aset' &&
          t.tanggal === targetTxn.tanggal &&
          t.tipe === partnerType &&
          t.sumber === partnerSumber &&
          Number(t.nominal) === targetNom
        );

        if (partner) {
          pairedTxnId = partner.id;
        }
      }

      // Delete target (and its pair if Transfer Aset)
      if (pairedTxnId) {
        const { error } = await supabase.from('transaksi').delete().in('id', [id, pairedTxnId]);
        if (error) throw error;
        setSelectedIds(prev => prev.filter(selectedId => selectedId !== id && selectedId !== pairedTxnId));
      } else {
        const { error } = await supabase.from('transaksi').delete().eq('id', id);
        if (error) throw error;
        setSelectedIds(prev => prev.filter(selectedId => selectedId !== id));
      }
      fetchHistory(true);
    } catch (e) {
      console.error(e);
      alert('Gagal menghapus transaksi');
    }
  };

  const handleCellChange = (id: number, field: string, value: any) => {
    setEditedTransactions(prev => {
      const existing = prev[id] || { ...transactions.find(t => t.id === id) };
      return {
        ...prev,
        [id]: {
          ...existing,
          [field]: value
        }
      };
    });
  };

  const handleSaveAll = async () => {
    const ids = Object.keys(editedTransactions);
    if (ids.length === 0) {
      alert("Tidak ada perubahan untuk disimpan.");
      setIsEditMode(false);
      return;
    }

    setIsSavingMassal(true);
    try {
      const promises = ids.map(async (idStr) => {
        const id = Number(idStr);
        const updatedData = editedTransactions[id];
        const oldTx = transactions.find(t => t.id === id);

        // Validation
        const parsedNominal = Number(updatedData.nominal);
        if (isNaN(parsedNominal) || parsedNominal <= 0) {
          throw new Error(`Nominal untuk transaksi "${updatedData.catatan || updatedData.kategori}" tidak valid.`);
        }

        const oldNominal = Number(oldTx?.nominal || 0);
        const nominalDiff = parsedNominal - oldNominal;

        let tabId = oldTx?.tabungan_id;
        const isSavings = (updatedData.kategori || oldTx?.kategori) === 'Menabung' || (updatedData.kategori || oldTx?.kategori) === 'Tarik Tabungan';

        if (!tabId && isSavings) {
          const { data: allTabs } = await supabase.from('tabungan').select('id, nama');
          const match = allTabs?.find(tb => (updatedData.catatan || oldTx?.catatan || '').toLowerCase().includes(tb.nama.toLowerCase()));
          if (match) tabId = match.id;
          else if (allTabs && allTabs.length === 1) tabId = allTabs[0].id;
        }

        // Sinkron penuh ke target tabungan jika transaksi terkait dengan tabungan
        if (tabId && nominalDiff !== 0) {
          try {
            const { data: targetTabungan } = await supabase
              .from('tabungan')
              .select('*')
              .eq('id', tabId)
              .single();

            if (targetTabungan) {
              const curTerkumpul = Number(targetTabungan.nominal_terkumpul) || 0;
              const isSetor = (updatedData.kategori || oldTx?.kategori) === 'Menabung' || (updatedData.tipe || oldTx?.tipe) === 'Pengeluaran';
              const newTerkumpul = isSetor ? Math.max(0, curTerkumpul + nominalDiff) : Math.max(0, curTerkumpul - nominalDiff);
              const newStatus = newTerkumpul >= Number(targetTabungan.target_nominal) ? 'Selesai' : 'Aktif';

              await supabase.from('tabungan').update({
                nominal_terkumpul: newTerkumpul,
                status: newStatus
              }).eq('id', tabId);
            }
          } catch (syncErr) {
            console.warn('Tabungan sync error on edit:', syncErr);
          }
        }

        // Sinkronisasi pasangan transaksi jika Transfer Aset
        if ((oldTx?.kategori || '').trim().toLowerCase() === 'transfer aset') {
          const isOutbound = oldTx?.tipe === 'Pengeluaran';
          const partnerType = isOutbound ? 'Pemasukan' : 'Pengeluaran';
          const partnerSumber = oldTx?.sumber === 'Bank' ? 'Cash' : 'Bank';

          const partner = transactions.find(t =>
            t.id !== id &&
            (t.kategori || '').trim().toLowerCase() === 'transfer aset' &&
            t.tanggal === oldTx?.tanggal &&
            t.tipe === partnerType &&
            t.sumber === partnerSumber &&
            Number(t.nominal) === oldNominal
          );

          if (partner && !editedTransactions[partner.id]) {
            await supabase.from('transaksi').update({
              nominal: parsedNominal,
              tanggal: updatedData.tanggal,
              tenggat_waktu: ''
            }).eq('id', partner.id);
          }
        }

        const updatePayload: any = {
          tanggal: updatedData.tanggal,
          kategori: updatedData.kategori,
          catatan: updatedData.catatan,
          sumber: updatedData.sumber,
          nominal: parsedNominal,
          tipe: updatedData.tipe,
        };
        if (tabId) {
          updatePayload.tabungan_id = tabId;
        }

        const { error } = await supabase
          .from('transaksi')
          .update(updatePayload)
          .eq('id', id);

        if (error) throw error;
      });

      await Promise.all(promises);
      alert("✅ Berhasil menyimpan semua perubahan!");
      setEditedTransactions({});
      setIsEditMode(false);
      fetchHistory(true);
    } catch (error: any) {
      console.error("Batch update failed:", error);
      alert(`❌ Gagal menyimpan massal: ${error.message || error}`);
    } finally {
      setIsSavingMassal(false);
    }
  };

  const handleBulkDelete = async () => {
    if (deleteConfirmText !== 'KONFIRMASI') {
      alert("Silakan ketik 'KONFIRMASI' untuk memvalidasi penghapusan.");
      return;
    }

    setIsDeletingMassal(true);
    try {
      // 1. Sync tabungan for any linked transactions in selectedIds
      const txnsToSync = transactions.filter(t => selectedIds.includes(t.id));
      for (const tx of txnsToSync) {
        let tabId = tx.tabungan_id;
        if (!tabId && (tx.kategori === 'Menabung' || tx.kategori === 'Tarik Tabungan')) {
          const { data: allTabs } = await supabase.from('tabungan').select('id, nama');
          const match = allTabs?.find(tb => (tx.catatan || '').toLowerCase().includes(tb.nama.toLowerCase()));
          if (match) tabId = match.id;
          else if (allTabs && allTabs.length === 1) tabId = allTabs[0].id;
        }

        if (tabId) {
          try {
            const { data: targetTabungan } = await supabase
              .from('tabungan')
              .select('*')
              .eq('id', tabId)
              .single();

            if (targetTabungan) {
              const curTerkumpul = Number(targetTabungan.nominal_terkumpul) || 0;
              const nom = Number(tx.nominal) || 0;
              const isSetor = tx.kategori === 'Menabung' || tx.tipe === 'Pengeluaran';
              const newTerkumpul = isSetor ? Math.max(0, curTerkumpul - nom) : curTerkumpul + nom;
              const newStatus = newTerkumpul >= Number(targetTabungan.target_nominal) ? 'Selesai' : 'Aktif';

              await supabase.from('tabungan').update({
                nominal_terkumpul: newTerkumpul,
                status: newStatus
              }).eq('id', tabId);
            }
          } catch (syncErr) {
            console.warn('Tabungan bulk sync skipped:', syncErr);
          }
        }
      }

      // 2. Include paired Transfer Aset transactions if user selected one side of transfer
      const finalDeleteIds = new Set<number>(selectedIds);
      for (const tx of txnsToSync) {
        if ((tx.kategori || '').trim().toLowerCase() === 'transfer aset') {
          const isOutbound = tx.tipe === 'Pengeluaran';
          const partnerType = isOutbound ? 'Pemasukan' : 'Pengeluaran';
          const partnerSumber = tx.sumber === 'Bank' ? 'Cash' : 'Bank';
          const targetNom = Number(tx.nominal) || 0;

          const partner = transactions.find(t =>
            t.id !== tx.id &&
            (t.kategori || '').trim().toLowerCase() === 'transfer aset' &&
            t.tanggal === tx.tanggal &&
            t.tipe === partnerType &&
            t.sumber === partnerSumber &&
            Number(t.nominal) === targetNom
          );

          if (partner) {
            finalDeleteIds.add(partner.id);
          }
        }
      }

      const idArrayToDelete = Array.from(finalDeleteIds);
      const { error } = await supabase
        .from('transaksi')
        .delete()
        .in('id', idArrayToDelete);

      if (error) throw error;

      alert(`✅ Berhasil menghapus ${idArrayToDelete.length} transaksi!`);
      setSelectedIds([]);
      setIsDeleteModalOpen(false);
      setDeleteConfirmText('');
      fetchHistory(true);
    } catch (e: any) {
      console.error(e);
      alert(`❌ Gagal menghapus transaksi massal: ${e.message || e}`);
    } finally {
      setIsDeletingMassal(false);
    }
  };

  const handleExportCSV = () => {
    if (filteredData.length === 0) {
      alert("Tidak ada data untuk diekspor.");
      return;
    }

    const headers = ["Tanggal", "Tipe", "Kategori", "Catatan", "Sumber", "Nominal"];
    const rows = filteredData.map(t => [
      t.tanggal || '',
      t.tipe || '',
      t.kategori || '',
      (t.catatan || '').replace(/"/g, '""'),
      t.sumber || '',
      t.nominal || 0
    ]);

    const csvContent = [
      headers.join(','),
      ...rows.map(r => r.map(val => `"${val}"`).join(','))
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    let downloadName = `riwayat_transaksi_${filterMonth || 'semua'}.csv`;
    if (filterDateMode === 'gajian') {
      downloadName = `riwayat_transaksi_siklus_gajian_${activePaydayCycle.startDate}_sd_${activePaydayCycle.endDate}.csv`;
    } else if (filterDateMode === 'range') {
      downloadName = `riwayat_transaksi_${customStartDate || 'awal'}_sd_${customEndDate || 'akhir'}.csv`;
    }
    link.setAttribute("download", downloadName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Active Payday Cycle range based on settings and offset
  const activePaydayCycle = React.useMemo(() => {
    return getPaydayCycleRange(gajianDate, undefined, gajianCycleOffset);
  }, [gajianDate, gajianCycleOffset]);

  // Derived filtered data
  const filteredData = transactions.filter(t => {
    const matchType = filterType === 'Semua' || t.tipe === filterType;

    // Date matching based on filterDateMode
    let matchDate = true;
    if (filterDateMode === 'bulan') {
      matchDate = !filterMonth || (t.tanggal ? t.tanggal.startsWith(filterMonth) : false);
    } else if (filterDateMode === 'gajian') {
      if (t.tanggal) {
        matchDate = t.tanggal >= activePaydayCycle.startDate && t.tanggal <= activePaydayCycle.endDate;
      } else {
        matchDate = false;
      }
    } else {
      if (customStartDate && (!t.tanggal || t.tanggal < customStartDate)) matchDate = false;
      if (customEndDate && (!t.tanggal || t.tanggal > customEndDate)) matchDate = false;
    }

    const matchSumber = filterSumber === 'Semua' || t.sumber === filterSumber;
    const matchKategori = filterKategori === 'Semua' || t.kategori === filterKategori;
    const matchSearch = !searchQuery.trim() ||
      (t.catatan || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (t.kategori || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
      (t.sumber || '').toLowerCase().includes(searchQuery.toLowerCase());
    return matchType && matchDate && matchSumber && matchKategori && matchSearch;
  });

  // Calculate summaries
  // Transfer Aset hanya pemindahan Bank<->Cash, bukan pemasukan/pengeluaran riil
  const summaryData = filteredData.filter(t => (t.kategori || '').trim().toLowerCase() !== 'transfer aset');
  const totalIn = summaryData.filter(t => t.tipe === 'Pemasukan').reduce((sum, t) => sum + Number(t.nominal), 0);
  const totalOut = summaryData.filter(t => t.tipe === 'Pengeluaran').reduce((sum, t) => sum + Number(t.nominal), 0);

  if (loading) {
    return <div className="text-center text-emerald-400 py-20 animate-pulse">Memuat riwayat...</div>;
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">

      {/* Datalist for autocomplete category */}
      <datalist id="kategori-list">
        {KATEGORI_OPTIONS.map(opt => (
          <option key={opt} value={opt} />
        ))}
      </datalist>

      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <History className="w-6 h-6 text-emerald-400" /> Riwayat Transaksi
          </h1>
          <p className="text-sm text-slate-400">Log semua pemasukan, pengeluaran, penarikan, dan aliran dana Anda.</p>
        </div>

        <button
          onClick={() => fetchHistory(true)}
          disabled={refreshing}
          className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-sm flex items-center gap-2 transition disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="glass-card p-4 border-slate-700/50">
          <p className="text-xs text-slate-400 font-semibold mb-1">
            PEMASUKAN {filterSumber !== 'Semua' ? filterSumber.toUpperCase() : ''} {filterDateMode === 'bulan' ? 'BULAN INI' : filterDateMode === 'gajian' ? `SIKLUS GAJIAN (${activePaydayCycle.formattedLabel})` : 'PERIODE TERPILIH'}
          </p>
          <p className="text-xl font-bold text-emerald-400">Rp {totalIn.toLocaleString('id-ID')}</p>
        </div>
        <div className="glass-card p-4 border-slate-700/50">
          <p className="text-xs text-slate-400 font-semibold mb-1">
            PENGELUARAN {filterSumber !== 'Semua' ? filterSumber.toUpperCase() : ''} {filterDateMode === 'bulan' ? 'BULAN INI' : filterDateMode === 'gajian' ? `SIKLUS GAJIAN (${activePaydayCycle.formattedLabel})` : 'PERIODE TERPILIH'}
          </p>
          <p className="text-xl font-bold text-rose-400">Rp {totalOut.toLocaleString('id-ID')}</p>
        </div>
        <div className="glass-card p-4 border-slate-700/50">
          <p className="text-xs text-slate-400 font-semibold mb-1">
            SALDO BERSIH (NET) {filterSumber !== 'Semua' ? filterSumber.toUpperCase() : ''}
          </p>
          <p className={`text-xl font-bold ${totalIn - totalOut >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            Rp {(totalIn - totalOut).toLocaleString('id-ID')}
          </p>
        </div>
      </div>

      {/* Filters & Bulk Operations bar */}
      <div className="glass-card p-4 border-slate-700/50 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {/* Mode Switcher: 3 Modes */}
          <div className="flex items-center bg-slate-900 border border-slate-700 rounded-lg p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setFilterDateMode('bulan')}
              className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${filterDateMode === 'bulan' ? 'bg-emerald-500 text-slate-950 shadow' : 'text-slate-400 hover:text-white'}`}
            >
              🗓️ Per Bulan
            </button>
            <button
              type="button"
              onClick={() => setFilterDateMode('gajian')}
              className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${filterDateMode === 'gajian' ? 'bg-emerald-500 text-slate-950 shadow' : 'text-slate-400 hover:text-white'}`}
            >
              💰 Siklus Gajian
            </button>
            <button
              type="button"
              onClick={() => setFilterDateMode('range')}
              className={`px-2.5 py-1 rounded-md font-semibold transition cursor-pointer ${filterDateMode === 'range' ? 'bg-emerald-500 text-slate-950 shadow' : 'text-slate-400 hover:text-white'}`}
            >
              🔍 Rentang Bebas
            </button>
          </div>

          {/* Date Selector depending on mode */}
          {filterDateMode === 'bulan' ? (
            <div className="flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-slate-400" />
              <input
                type="month"
                value={filterMonth}
                onChange={e => setFilterMonth(e.target.value)}
                onClick={(e) => (e.target as any).showPicker()}
                className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 outline-none w-36 cursor-pointer"
              />
            </div>
          ) : filterDateMode === 'gajian' ? (
            <div className="flex items-center gap-1.5 bg-slate-900/80 border border-emerald-500/30 rounded-lg px-2.5 py-1 text-xs">
              <button
                type="button"
                onClick={() => setGajianCycleOffset(prev => prev + 1)}
                className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded transition cursor-pointer"
                title="Siklus Sebelumnya"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="font-semibold text-emerald-300 px-1 select-none text-[11px] sm:text-xs">
                {activePaydayCycle.formattedLabel}
                {gajianCycleOffset > 0 ? ` (${gajianCycleOffset} siklus lalu)` : ' (Aktif)'}
              </span>
              <button
                type="button"
                onClick={() => setGajianCycleOffset(prev => Math.max(0, prev - 1))}
                disabled={gajianCycleOffset === 0}
                className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded transition cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                title="Siklus Berikutnya"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
              {gajianCycleOffset > 0 && (
                <button
                  type="button"
                  onClick={() => setGajianCycleOffset(0)}
                  className="text-[10px] text-emerald-400 hover:underline ml-1 font-bold cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 bg-slate-900/60 border border-slate-800 rounded-lg p-1">
              <Calendar className="w-4 h-4 text-slate-400 ml-1" />
              <input
                type="date"
                value={customStartDate}
                onChange={e => setCustomStartDate(e.target.value)}
                onClick={(e) => (e.target as any).showPicker()}
                placeholder="Mulai"
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs text-white focus:border-emerald-500 outline-none w-32 cursor-pointer"
              />
              <span className="text-slate-500 text-xs font-semibold">s/d</span>
              <input
                type="date"
                value={customEndDate}
                onChange={e => setCustomEndDate(e.target.value)}
                onClick={(e) => (e.target as any).showPicker()}
                placeholder="Sampai"
                className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs text-white focus:border-emerald-500 outline-none w-32 cursor-pointer"
              />
              {(customStartDate || customEndDate) && (
                <button
                  type="button"
                  onClick={() => { setCustomStartDate(''); setCustomEndDate(''); }}
                  className="text-xs text-slate-400 hover:text-rose-400 px-1 py-0.5 rounded cursor-pointer transition font-bold"
                  title="Reset rentang tanggal"
                >
                  ✕
                </button>
              )}
            </div>
          )}

          {/* Filter Sumber Rekening */}
          <div className="flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-slate-400" />
            <select
              value={filterSumber}
              onChange={e => setFilterSumber(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 outline-none"
            >
              <option value="Semua">Semua Rekening</option>
              <option value="Bank">🏦 Bank</option>
              <option value="Cash">💵 Cash</option>
            </select>
          </div>

          {/* Filter Tipe */}
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-slate-400" />
            <select
              value={filterType}
              onChange={e => setFilterType(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 outline-none"
            >
              <option value="Semua">Semua Tipe</option>
              <option value="Pengeluaran">Pengeluaran</option>
              <option value="Pemasukan">Pemasukan</option>
            </select>
          </div>

          {/* Filter Kategori */}
          <div className="flex items-center gap-2">
            <Tag className="w-4 h-4 text-slate-400" />
            <select
              value={filterKategori}
              onChange={e => setFilterKategori(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 outline-none max-w-[140px]"
            >
              <option value="Semua">Semua Kategori</option>
              {KATEGORI_OPTIONS.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>

          {/* Search Bar */}
          <div className="flex items-center gap-2 flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="Cari catatan, teman, atau kata kunci..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs text-white focus:border-emerald-500 outline-none w-full"
            />
          </div>
        </div>

        {/* Action Buttons Row */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/60 justify-between">
          <div className="text-xs text-slate-400">
            Menampilkan <span className="font-bold text-white">{filteredData.length}</span> transaksi
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Export CSV */}
            <button
              onClick={handleExportCSV}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs flex items-center gap-2 cursor-pointer transition"
            >
              <Download className="w-3.5 h-3.5" /> Export CSV
            </button>

            {/* Toggle Edit Mode */}
            {!isEditMode ? (
              <button
                onClick={() => setIsEditMode(true)}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs flex items-center gap-2 cursor-pointer transition"
              >
                📝 Mode Edit Inline
              </button>
            ) : (
              <div className="flex gap-2">
                <button
                  onClick={handleSaveAll}
                  disabled={isSavingMassal}
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs flex items-center gap-2 justify-center cursor-pointer disabled:opacity-50 transition"
                >
                  {isSavingMassal ? 'Menyimpan...' : '💾 Simpan Massal'}
                </button>
                <button
                  onClick={() => {
                    setEditedTransactions({});
                    setIsEditMode(false);
                  }}
                  className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs flex items-center gap-2 justify-center cursor-pointer transition"
                >
                  ❌ Batal
                </button>
              </div>
            )}

            {/* Hapus Massal Button */}
            {selectedIds.length > 0 && (
              <button
                onClick={() => setIsDeleteModalOpen(true)}
                className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs flex items-center gap-2 justify-center cursor-pointer animate-pulse transition"
              >
                <Trash2 className="w-3.5 h-3.5" /> Hapus Terpilih ({selectedIds.length})
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Data Table */}
      <div className="glass-card overflow-hidden border-slate-700/50">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-slate-300">
            <thead className="bg-slate-900/50 text-xs uppercase text-slate-400">
              <tr>
                <th className="px-4 py-3 text-center w-12">
                  <input
                    type="checkbox"
                    checked={filteredData.length > 0 && selectedIds.length === filteredData.length}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedIds(filteredData.map(t => t.id));
                      } else {
                        setSelectedIds([]);
                      }
                    }}
                    className="accent-emerald-500 rounded border-slate-700 cursor-pointer"
                  />
                </th>
                <th className="px-4 py-3">Tanggal</th>
                <th className="px-4 py-3">Kategori</th>
                <th className="px-4 py-3">Catatan</th>
                <th className="px-4 py-3">Sumber</th>
                <th className="px-4 py-3 text-right">Nominal</th>
                <th className="px-4 py-3 text-center">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {filteredData.length > 0 ? (
                filteredData.map(t => {
                  const isRowEdited = !!editedTransactions[t.id];
                  const rowData = editedTransactions[t.id] || t;

                  return (
                    <tr key={t.id} className="border-b border-slate-800 hover:bg-slate-800/30">
                      {/* Checkbox column */}
                      <td className="px-4 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(t.id)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedIds(prev => [...prev, t.id]);
                            } else {
                              setSelectedIds(prev => prev.filter(id => id !== t.id));
                            }
                          }}
                          className="accent-emerald-500 rounded border-slate-700 cursor-pointer"
                        />
                      </td>

                      {/* Tanggal */}
                      <td className="px-4 py-3 whitespace-nowrap">
                        {isEditMode ? (
                          <input
                            type="date"
                            value={rowData.tanggal}
                            onChange={(e) => handleCellChange(t.id, 'tanggal', e.target.value)}
                            onClick={(e) => (e.target as any).showPicker()}
                            className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-xs text-white focus:border-emerald-500 outline-none w-32 cursor-pointer"
                          />
                        ) : (
                          t.tanggal
                        )}
                      </td>

                      {/* Kategori */}
                      <td className="px-4 py-3">
                        {isEditMode ? (
                          <input
                            type="text"
                            list="kategori-list"
                            value={rowData.kategori}
                            onChange={(e) => handleCellChange(t.id, 'kategori', e.target.value)}
                            className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-xs text-white focus:border-emerald-500 outline-none w-full"
                          />
                        ) : (
                          <span className="px-2 py-1 bg-slate-800 rounded-md text-[10px] font-semibold">
                            {t.kategori}
                          </span>
                        )}
                      </td>

                      {/* Catatan */}
                      <td className="px-4 py-3 max-w-[200px] truncate" title={t.catatan}>
                        {isEditMode ? (
                          <input
                            type="text"
                            value={rowData.catatan}
                            onChange={(e) => handleCellChange(t.id, 'catatan', e.target.value)}
                            className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-xs text-white focus:border-emerald-500 outline-none w-full"
                          />
                        ) : (
                          t.catatan
                        )}
                      </td>

                      {/* Sumber */}
                      <td className="px-4 py-3 text-xs">
                        {isEditMode ? (
                          <select
                            value={rowData.sumber}
                            onChange={(e) => handleCellChange(t.id, 'sumber', e.target.value)}
                            className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 text-xs text-white focus:border-emerald-500 outline-none"
                          >
                            <option value="Bank">Bank</option>
                            <option value="Cash">Cash</option>
                          </select>
                        ) : (
                          t.sumber
                        )}
                      </td>

                      {/* Nominal / Tipe */}
                      <td className="px-4 py-3 text-right">
                        {isEditMode ? (
                          <div className="flex items-center gap-1.5 justify-end">
                            <select
                              value={rowData.tipe}
                              onChange={(e) => handleCellChange(t.id, 'tipe', e.target.value)}
                              className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-[10px] text-white focus:border-emerald-500 outline-none"
                            >
                              <option value="Pengeluaran">Out</option>
                              <option value="Pemasukan">In</option>
                            </select>
                            <CurrencyInput
                              prefix=""
                              placeholder="0"
                              value={rowData.nominal}
                              onChangeValue={(val) => handleCellChange(t.id, 'nominal', val)}
                              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-xs text-white text-right focus:border-emerald-500 outline-none w-28 font-bold"
                            />
                          </div>
                        ) : (
                          <span className={`font-bold ${t.tipe === 'Pengeluaran' ? 'text-rose-400' : 'text-emerald-400'}`}>
                            {t.tipe === 'Pengeluaran' ? '-' : '+'}Rp {Number(t.nominal).toLocaleString('id-ID')}
                          </span>
                        )}
                      </td>

                      {/* Aksi */}
                      <td className="px-4 py-3 text-center">
                        <button
                          onClick={() => handleDelete(t.id)}
                          disabled={isEditMode}
                          className="p-1.5 text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 rounded-md transition disabled:opacity-30 disabled:hover:bg-transparent"
                          title="Hapus"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                    Tidak ada transaksi pada periode ini.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal Konfirmasi Hapus Massal */}
      {isDeleteModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm animate-fadeIn">
          <div className="glass-card p-6 border-slate-700/60 max-w-md w-full mx-4 space-y-4">
            <h3 className="text-lg font-bold text-rose-400 flex items-center gap-2">
              <Trash2 className="w-5 h-5" /> Konfirmasi Hapus Massal
            </h3>
            <p className="text-xs text-slate-300">
              Anda akan menghapus <strong>{selectedIds.length} transaksi</strong> secara permanen. Tindakan ini tidak dapat dibatalkan.
            </p>
            <div className="space-y-2">
              <label className="text-[11px] text-slate-400 font-semibold block">
                Ketik <span className="text-rose-400 font-mono font-bold">KONFIRMASI</span> untuk melanjutkan:
              </label>
              <input
                type="text"
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="KONFIRMASI"
                className="bg-slate-900 border border-slate-700 rounded-lg px-3.5 py-2 text-sm text-white focus:outline-none focus:border-rose-500 w-full font-mono text-center tracking-wider"
              />
            </div>
            <div className="flex gap-3 pt-2">
              <button
                onClick={handleBulkDelete}
                disabled={deleteConfirmText !== 'KONFIRMASI' || isDeletingMassal}
                className="flex-1 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-30 disabled:hover:bg-rose-600 text-white font-bold rounded-lg text-xs transition cursor-pointer"
              >
                {isDeletingMassal ? 'Menghapus...' : 'Hapus Permanen'}
              </button>
              <button
                onClick={() => {
                  setIsDeleteModalOpen(false);
                  setDeleteConfirmText('');
                }}
                className="flex-1 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold rounded-lg text-xs transition cursor-pointer"
              >
                Batal
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
