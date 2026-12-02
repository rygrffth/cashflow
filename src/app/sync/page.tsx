'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { RefreshCw, CheckCircle, Loader2, HelpCircle, ChevronDown, ChevronUp, ExternalLink, ShieldCheck, Inbox, Check, X, Clock } from 'lucide-react';

import { KATEGORI_SYNC_OPTIONS as CATEGORIES } from '@/config/categories';
import CurrencyInput from '@/components/CurrencyInput';
import {
  PendingGmailTx,
  GmailSyncLastRun,
  fetchGmailQueueState,
  approvePendingTransactions,
  dismissPendingTransactions,
  formatRelativeTimeID
} from '@/lib/gmailSyncQueue';

export default function SyncPage() {
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [showGuide, setShowGuide] = useState(false);

  // Auto-Sync Inbox Queue state
  const [queueLoading, setQueueLoading] = useState(true);
  const [pendingQueue, setPendingQueue] = useState<PendingGmailTx[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [lastRun, setLastRun] = useState<GmailSyncLastRun | null>(null);
  const [selectedQueueIds, setSelectedQueueIds] = useState<string[]>([]);
  const [queueActionLoading, setQueueActionLoading] = useState(false);

  // Sync state (Manual IMAP)
  const [syncEmail, setSyncEmail] = useState('');
  const [syncPassword, setSyncPassword] = useState('');
  const [syncLimit, setSyncLimit] = useState(10);
  const [syncLoading, setSyncLoading] = useState(false);
  const [fetchedRows, setFetchedRows] = useState<any[]>([]);
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [importing, setImporting] = useState(false);

  const loadInboxQueue = useCallback(async () => {
    setQueueLoading(true);
    try {
      const state = await fetchGmailQueueState();
      setPendingQueue(state.queue);
      setDismissedIds(state.dismissed);
      setLastRun(state.lastRun);
      setSelectedQueueIds(state.queue.map(item => item.id));
    } catch (err: any) {
      console.error('Failed to load Gmail queue:', err);
      setErrorMsg(`❌ Gagal memuat antrian Auto-Sync: ${err.message || err}`);
    } finally {
      setQueueLoading(false);
    }
  }, []);

  useEffect(() => {
    loadInboxQueue();
  }, [loadInboxQueue]);

  const handleUpdateQueueItem = (id: string, field: keyof PendingGmailTx, value: any) => {
    setPendingQueue(prev =>
      prev.map(item => (item.id === id ? { ...item, [field]: value } : item))
    );
  };

  const handleToggleQueueSelect = (id: string) => {
    setSelectedQueueIds(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]
    );
  };

  const handleToggleQueueSelectAll = () => {
    if (selectedQueueIds.length === pendingQueue.length) {
      setSelectedQueueIds([]);
    } else {
      setSelectedQueueIds(pendingQueue.map(i => i.id));
    }
  };

  const handleApproveItems = async (items: PendingGmailTx[]) => {
    if (items.length === 0) return;
    setQueueActionLoading(true);
    setSuccessMsg('');
    setErrorMsg('');
    try {
      const { inserted, skipped, remainingQueue } = await approvePendingTransactions(items, pendingQueue);
      setPendingQueue(remainingQueue);
      setSelectedQueueIds(prev => prev.filter(id => remainingQueue.some(r => r.id === id)));
      if (inserted > 0) {
        setSuccessMsg(`✅ ${inserted} transaksi berhasil masuk ke History!${skipped > 0 ? ` (${skipped} sudah ada/duplikat dilewati)` : ''}`);
      } else {
        setSuccessMsg(`ℹ️ ${skipped} transaksi sudah ada di History sebelumnya, antrian dibersihkan.`);
      }
    } catch (err: any) {
      console.error(err);
      setErrorMsg(`❌ Gagal mengonfirmasi transaksi: ${err.message || err}`);
    } finally {
      setQueueActionLoading(false);
    }
  };

  const handleDismissItems = async (items: PendingGmailTx[]) => {
    if (items.length === 0) return;
    setQueueActionLoading(true);
    setSuccessMsg('');
    setErrorMsg('');
    try {
      const { remainingQueue, updatedDismissed } = await dismissPendingTransactions(
        items,
        pendingQueue,
        dismissedIds
      );
      setPendingQueue(remainingQueue);
      setDismissedIds(updatedDismissed);
      setSelectedQueueIds(prev => prev.filter(id => remainingQueue.some(r => r.id === id)));
      setSuccessMsg(`🗑️ ${items.length} transaksi diabaikan dan tidak akan masuk History.`);
    } catch (err: any) {
      console.error(err);
      setErrorMsg(`❌ Gagal mengabaikan transaksi: ${err.message || err}`);
    } finally {
      setQueueActionLoading(false);
    }
  };

  // Load credentials on mount (email from localStorage, password from sessionStorage for security)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      setSyncEmail(localStorage.getItem('syncEmail') || '');
      const savedPass = sessionStorage.getItem('syncPassword') || localStorage.getItem('syncPassword') || '';
      setSyncPassword(savedPass);
      // Migrate password from localStorage to sessionStorage if still present
      if (localStorage.getItem('syncPassword')) {
        localStorage.removeItem('syncPassword');
        if (savedPass) {
          sessionStorage.setItem('syncPassword', savedPass);
        }
      }
    }
  }, []);

  const handleFetchSync = async () => {
    if (!syncEmail || !syncPassword) {
      setErrorMsg('⚠️ Isi email dan password Gmail terlebih dahulu!');
      return;
    }
    setSyncLoading(true);
    setSuccessMsg('');
    setErrorMsg('');
    setFetchedRows([]);

    // Save email to localStorage and password to sessionStorage for security
    if (typeof window !== 'undefined') {
      localStorage.setItem('syncEmail', syncEmail);
      sessionStorage.setItem('syncPassword', syncPassword);
    }

    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: syncEmail,
          pass: syncPassword,
          limit: syncLimit
        })
      });
      const data = await res.json();
      if (!data.success) {
        throw new Error(data.error || 'Gagal sinkronisasi');
      }
      
      const rows = data.data || [];
      setFetchedRows(rows);
      setSelectedIndices(rows.map((_: any, i: number) => i)); // select all by default
      
      if (rows.length === 0) {
        setSuccessMsg('Tidak ada transaksi baru yang ditemukan.');
      } else {
        setSuccessMsg(`✅ Ditemukan ${rows.length} data transaksi!`);
      }
    } catch (e: any) {
      console.error(e);
      setErrorMsg(`❌ Gagal menarik data: ${e.message || 'Error tidak diketahui'}`);
    } finally {
      setSyncLoading(false);
    }
  };

  const handleImport = async () => {
    if (selectedIndices.length === 0) return;
    setImporting(true);
    setSuccessMsg('');
    setErrorMsg('');

    try {
      const rowsToImport = fetchedRows.filter((_, idx) => selectedIndices.includes(idx));
      
      // Fetch existing transactions with only required columns to optimize payload
      const { data: existingTx, error: fetchErr } = await supabase
        .from('transaksi')
        .select('nominal, tanggal, catatan');
        
      if (fetchErr) throw fetchErr;
      
      const newRows = [];
      let skippedCount = 0;
      
      for (const row of rowsToImport) {
        const rowCatatanClean = (row.catatan || '').toLowerCase().trim();
        const prefixMatchLength = Math.min(rowCatatanClean.length, 30);
        const rowPrefix = rowCatatanClean.slice(0, prefixMatchLength);

        const isDup = (existingTx || []).some(tx => {
          if (Number(tx.nominal) !== Number(row.nominal)) return false;
          if (tx.tanggal !== row.tanggal) return false;
          const txCatatanClean = (tx.catatan || '').toLowerCase().trim();
          if (!rowPrefix || !txCatatanClean) return true;
          return txCatatanClean.includes(rowPrefix) || rowCatatanClean.includes(txCatatanClean.slice(0, prefixMatchLength));
        });
        
        if (!isDup) {
          newRows.push({
            tanggal: row.tanggal,
            tipe: row.tipe,
            kategori: row.kategori,
            nominal: Number(row.nominal),
            catatan: row.catatan,
            status: row.status,
            tenggat_waktu: '',
            tanggal_bayar: row.tanggal_bayar,
            sumber: 'Bank',
            titipan: 0
          });
        } else {
          skippedCount++;
        }
      }

      if (newRows.length > 0) {
        const { error } = await supabase.from('transaksi').insert(newRows);
        if (error) throw error;
        
        setSuccessMsg(`✅ Berhasil mengimpor ${newRows.length} transaksi!${skippedCount > 0 ? ` (Melewati ${skippedCount} data terduplikat)` : ''}`);
      } else {
        setSuccessMsg(`ℹ️ Semua transaksi (${skippedCount}) yang dipilih sudah terdaftar di database (terduplikat).`);
      }
      
      setFetchedRows([]);
      setSelectedIndices([]);
    } catch (e: any) {
      console.error(e);
      setErrorMsg(`❌ Gagal menyimpan data: ${e.message || 'Error tidak diketahui'}`);
    } finally {
      setImporting(false);
    }
  };

  const handleToggleRow = (idx: number) => {
    setSelectedIndices(prev => 
      prev.includes(idx) ? prev.filter(i => i !== idx) : [...prev, idx]
    );
  };

  const handleToggleAll = () => {
    if (selectedIndices.length === fetchedRows.length) {
      setSelectedIndices([]);
    } else {
      setSelectedIndices(fetchedRows.map((_, i) => i));
    }
  };

  const handleUpdateRow = (idx: number, field: string, value: any) => {
    setFetchedRows(prev => 
      prev.map((row, i) => i === idx ? { ...row, [field]: value } : row)
    );
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      
      <div className="flex items-center gap-2 mb-8">
        <RefreshCw className="w-6 h-6 text-emerald-400" />
        <h1 className="text-2xl font-bold text-white">Sinkronisasi Transaksi</h1>
      </div>

      {successMsg && <div className="text-xs font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 p-3 rounded-xl">{successMsg}</div>}
      {errorMsg && <div className="text-xs font-bold text-rose-400 bg-rose-500/10 border border-rose-500/20 p-3 rounded-xl">{errorMsg}</div>}

      {/* SECTION KHUSUS: INBOX AUTO-SYNC GMAIL (MENUNGGU KONFIRMASI) */}
      <div className="glass-card p-6 border-emerald-500/30 space-y-5 relative overflow-hidden">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <Inbox className="w-5 h-5 text-emerald-400" />
              <h2 className="text-lg font-bold text-white">Inbox Auto-Sync Gmail</h2>
              {pendingQueue.length > 0 ? (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30 animate-pulse">
                  {pendingQueue.length} Perlu Konfirmasi
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                  Semua Terkonfirmasi
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              Transaksi dari GitHub Actions masuk ke sini terlebih dahulu. Edit kategori/catatan bila perlu, lalu konfirmasi untuk memasukkan ke History &amp; Saldo.
            </p>
          </div>

          <div className="flex items-center gap-2 self-end md:self-auto">
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900/80 border border-slate-800 text-[11px] text-slate-400">
              <Clock className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                Auto-Sync terakhir: <strong className="text-slate-200">{formatRelativeTimeID(lastRun?.timestamp)}</strong>
              </span>
            </div>
            <button
              type="button"
              onClick={loadInboxQueue}
              disabled={queueLoading}
              className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-emerald-400 transition cursor-pointer disabled:opacity-50"
              title="Muat ulang Inbox Auto-Sync"
            >
              <RefreshCw className={`w-4 h-4 ${queueLoading ? 'animate-spin text-emerald-400' : ''}`} />
            </button>
          </div>
        </div>

        {queueLoading ? (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
            <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
            <span>Memuat antrian transaksi Gmail...</span>
          </div>
        ) : pendingQueue.length === 0 ? (
          <div className="py-8 px-4 rounded-xl bg-slate-900/40 border border-slate-800/80 text-center space-y-1.5">
            <p className="text-sm font-bold text-slate-200">✨ Inbox bersih! Tidak ada transaksi menunggu konfirmasi.</p>
            <p className="text-xs text-slate-400">
              GitHub Actions mengecek notifikasi bank (Mandiri Livin&apos; &amp; BNI wondr) otomatis setiap 30 menit.
              {lastRun && ` Terakhir dicek: ${lastRun.parsed} email terbaca, ${lastRun.queued} baru masuk antrian.`}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="overflow-x-auto rounded-xl border border-slate-800/80">
              <table className="w-full text-left border-collapse text-xs text-slate-300">
                <thead>
                  <tr className="bg-slate-900/90 text-slate-400 font-semibold border-b border-slate-800">
                    <th className="p-3 w-10 text-center">
                      <input
                        type="checkbox"
                        checked={pendingQueue.length > 0 && selectedQueueIds.length === pendingQueue.length}
                        onChange={handleToggleQueueSelectAll}
                        className="rounded bg-slate-950 border-slate-700 text-emerald-500 focus:ring-0 w-3.5 h-3.5 cursor-pointer"
                      />
                    </th>
                    <th className="p-3">Tanggal</th>
                    <th className="p-3">Tipe</th>
                    <th className="p-3">Kategori</th>
                    <th className="p-3">Nominal (Rp)</th>
                    <th className="p-3">Catatan</th>
                    <th className="p-3 text-right">Aksi Cepat</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {pendingQueue.map((item) => {
                    const isChecked = selectedQueueIds.includes(item.id);
                    return (
                      <tr key={item.id} className={`hover:bg-slate-800/25 transition-colors ${isChecked ? 'bg-emerald-500/[0.03]' : ''}`}>
                        <td className="p-3 text-center">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleQueueSelect(item.id)}
                            className="rounded bg-slate-950 border-slate-700 text-emerald-500 focus:ring-0 w-3.5 h-3.5 cursor-pointer"
                          />
                        </td>
                        <td className="p-3">
                          <input
                            type="date"
                            value={item.tanggal}
                            onChange={e => handleUpdateQueueItem(item.id, 'tanggal', e.target.value)}
                            className="bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs w-[118px] focus:outline-none focus:border-emerald-500"
                          />
                        </td>
                        <td className="p-3">
                          <select
                            value={item.tipe}
                            onChange={e => handleUpdateQueueItem(item.id, 'tipe', e.target.value)}
                            className={`bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-xs font-semibold focus:outline-none focus:border-emerald-500 ${
                              item.tipe === 'Pemasukan' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            <option value="Pengeluaran">Pengeluaran</option>
                            <option value="Pemasukan">Pemasukan</option>
                          </select>
                        </td>
                        <td className="p-3">
                          <select
                            value={item.kategori}
                            onChange={e => handleUpdateQueueItem(item.id, 'kategori', e.target.value)}
                            className="bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-white text-xs focus:outline-none focus:border-emerald-500"
                          >
                            {CATEGORIES.map(cat => (
                              <option key={cat} value={cat}>{cat}</option>
                            ))}
                          </select>
                        </td>
                        <td className="p-3">
                          <CurrencyInput
                            prefix=""
                            placeholder="0"
                            value={String(item.nominal)}
                            onChangeValue={val => handleUpdateQueueItem(item.id, 'nominal', Number(val) || 0)}
                            className="bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs w-[115px] font-bold focus:outline-none focus:border-emerald-500"
                          />
                        </td>
                        <td className="p-3 min-w-[200px]">
                          <input
                            type="text"
                            value={item.catatan}
                            onChange={e => handleUpdateQueueItem(item.id, 'catatan', e.target.value)}
                            className="bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs w-full focus:outline-none focus:border-emerald-500"
                          />
                        </td>
                        <td className="p-3">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={queueActionLoading}
                              onClick={() => handleApproveItems([item])}
                              className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500 text-emerald-400 hover:text-slate-950 border border-emerald-500/30 font-bold text-[11px] flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
                              title="Konfirmasi & masukkan ke History"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Masuk</span>
                            </button>
                            <button
                              type="button"
                              disabled={queueActionLoading}
                              onClick={() => handleDismissItems([item])}
                              className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500 text-rose-400 hover:text-white border border-rose-500/30 transition cursor-pointer disabled:opacity-50"
                              title="Abaikan transaksi ini (tidak masuk History)"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3 pt-1">
              <p className="text-[11px] text-slate-400">
                Terpilih: <strong className="text-white">{selectedQueueIds.length}</strong> dari {pendingQueue.length} transaksi
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  disabled={queueActionLoading || selectedQueueIds.length === 0}
                  onClick={() => handleDismissItems(pendingQueue.filter(i => selectedQueueIds.includes(i.id)))}
                  className="px-4 py-2 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-xs font-bold transition flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Abaikan ({selectedQueueIds.length})</span>
                </button>
                <button
                  type="button"
                  disabled={queueActionLoading || selectedQueueIds.length === 0}
                  onClick={() => handleApproveItems(pendingQueue.filter(i => selectedQueueIds.includes(i.id)))}
                  className="px-5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold transition flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer shadow-[0_2px_10px_rgba(16,185,129,0.25)]"
                >
                  {queueActionLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle className="w-4 h-4" />
                  )}
                  <span>Masukkan ({selectedQueueIds.length}) ke History</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="glass-card p-6 border-slate-700/50 space-y-6">
        <div>
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 mb-2">
            <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2">
              <RefreshCw className="w-5 h-5 text-emerald-400" /> Integrasi Layanan Data (Gmail IMAP)
            </h2>
            <button
              type="button"
              onClick={() => setShowGuide(!showGuide)}
              className="text-xs text-emerald-400 hover:text-emerald-300 font-bold flex items-center gap-1.5 py-1 px-3 bg-emerald-500/10 hover:bg-emerald-500/20 rounded-lg transition border border-emerald-500/30 cursor-pointer"
            >
              <HelpCircle className="w-3.5 h-3.5" />
              <span>Panduan Setting IMAP</span>
              {showGuide ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
          <p className="text-xs text-slate-400 mb-6 leading-relaxed">
            Hubungkan akun Gmail Anda untuk melakukan sinkronisasi otomatis notifikasi transaksi dari bank (didukung: <strong>Livin&apos; by Mandiri</strong> &amp; <strong>wondr by BNI</strong>).
          </p>

          {showGuide && (
            <div className="mb-6 p-4 rounded-xl bg-slate-950/60 border border-slate-800 space-y-3 text-xs text-slate-300 animate-fadeIn">
              <h3 className="font-bold text-white text-sm flex items-center gap-2 text-emerald-400">
                <ShieldCheck className="w-4 h-4" /> 3 Langkah Mengaktifkan IMAP & App Password:
              </h3>
              
              <div className="space-y-3 pl-1 pt-1">
                <div className="flex gap-2.5 items-start">
                  <span className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 font-bold flex items-center justify-center text-[11px] flex-shrink-0 mt-0.5">1</span>
                  <div>
                    <strong className="text-slate-100">Aktifkan IMAP di Pengaturan Gmail:</strong>
                    <p className="text-slate-400 text-[11px] mt-0.5">
                      Buka Gmail di browser &rarr; Klik ikon gerigi (Setelan) kanan atas &rarr; <em>Lihat semua setelan</em> &rarr; Masuk ke tab <strong>Penerusan dan POP/IMAP</strong> &rarr; Pilih <strong>Aktifkan IMAP</strong> &rarr; Klik <em>Simpan Perubahan</em> di bagian bawah.
                    </p>
                  </div>
                </div>

                <div className="flex gap-2.5 items-start">
                  <span className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 font-bold flex items-center justify-center text-[11px] flex-shrink-0 mt-0.5">2</span>
                  <div>
                    <strong className="text-slate-100">Pastikan Verifikasi 2 Langkah (2FA) Google Aktif:</strong>
                    <p className="text-slate-400 text-[11px] mt-0.5">
                      Google mewajibkan Verifikasi 2 Langkah aktif untuk membuat App Password. Cek statusnya di menu Keamanan Akun Google Anda.
                    </p>
                  </div>
                </div>

                <div className="flex gap-2.5 items-start">
                  <span className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 font-bold flex items-center justify-center text-[11px] flex-shrink-0 mt-0.5">3</span>
                  <div>
                    <strong className="text-slate-100">Buat Sandi Aplikasi (App Password 16 Digit):</strong>
                    <p className="text-slate-400 text-[11px] mt-0.5">
                      Buka link pembuatan sandi aplikasi Google:{' '}
                      <a 
                        href="https://myaccount.google.com/apppasswords" 
                        target="_blank" 
                        rel="noreferrer"
                        className="text-emerald-400 underline font-semibold hover:text-emerald-300 inline-flex items-center gap-1"
                      >
                        myaccount.google.com/apppasswords <ExternalLink className="w-3 h-3" />
                      </a>
                    </p>
                    <p className="text-slate-400 text-[11px] mt-1">
                      Ketik nama aplikasi (misal: <strong>Cashflow</strong>) &rarr; Klik <em>Buat</em> &rarr; Salin kode <strong>16 karakter</strong> yang muncul (misal: <code>abcd efgh ijkl mnop</code>) lalu tempelkan ke kolom <strong>Kode Otorisasi (App Password)</strong> di bawah.
                    </p>
                  </div>
                </div>
              </div>

              <div className="p-2.5 bg-amber-500/10 border border-amber-500/20 rounded-lg text-[11px] text-amber-300 flex items-center gap-2">
                <span>💡</span>
                <span><strong>Catatan Keamanan:</strong> Jangan gunakan kata sandi utama akun Google Anda. Selalu gunakan App Password (16 digit) demi keamanan akun Anda.</span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-slate-400">Email Akun</label>
              <input
                type="email"
                placeholder="user@gmail.com"
                value={syncEmail}
                onChange={e => setSyncEmail(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-500 text-sm"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-slate-400">Kode Otorisasi (App Password)</label>
              <input
                type="password"
                placeholder="xxxx xxxx xxxx xxxx"
                value={syncPassword}
                onChange={e => setSyncPassword(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-500 text-sm"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-semibold text-slate-400">Batas Penarikan (1 - 50)</label>
              <input
                type="number"
                min="1"
                max="50"
                value={syncLimit}
                onChange={e => setSyncLimit(Number(e.target.value))}
                className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-emerald-500 text-sm"
              />
            </div>
          </div>

          <div className="mt-4 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <p className="text-[10px] text-slate-400 italic">
              *Catatan: Pastikan protokol IMAP aktif pada akun Anda dan gunakan kode sandi aplikasi (App Password).
            </p>
            <button
              onClick={handleFetchSync}
              disabled={syncLoading}
              className="w-full sm:w-auto bg-slate-800 hover:bg-slate-700 text-emerald-400 font-bold px-6 py-2.5 rounded-lg text-sm transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer border border-slate-700"
            >
              {syncLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                  Menghubungkan...
                </>
              ) : (
                <>
                  <RefreshCw className="w-4 h-4 text-emerald-400" />
                  Hubungkan & Sinkronisasi
                </>
              )}
            </button>
          </div>
        </div>

        {/* Fetch result preview table */}
        {fetchedRows.length > 0 && (
          <div className="border-t border-slate-800/80 pt-6 space-y-4">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
              <h3 className="text-sm font-bold text-white">📋 Preview Transaksi Hasil Sinkronisasi</h3>
              <p className="text-xs text-slate-400">Pilih dan sesuaikan data sebelum disimpan ke database</p>
            </div>

            <div className="overflow-x-auto rounded-lg border border-slate-800/80">
              <table className="w-full text-left border-collapse text-xs text-slate-300">
                <thead>
                  <tr className="bg-slate-900 text-slate-400 font-semibold border-b border-slate-800">
                    <th className="p-3 w-10 text-center">
                      <input
                        type="checkbox"
                        checked={selectedIndices.length === fetchedRows.length}
                        onChange={handleToggleAll}
                        className="rounded bg-slate-950 border-slate-850 text-emerald-500 focus:ring-0 w-3.5 h-3.5"
                      />
                    </th>
                    <th className="p-3">Tanggal</th>
                    <th className="p-3">Tipe</th>
                    <th className="p-3">Kategori</th>
                    <th className="p-3">Nominal (Rp)</th>
                    <th className="p-3">Catatan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {fetchedRows.map((row, idx) => {
                    const isSelected = selectedIndices.includes(idx);
                    return (
                      <tr key={idx} className={`hover:bg-slate-800/20 transition-colors ${isSelected ? 'bg-slate-800/10' : ''}`}>
                        <td className="p-3 text-center">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleRow(idx)}
                            className="rounded bg-slate-950 border-slate-850 text-emerald-500 focus:ring-0 w-3.5 h-3.5"
                          />
                        </td>
                        <td className="p-3">
                          <input
                            type="date"
                            value={row.tanggal}
                            onChange={e => handleUpdateRow(idx, 'tanggal', e.target.value)}
                            onClick={(e) => (e.target as any).showPicker()}
                            className="bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs w-[110px] focus:outline-none focus:border-emerald-500 cursor-pointer"
                          />
                        </td>
                        <td className="p-3">
                          <select
                            value={row.tipe}
                            onChange={e => handleUpdateRow(idx, 'tipe', e.target.value)}
                            className="bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-white text-xs focus:outline-none focus:border-emerald-500"
                          >
                            <option value="Pengeluaran">Pengeluaran</option>
                            <option value="Pemasukan">Pemasukan</option>
                          </select>
                        </td>
                        <td className="p-3">
                          <select
                            value={row.kategori}
                            onChange={e => handleUpdateRow(idx, 'kategori', e.target.value)}
                            className="bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-white text-xs focus:outline-none focus:border-emerald-500"
                          >
                            {CATEGORIES.map(cat => (
                              <option key={cat} value={cat}>{cat}</option>
                            ))}
                          </select>
                        </td>
                        <td className="p-3">
                          <CurrencyInput
                            prefix=""
                            placeholder="0"
                            value={row.nominal}
                            onChangeValue={val => handleUpdateRow(idx, 'nominal', val)}
                            className="bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs w-[110px] font-semibold focus:outline-none focus:border-emerald-500"
                          />
                        </td>
                        <td className="p-3">
                          <input
                            type="text"
                            value={row.catatan}
                            onChange={e => handleUpdateRow(idx, 'catatan', e.target.value)}
                            className="bg-slate-900 border border-slate-800 rounded px-2 py-1 text-white text-xs w-full max-w-[400px] focus:outline-none focus:border-emerald-500"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end gap-3 mt-4">
              <button
                onClick={() => setFetchedRows([])}
                className="px-4 py-2 border border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-400 rounded-lg text-xs font-semibold cursor-pointer"
              >
                Batal
              </button>
              <button
                onClick={handleImport}
                disabled={importing || selectedIndices.length === 0}
                className="bg-emerald-500 hover:bg-emerald-600 text-slate-950 px-6 py-2.5 rounded-lg text-xs font-bold transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer shadow-[0_2px_8px_rgba(16,185,129,0.2)]"
              >
                {importing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
                    Mengimpor data...
                  </>
                ) : (
                  <>
                    <CheckCircle className="w-4 h-4" />
                    Simpan ({selectedIndices.length}) Transaksi Pilihan
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

    </div>
  );
}
