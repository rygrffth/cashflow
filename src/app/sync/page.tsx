'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '@/lib/supabase';
import { RefreshCw, CheckCircle, Loader2, HelpCircle, ChevronDown, ChevronUp, ExternalLink, ShieldCheck, Inbox, Check, X, Clock, Sparkles, Trash2, Plus, Wallet, Mail } from 'lucide-react';

import { KATEGORI_SYNC_OPTIONS as CATEGORIES } from '@/config/categories';
import CurrencyInput from '@/components/CurrencyInput';
import {
  PendingGmailTx,
  GmailSyncLastRun,
  GmailMerchantRule,
  WalletSource,
  fetchGmailQueueState,
  approvePendingTransactions,
  dismissPendingTransactions,
  saveMerchantRules,
  saveEwalletTopupMode,
  applyMerchantRulesToRow,
  extractMerchantKeyword,
  formatRelativeTimeID,
  notifyGmailQueueChanged
} from '@/lib/gmailSyncQueue';

export default function SyncPage() {
  const [successMsg, setSuccessMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [showGuide, setShowGuide] = useState(false);

  // Auto-Sync Inbox Queue & Merchant Rules state
  const [queueLoading, setQueueLoading] = useState(true);
  const [pendingQueue, setPendingQueue] = useState<PendingGmailTx[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [lastRun, setLastRun] = useState<GmailSyncLastRun | null>(null);
  const [selectedQueueIds, setSelectedQueueIds] = useState<string[]>([]);
  const [queueActionLoading, setQueueActionLoading] = useState(false);
  const [autoSyncing, setAutoSyncing] = useState(false);
  const [autoSyncEnvMissing, setAutoSyncEnvMissing] = useState(false);
  const initialAutoSyncTriggered = useRef(false);

  // Merchant Rules & E-Wallet Mode
  const [merchantRules, setMerchantRules] = useState<GmailMerchantRule[]>([]);
  const [ewalletTopupAsTransfer, setEwalletTopupAsTransfer] = useState(true);
  const [showRulesPanel, setShowRulesPanel] = useState(true);
  const [savingRules, setSavingRules] = useState(false);
  const [ruleKeyword, setRuleKeyword] = useState('');
  const [ruleTipe, setRuleTipe] = useState<'Pengeluaran' | 'Pemasukan' | 'Transfer'>('Pengeluaran');
  const [ruleKategori, setRuleKategori] = useState(CATEGORIES[0] || 'Makan');
  const [ruleTujuan, setRuleTujuan] = useState<WalletSource>('E-Wallet');
  const [ruleCustomCatatan, setRuleCustomCatatan] = useState('');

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
      const normalizedQueue = state.queue.map(item => applyMerchantRulesToRow(item, state.rules));
      setPendingQueue(normalizedQueue);
      setDismissedIds(state.dismissed);
      setLastRun(state.lastRun);
      setMerchantRules(state.rules);
      setEwalletTopupAsTransfer(state.ewalletTopupAsTransfer);
      setSelectedQueueIds(normalizedQueue.map(item => item.id));
    } catch (err: any) {
      console.error('Failed to load Gmail queue:', err);
      setErrorMsg(`❌ Gagal memuat antrian Auto-Sync: ${err.message || err}`);
    } finally {
      setQueueLoading(false);
    }
  }, []);

  const handleTriggerAutoSync = useCallback(async (force = true, overrideEmail?: string, overridePass?: string) => {
    setAutoSyncing(true);
    if (force) {
      setSuccessMsg('');
      setErrorMsg('');
    }
    try {
      const res = await fetch('/api/auto-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          force,
          ...(overrideEmail?.trim() ? { email: overrideEmail.trim() } : {}),
          ...(overridePass?.trim() ? { pass: overridePass.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Gagal menjalankan Auto-Sync Gmail');
      }

      if (data.configured === false) {
        setAutoSyncEnvMissing(true);
        if (force) {
          setErrorMsg('⚠️ GMAIL_USER / GMAIL_APP_PASSWORD belum diatur di Environment Variables Netlify/Vercel (atau isi Email & App Password pada form di bawah terlebih dahulu).');
        }
        return;
      }

      setAutoSyncEnvMissing(false);
      if (force || !data.skippedCooldown) {
        await loadInboxQueue();
        notifyGmailQueueChanged();
      }

      if (force) {
        if (data.queued > 0) {
          setSuccessMsg(`✅ Auto-Sync berhasil! ${data.queued} transaksi baru masuk ke Inbox Konfirmasi.`);
        } else {
          setSuccessMsg(`✨ Gmail sudah dicek (${data.parsed ?? 0} email terbaca). Tidak ada transaksi baru.`);
        }
      }
    } catch (err: any) {
      if (force) {
        setErrorMsg(`❌ Auto-Sync Gmail gagal: ${err.message || err}`);
      }
    } finally {
      setAutoSyncing(false);
    }
  }, [loadInboxQueue]);

  useEffect(() => {
    loadInboxQueue();
    if (!initialAutoSyncTriggered.current) {
      initialAutoSyncTriggered.current = true;
      handleTriggerAutoSync(false);
    }
  }, [loadInboxQueue, handleTriggerAutoSync]);

  const handleUpdateQueueItem = (id: string, field: keyof PendingGmailTx, value: any) => {
    setPendingQueue(prev =>
      prev.map(item => {
        if (item.id !== id) return item;
        const next: PendingGmailTx = { ...item, [field]: value };
        if (field === 'tipe') {
          if (value === 'Transfer') {
            next.kategori = 'Transfer Aset';
            next.tujuan_sumber = next.tujuan_sumber && next.tujuan_sumber !== next.sumber ? next.tujuan_sumber : 'E-Wallet';
          } else if (next.kategori === 'Transfer Aset') {
            next.kategori = 'Lainnya';
            delete next.tujuan_sumber;
          }
        }
        return next;
      })
    );
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanKw = ruleKeyword.trim();
    if (!cleanKw) return;

    setSavingRules(true);
    setSuccessMsg('');
    setErrorMsg('');
    try {
      const newRule: GmailMerchantRule = {
        id: `rule-${Date.now()}`,
        keyword: cleanKw,
        kategori: ruleTipe === 'Transfer' ? 'Transfer Aset' : ruleKategori,
        tipe: ruleTipe,
        ...(ruleTipe === 'Transfer' ? { sumber: 'Bank' as WalletSource, tujuan_sumber: ruleTujuan } : {}),
        ...(ruleCustomCatatan.trim() ? { custom_catatan: ruleCustomCatatan.trim() } : {})
      };

      const nextRules = [newRule, ...merchantRules];
      await saveMerchantRules(nextRules);
      setMerchantRules(nextRules);
      setPendingQueue(prev => prev.map(item => applyMerchantRulesToRow(item, nextRules)));
      setRuleKeyword('');
      setRuleCustomCatatan('');
      setSuccessMsg(`🧠 Aturan "${cleanKw}" → "${newRule.kategori}" disimpan & diterapkan!`);
    } catch (err: any) {
      setErrorMsg(`❌ Gagal menyimpan aturan: ${err.message || err}`);
    } finally {
      setSavingRules(false);
    }
  };

  const handleLearnRuleFromRow = async (item: PendingGmailTx) => {
    const suggestedKw = extractMerchantKeyword(item.catatan);
    if (!suggestedKw) return;

    setSavingRules(true);
    setSuccessMsg('');
    setErrorMsg('');
    try {
      const filteredExisting = merchantRules.filter(
        r => r.keyword.toLowerCase().trim() !== suggestedKw.toLowerCase().trim()
      );
      const newRule: GmailMerchantRule = {
        id: `rule-${Date.now()}`,
        keyword: suggestedKw,
        kategori: item.tipe === 'Transfer' ? 'Transfer Aset' : item.kategori,
        tipe: item.tipe,
        ...(item.tipe === 'Transfer'
          ? { sumber: item.sumber, tujuan_sumber: item.tujuan_sumber || 'E-Wallet' }
          : {})
      };

      const nextRules = [newRule, ...filteredExisting];
      await saveMerchantRules(nextRules);
      setMerchantRules(nextRules);
      setPendingQueue(prev => prev.map(q => applyMerchantRulesToRow(q, nextRules)));
      setSuccessMsg(`⚡ Dipelajari! Mulai sekarang "${suggestedKw}" otomatis jadi "${newRule.kategori}".`);
    } catch (err: any) {
      setErrorMsg(`❌ Gagal menyimpan aturan cepat: ${err.message || err}`);
    } finally {
      setSavingRules(false);
    }
  };

  const handleDeleteRule = async (id: string) => {
    setSavingRules(true);
    try {
      const nextRules = merchantRules.filter(r => r.id !== id);
      await saveMerchantRules(nextRules);
      setMerchantRules(nextRules);
      setSuccessMsg('🗑️ Aturan dihapus.');
    } catch (err: any) {
      setErrorMsg(`❌ Gagal menghapus aturan: ${err.message || err}`);
    } finally {
      setSavingRules(false);
    }
  };

  const handleToggleEwalletTransferMode = async (enabled: boolean) => {
    setEwalletTopupAsTransfer(enabled);
    try {
      await saveEwalletTopupMode(enabled);
      setSuccessMsg(
        enabled
          ? '👛 Mode E-Wallet aktif: Top-up ShopeePay/GoPay/OVO otomatis masuk sebagai Transfer Bank → E-Wallet.'
          : '💳 Mode Standar aktif: Top-up E-Wallet dicatat langsung sebagai Pengeluaran.'
      );
    } catch (err: any) {
      setErrorMsg(`❌ Gagal menyimpan preferensi E-Wallet: ${err.message || err}`);
    }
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
      
      const rawRows = data.data || [];
      const rows = rawRows.map((r: any) => {
        let adjusted = { ...r };
        if (
          ewalletTopupAsTransfer &&
          /\btop-?up\s+(?:shopeepay|gopay|ovo|dana|linkaja|isaku)\b/i.test(adjusted.catatan || '')
        ) {
          adjusted = {
            ...adjusted,
            tipe: 'Transfer',
            kategori: 'Transfer Aset',
            sumber: 'Bank',
            tujuan_sumber: 'E-Wallet'
          };
        }
        return applyMerchantRulesToRow(adjusted, merchantRules);
      });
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
          if (row.tipe === 'Transfer') {
            const fromSrc = row.sumber || 'Bank';
            const toSrc = row.tujuan_sumber || 'E-Wallet';
            const baseNote = row.catatan || `Transfer ${fromSrc} → ${toSrc}`;
            newRows.push(
              {
                tanggal: row.tanggal,
                tipe: 'Pengeluaran',
                kategori: 'Transfer Aset',
                nominal: Number(row.nominal),
                catatan: `[Transfer Ke ${toSrc}] ${baseNote}`.trim(),
                status: 'Cleared',
                tenggat_waktu: '',
                tanggal_bayar: row.tanggal_bayar || row.tanggal,
                sumber: fromSrc,
                titipan: 0
              },
              {
                tanggal: row.tanggal,
                tipe: 'Pemasukan',
                kategori: 'Transfer Aset',
                nominal: Number(row.nominal),
                catatan: `[Transfer Dari ${fromSrc}] ${baseNote}`.trim(),
                status: 'Cleared',
                tenggat_waktu: '',
                tanggal_bayar: row.tanggal_bayar || row.tanggal,
                sumber: toSrc,
                titipan: 0
              }
            );
          } else {
            newRows.push({
              tanggal: row.tanggal,
              tipe: row.tipe,
              kategori: row.kategori,
              nominal: Number(row.nominal),
              catatan: row.catatan,
              status: row.status,
              tenggat_waktu: '',
              tanggal_bayar: row.tanggal_bayar,
              sumber: row.sumber || 'Bank',
              titipan: 0
            });
          }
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
              Notifikasi bank dari Gmail otomatis dicek saat membuka aplikasi, lewat tombol &ldquo;Cek Gmail&rdquo;, atau jadwal GitHub Actions. Konfirmasi transaksi di sini sebelum masuk ke History &amp; Saldo.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-stretch md:self-auto justify-between md:justify-end">
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900/80 border border-slate-800 text-[11px] text-slate-400">
              <Clock className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>
                Auto-Sync terakhir: <strong className="text-slate-200">{formatRelativeTimeID(lastRun?.timestamp)}</strong>
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleTriggerAutoSync(true, syncEmail, syncPassword)}
                disabled={autoSyncing || queueLoading}
                className="px-3 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-bold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
                title="Cek email notifikasi bank di Gmail sekarang"
              >
                {autoSyncing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
                <span>{autoSyncing ? 'Mengecek...' : 'Cek Gmail'}</span>
              </button>
              <a
                href="https://github.com/rygrffth/cashflow/actions/workflows/gmail-auto-sync.yml"
                target="_blank"
                rel="noreferrer"
                className="px-2.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 flex items-center gap-1 transition whitespace-nowrap"
                title="Buka atau jalankan manual workflow di GitHub Actions"
              >
                <span>Actions</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              <button
                type="button"
                onClick={loadInboxQueue}
                disabled={queueLoading || autoSyncing}
                className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-emerald-400 transition cursor-pointer disabled:opacity-50"
                title="Muat ulang daftar antrian"
              >
                <RefreshCw className={`w-4 h-4 ${queueLoading ? 'animate-spin text-emerald-400' : ''}`} />
              </button>
            </div>
          </div>
        </div>

        {autoSyncEnvMissing && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex flex-col gap-1">
            <span className="font-bold text-amber-300">Auto-Sync di Aplikasi Belum Dikonfigurasi di Server</span>
            <p className="text-amber-200/80 leading-relaxed">
              Tambahkan Environment Variables <code className="px-1.5 py-0.5 rounded bg-slate-900 text-amber-300 font-mono">GMAIL_USER</code> dan <code className="px-1.5 py-0.5 rounded bg-slate-900 text-amber-300 font-mono">GMAIL_APP_PASSWORD</code> di dashboard Netlify/Vercel (lalu redeploy) agar tombol <strong>Cek Gmail</strong> &amp; pengecekan otomatis saat membuka web langsung bekerja tanpa perlu input password ulang.
            </p>
          </div>
        )}

        {queueLoading ? (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
            <Loader2 className="w-5 h-5 animate-spin text-emerald-400" />
            <span>Memuat antrian transaksi Gmail...</span>
          </div>
        ) : pendingQueue.length === 0 ? (
          <div className="py-8 px-4 rounded-xl bg-slate-900/40 border border-slate-800/80 text-center space-y-1.5">
            <p className="text-sm font-bold text-slate-200">✨ Inbox bersih! Tidak ada transaksi menunggu konfirmasi.</p>
            <p className="text-xs text-slate-400">
              Aplikasi mengecek email bank (Mandiri Livin&apos; &amp; BNI wondr) otomatis saat dibuka (jeda min. 10 menit), atau tekan &ldquo;Cek Gmail&rdquo; kapan saja.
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
                              item.tipe === 'Pemasukan'
                                ? 'text-emerald-400'
                                : item.tipe === 'Transfer'
                                ? 'text-indigo-400'
                                : 'text-rose-400'
                            }`}
                          >
                            <option value="Pengeluaran">Pengeluaran</option>
                            <option value="Pemasukan">Pemasukan</option>
                            <option value="Transfer">Transfer Aset</option>
                          </select>
                        </td>
                        <td className="p-3">
                          {item.tipe === 'Transfer' ? (
                            <div className="flex items-center gap-1 text-[11px]">
                              <span className="text-slate-400 font-semibold">{item.sumber || 'Bank'} →</span>
                              <select
                                value={item.tujuan_sumber || 'E-Wallet'}
                                onChange={e => handleUpdateQueueItem(item.id, 'tujuan_sumber', e.target.value)}
                                className="bg-indigo-500/10 border border-indigo-500/30 rounded px-2 py-1.5 text-indigo-300 text-xs font-bold focus:outline-none focus:border-indigo-400"
                              >
                                {(['E-Wallet', 'Cash', 'Bank'] as WalletSource[])
                                  .filter(w => w !== (item.sumber || 'Bank'))
                                  .map(w => (
                                    <option key={w} value={w}>{w}</option>
                                  ))}
                              </select>
                            </div>
                          ) : (
                            <select
                              value={item.kategori}
                              onChange={e => handleUpdateQueueItem(item.id, 'kategori', e.target.value)}
                              className="bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-white text-xs focus:outline-none focus:border-emerald-500"
                            >
                              {CATEGORIES.map(cat => (
                                <option key={cat} value={cat}>{cat}</option>
                              ))}
                            </select>
                          )}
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
                              disabled={queueActionLoading || savingRules}
                              onClick={() => handleLearnRuleFromRow(item)}
                              className="p-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/25 text-amber-400 border border-amber-500/30 transition cursor-pointer disabled:opacity-50"
                              title={`Jadikan aturan otomatis untuk "${extractMerchantKeyword(item.catatan)}" → ${item.tipe === 'Transfer' ? 'Transfer Aset' : item.kategori}`}
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                            </button>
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

      {/* SECTION KHUSUS: ATURAN BELAJAR OTOMATIS & DOMPET E-WALLET */}
      <div className="glass-card p-6 border-indigo-500/30 space-y-5">
        <div
          className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 cursor-pointer select-none"
          onClick={() => setShowRulesPanel(!showRulesPanel)}
        >
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base sm:text-lg font-bold text-white flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-amber-400 shrink-0" />
                <span>Aturan Kategori Otomatis &amp; Dompet E-Wallet</span>
              </h2>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 whitespace-nowrap shrink-0">
                {merchantRules.length} Aturan Aktif
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Ajari Inbox Auto-Sync mengenali merchant langganan Anda (contoh: <code className="text-amber-300">HAQI</code> &rarr; <strong>Kos</strong>), atau ketuk tombol ✨ di baris tabel Inbox di atas.
            </p>
          </div>
          <button
            type="button"
            className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-white transition"
            aria-label="Toggle Rules Panel"
          >
            {showRulesPanel ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>

        {showRulesPanel && (
          <div className="space-y-5 pt-3 border-t border-slate-800/80">
            {/* E-Wallet Top-Up Mode Toggle */}
            <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <span className="p-2 rounded-lg bg-indigo-500/15 text-indigo-400 border border-indigo-500/30 mt-0.5">
                  <Wallet className="w-4 h-4" />
                </span>
                <div>
                  <p className="text-xs font-bold text-slate-100">
                    Lacak Top-up E-Wallet (ShopeePay / GoPay / OVO / DANA) sebagai Transfer Saldo
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Saat aktif, top-up e-wallet tidak langsung mengurangi limit harian—melainkan memindahkan saldo dari <strong>Bank &rarr; E-Wallet</strong> agar bisa dibelanjakan bertahap.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => handleToggleEwalletTransferMode(!ewalletTopupAsTransfer)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition shrink-0 cursor-pointer ${
                  ewalletTopupAsTransfer
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {ewalletTopupAsTransfer ? '✅ Aktif (Transfer Bank → E-Wallet)' : 'Nonaktif (Langsung Pengeluaran)'}
              </button>
            </div>

            {/* Add New Rule Form */}
            <form onSubmit={handleAddRule} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end bg-slate-900/40 p-3.5 rounded-xl border border-slate-800/80">
              <div className="md:col-span-3 flex flex-col gap-1">
                <label className="text-[11px] font-semibold text-slate-400">Kata Kunci Merchant / Catatan</label>
                <input
                  type="text"
                  placeholder="Contoh: HAQI, WARTEG, PLN"
                  value={ruleKeyword}
                  onChange={e => setRuleKeyword(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                  required
                />
              </div>

              <div className="md:col-span-2 flex flex-col gap-1">
                <label className="text-[11px] font-semibold text-slate-400">Tipe</label>
                <select
                  value={ruleTipe}
                  onChange={e => setRuleTipe(e.target.value as any)}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                >
                  <option value="Pengeluaran">Pengeluaran</option>
                  <option value="Pemasukan">Pemasukan</option>
                  <option value="Transfer">Transfer Aset</option>
                </select>
              </div>

              <div className="md:col-span-3 flex flex-col gap-1">
                <label className="text-[11px] font-semibold text-slate-400">
                  {ruleTipe === 'Transfer' ? 'Tujuan Transfer (Dari Bank)' : 'Kategori Otomatis'}
                </label>
                {ruleTipe === 'Transfer' ? (
                  <select
                    value={ruleTujuan}
                    onChange={e => setRuleTujuan(e.target.value as WalletSource)}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-indigo-300 font-semibold focus:outline-none focus:border-indigo-500"
                  >
                    <option value="E-Wallet">📱 E-Wallet</option>
                    <option value="Cash">💵 Cash</option>
                  </select>
                ) : (
                  <select
                    value={ruleKategori}
                    onChange={e => setRuleKategori(e.target.value)}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                  >
                    {CATEGORIES.map(cat => (
                      <option key={cat} value={cat}>{cat}</option>
                    ))}
                  </select>
                )}
              </div>

              <div className="md:col-span-2 flex flex-col gap-1">
                <label className="text-[11px] font-semibold text-slate-400">Label Catatan (Opsional)</label>
                <input
                  type="text"
                  placeholder="Misal: Bayar Kos"
                  value={ruleCustomCatatan}
                  onChange={e => setRuleCustomCatatan(e.target.value)}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="md:col-span-2">
                <button
                  type="submit"
                  disabled={savingRules}
                  className="w-full py-2 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Tambah Aturan</span>
                </button>
              </div>
            </form>

            {/* Saved Rules List */}
            {merchantRules.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {merchantRules.map(rule => (
                  <div
                    key={rule.id}
                    className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="font-bold text-amber-300 truncate">
                        &ldquo;{rule.keyword}&rdquo;
                      </p>
                      <p className="text-[11px] text-slate-300 flex items-center gap-1.5 flex-wrap">
                        <span>&rarr;</span>
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                          {rule.tipe === 'Transfer'
                            ? `Transfer → ${rule.tujuan_sumber || 'E-Wallet'}`
                            : rule.kategori}
                        </span>
                        {rule.custom_catatan && (
                          <span className="text-slate-400 truncate">({rule.custom_catatan})</span>
                        )}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={savingRules}
                      onClick={() => handleDeleteRule(rule.id)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 transition cursor-pointer shrink-0"
                      title="Hapus aturan"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500 italic text-center py-2">
                Belum ada aturan kustom tersimpan.
              </p>
            )}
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
                            <option value="Transfer">Transfer Aset</option>
                          </select>
                        </td>
                        <td className="p-3">
                          {row.tipe === 'Transfer' ? (
                            <select
                              value={row.tujuan_sumber || 'E-Wallet'}
                              onChange={e => handleUpdateRow(idx, 'tujuan_sumber', e.target.value)}
                              className="bg-indigo-500/10 border border-indigo-500/30 rounded px-2 py-1.5 text-indigo-300 text-xs font-bold focus:outline-none focus:border-indigo-400"
                            >
                              <option value="E-Wallet">Bank → E-Wallet</option>
                              <option value="Cash">Bank → Cash</option>
                            </select>
                          ) : (
                            <select
                              value={row.kategori}
                              onChange={e => handleUpdateRow(idx, 'kategori', e.target.value)}
                              className="bg-slate-900 border border-slate-800 rounded px-2 py-1.5 text-white text-xs focus:outline-none focus:border-emerald-500"
                            >
                              {CATEGORIES.map(cat => (
                                <option key={cat} value={cat}>{cat}</option>
                              ))}
                            </select>
                          )}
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
