import { supabase } from '@/lib/supabase';

export type WalletSource = 'Bank' | 'Cash' | 'E-Wallet';

export interface PendingGmailTx {
  id: string;
  tanggal: string;
  tipe: 'Pengeluaran' | 'Pemasukan' | 'Transfer';
  kategori: string;
  nominal: number;
  catatan: string;
  sumber: WalletSource;
  tujuan_sumber?: WalletSource;
  synced_at: string;
}

export interface GmailMerchantRule {
  id: string;
  keyword: string;
  kategori: string;
  tipe?: 'Pengeluaran' | 'Pemasukan' | 'Transfer';
  sumber?: WalletSource;
  tujuan_sumber?: WalletSource;
  custom_catatan?: string;
}

export interface GmailSyncLastRun {
  timestamp: string;
  parsed: number;
  queued: number;
  skipped: number;
  pending_total: number;
}

export const QUEUE_KEY = 'gmail_sync_queue';
export const DISMISSED_KEY = 'gmail_sync_dismissed';
export const LAST_RUN_KEY = 'gmail_sync_last_run';
export const RULES_KEY = 'gmail_merchant_rules';
export const EWALLET_TRANSFER_KEY = 'ewallet_topup_as_transfer';

export const DEFAULT_MERCHANT_RULES: GmailMerchantRule[] = [
  {
    id: 'default-haqi-kos',
    keyword: 'HAQI',
    kategori: 'Kos',
    tipe: 'Pengeluaran',
    custom_catatan: 'Bayar Kos'
  }
];

export function buildTxFingerprint(tx: { tanggal?: string; nominal?: number | string; catatan?: string }): string {
  const tgl = (tx.tanggal || '').trim();
  const nom = Math.floor(Number(tx.nominal) || 0);
  const note = (tx.catatan || '').toLowerCase().trim().slice(0, 40);
  return `${tgl}|${nom}|${note}`;
}

export function extractMerchantKeyword(catatan: string): string {
  const cleaned = (catatan || '')
    .replace(/^\[\d{2}:\d{2}:\d{2}\]\s*/, '')
    .replace(/^(Transfer|QRIS|Top-up(?:\s+[A-Za-z0-9]+)?|Setoran Life Goals):\s*/i, '')
    .replace(/\s*\([^)]+\)\s*$/, '')
    .trim();
  return cleaned.slice(0, 40);
}

export function applyMerchantRulesToRow<T extends {
  catatan?: string;
  kategori?: string;
  tipe?: string;
  sumber?: string;
  tujuan_sumber?: string;
}>(row: T, rules: GmailMerchantRule[]): T {
  const haystack = (row.catatan || '').toLowerCase();
  if (!haystack || !Array.isArray(rules)) return row;

  for (const rule of rules) {
    const keywords = (rule.keyword || '')
      .split(',')
      .map(k => k.trim().toLowerCase())
      .filter(Boolean);

    if (keywords.length === 0) continue;

    if (keywords.some(kw => haystack.includes(kw))) {
      const timeMatch = (row.catatan || '').match(/^(\[\d{2}:\d{2}:\d{2}\])\s*/);
      const timePrefix = timeMatch ? `${timeMatch[1]} ` : '';
      const nextCatatan = rule.custom_catatan?.trim()
        ? `${timePrefix}${rule.custom_catatan.trim()}`
        : row.catatan;

      const nextTipe = rule.tipe || row.tipe;
      const nextKategori = nextTipe === 'Transfer' ? 'Transfer Aset' : (rule.kategori || row.kategori);
      const nextSumber = rule.sumber || row.sumber;
      const nextTujuan = nextTipe === 'Transfer'
        ? (rule.tujuan_sumber || row.tujuan_sumber || (nextSumber === 'Bank' ? 'E-Wallet' : 'Bank'))
        : undefined;

      return {
        ...row,
        kategori: nextKategori,
        tipe: nextTipe,
        sumber: nextSumber,
        tujuan_sumber: nextTujuan,
        catatan: nextCatatan,
      };
    }
  }
  return row;
}

export function notifyGmailQueueChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gmail-queue-changed'));
  }
}

async function upsertSetting(key: string, jsonValue: any): Promise<void> {
  const serialized = typeof jsonValue === 'string' ? jsonValue : JSON.stringify(jsonValue);
  const tipeData = typeof jsonValue === 'string' ? 'text' : 'json';
  const { data: existing, error: selErr } = await supabase
    .from('settings')
    .select('key')
    .eq('key', key)
    .limit(1);

  if (selErr) throw selErr;

  if (existing && existing.length > 0) {
    const { error: updErr } = await supabase
      .from('settings')
      .update({ value: serialized, tipe_data: tipeData })
      .eq('key', key);
    if (updErr) throw updErr;
  } else {
    const { error: insErr } = await supabase
      .from('settings')
      .insert([{ key, value: serialized, tipe_data: tipeData }]);
    if (insErr) throw insErr;
  }
}

export async function saveMerchantRules(rules: GmailMerchantRule[]): Promise<void> {
  await upsertSetting(RULES_KEY, rules);
}

export async function saveEwalletTopupMode(enabled: boolean): Promise<void> {
  await upsertSetting(EWALLET_TRANSFER_KEY, enabled ? 'true' : 'false');
}

export async function fetchGmailQueueState(): Promise<{
  queue: PendingGmailTx[];
  dismissed: string[];
  lastRun: GmailSyncLastRun | null;
  rules: GmailMerchantRule[];
  ewalletTopupAsTransfer: boolean;
}> {
  const { data, error } = await supabase
    .from('settings')
    .select('key, value')
    .in('key', [QUEUE_KEY, DISMISSED_KEY, LAST_RUN_KEY, RULES_KEY, EWALLET_TRANSFER_KEY]);

  if (error) throw error;

  let queue: PendingGmailTx[] = [];
  let dismissed: string[] = [];
  let lastRun: GmailSyncLastRun | null = null;
  let rules: GmailMerchantRule[] = DEFAULT_MERCHANT_RULES;
  let hasRulesRow = false;
  let ewalletTopupAsTransfer = true;

  for (const row of data || []) {
    if (row.key === RULES_KEY) {
      hasRulesRow = true;
      if (row.value) {
        try {
          const parsed = JSON.parse(row.value);
          if (Array.isArray(parsed)) rules = parsed;
        } catch {
          // keep default
        }
      }
      continue;
    }

    if (row.key === EWALLET_TRANSFER_KEY) {
      ewalletTopupAsTransfer = row.value !== 'false';
      continue;
    }

    if (!row.value) continue;
    try {
      if (row.key === QUEUE_KEY) {
        const parsed = JSON.parse(row.value);
        if (Array.isArray(parsed)) queue = parsed;
      } else if (row.key === DISMISSED_KEY) {
        const parsed = JSON.parse(row.value);
        if (Array.isArray(parsed)) dismissed = parsed;
      } else if (row.key === LAST_RUN_KEY) {
        lastRun = JSON.parse(row.value);
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  if (!hasRulesRow) {
    rules = DEFAULT_MERCHANT_RULES;
  }

  return { queue, dismissed, lastRun, rules, ewalletTopupAsTransfer };
}

/**
 * Approves selected pending transactions: inserts non-duplicates into `transaksi`
 * (creating paired Transfer Aset entries when tipe === 'Transfer') and removes them from `gmail_sync_queue`.
 */
export async function approvePendingTransactions(
  itemsToApprove: PendingGmailTx[],
  currentQueue: PendingGmailTx[]
): Promise<{ inserted: number; skipped: number; remainingQueue: PendingGmailTx[] }> {
  if (itemsToApprove.length === 0) {
    return { inserted: 0, skipped: 0, remainingQueue: currentQueue };
  }

  const { data: existingTx, error: fetchErr } = await supabase
    .from('transaksi')
    .select('nominal, tanggal, catatan');

  if (fetchErr) throw fetchErr;

  const known = [...(existingTx || [])];
  const rowsToInsert: any[] = [];
  let skipped = 0;

  for (const row of itemsToApprove) {
    const rowCatatanClean = (row.catatan || '').toLowerCase().trim();
    const prefixLen = Math.min(rowCatatanClean.length, 30);
    const rowPrefix = rowCatatanClean.slice(0, prefixLen);

    const isDup = known.some((tx) => {
      if (Number(tx.nominal) !== Number(row.nominal)) return false;
      if (tx.tanggal !== row.tanggal) return false;
      const txCatatanClean = (tx.catatan || '').toLowerCase().trim();
      if (!rowPrefix || !txCatatanClean) return true;
      return (
        txCatatanClean.includes(rowPrefix) ||
        rowCatatanClean.includes(txCatatanClean.slice(0, prefixLen))
      );
    });

    if (!isDup) {
      if (row.tipe === 'Transfer') {
        const fromSrc: WalletSource = row.sumber || 'Bank';
        const toSrc: WalletSource =
          row.tujuan_sumber && row.tujuan_sumber !== fromSrc
            ? row.tujuan_sumber
            : (fromSrc === 'Bank' ? 'E-Wallet' : 'Bank');
        const baseNote = row.catatan || `Transfer ${fromSrc} → ${toSrc}`;

        const outLeg = {
          tanggal: row.tanggal,
          tipe: 'Pengeluaran',
          kategori: 'Transfer Aset',
          nominal: Number(row.nominal),
          catatan: `[Transfer Ke ${toSrc}] ${baseNote}`.trim(),
          status: 'Cleared',
          tenggat_waktu: '',
          tanggal_bayar: row.tanggal,
          sumber: fromSrc,
          titipan: 0,
        };
        const inLeg = {
          tanggal: row.tanggal,
          tipe: 'Pemasukan',
          kategori: 'Transfer Aset',
          nominal: Number(row.nominal),
          catatan: `[Transfer Dari ${fromSrc}] ${baseNote}`.trim(),
          status: 'Cleared',
          tenggat_waktu: '',
          tanggal_bayar: row.tanggal,
          sumber: toSrc,
          titipan: 0,
        };
        rowsToInsert.push(outLeg, inLeg);
        known.push(outLeg);
      } else {
        const insertObj = {
          tanggal: row.tanggal,
          tipe: row.tipe,
          kategori: row.kategori,
          nominal: Number(row.nominal),
          catatan: row.catatan,
          status: 'Cleared',
          tenggat_waktu: '',
          tanggal_bayar: row.tanggal,
          sumber: row.sumber || 'Bank',
          titipan: 0,
        };
        rowsToInsert.push(insertObj);
        known.push(insertObj);
      }
    } else {
      skipped++;
    }
  }

  if (rowsToInsert.length > 0) {
    const { error: insertErr } = await supabase.from('transaksi').insert(rowsToInsert);
    if (insertErr) throw insertErr;
  }

  const approvedIds = new Set(itemsToApprove.map((i) => i.id));
  const remainingQueue = currentQueue.filter((item) => !approvedIds.has(item.id));
  await upsertSetting(QUEUE_KEY, remainingQueue);
  notifyGmailQueueChanged();

  return { inserted: itemsToApprove.length - skipped, skipped, remainingQueue };
}

/**
 * Dismisses/rejects pending transactions so they are removed from queue
 * and won't be re-queued by future GitHub Actions runs.
 */
export async function dismissPendingTransactions(
  itemsToDismiss: PendingGmailTx[],
  currentQueue: PendingGmailTx[],
  currentDismissed: string[]
): Promise<{ remainingQueue: PendingGmailTx[]; updatedDismissed: string[] }> {
  const dismissIds = new Set(itemsToDismiss.map((i) => i.id));
  const remainingQueue = currentQueue.filter((item) => !dismissIds.has(item.id));

  const newFingerprints = itemsToDismiss.map((item) => item.id || buildTxFingerprint(item));
  const merged = Array.from(new Set([...currentDismissed, ...newFingerprints])).slice(-300);

  await upsertSetting(QUEUE_KEY, remainingQueue);
  await upsertSetting(DISMISSED_KEY, merged);
  notifyGmailQueueChanged();

  return { remainingQueue, updatedDismissed: merged };
}

export function formatRelativeTimeID(isoStr?: string | null): string {
  if (!isoStr) return 'Belum pernah berjalan';
  const date = new Date(isoStr);
  if (isNaN(date.getTime())) return 'Belum pernah berjalan';

  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'Baru saja';
  if (diffMin < 60) return `${diffMin} menit lalu`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} jam lalu`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} hari lalu`;
}
