import { supabase } from '@/lib/supabase';

export interface PendingGmailTx {
  id: string;
  tanggal: string;
  tipe: 'Pengeluaran' | 'Pemasukan';
  kategori: string;
  nominal: number;
  catatan: string;
  sumber: 'Bank' | 'Cash';
  synced_at: string;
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

export function buildTxFingerprint(tx: { tanggal?: string; nominal?: number | string; catatan?: string }): string {
  const tgl = (tx.tanggal || '').trim();
  const nom = Math.floor(Number(tx.nominal) || 0);
  const note = (tx.catatan || '').toLowerCase().trim().slice(0, 40);
  return `${tgl}|${nom}|${note}`;
}

export function notifyGmailQueueChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gmail-queue-changed'));
  }
}

async function upsertSetting(key: string, jsonValue: any): Promise<void> {
  const serialized = JSON.stringify(jsonValue);
  const { data: existing, error: selErr } = await supabase
    .from('settings')
    .select('key')
    .eq('key', key)
    .limit(1);

  if (selErr) throw selErr;

  if (existing && existing.length > 0) {
    const { error: updErr } = await supabase
      .from('settings')
      .update({ value: serialized, tipe_data: 'json' })
      .eq('key', key);
    if (updErr) throw updErr;
  } else {
    const { error: insErr } = await supabase
      .from('settings')
      .insert([{ key, value: serialized, tipe_data: 'json' }]);
    if (insErr) throw insErr;
  }
}

export async function fetchGmailQueueState(): Promise<{
  queue: PendingGmailTx[];
  dismissed: string[];
  lastRun: GmailSyncLastRun | null;
}> {
  const { data, error } = await supabase
    .from('settings')
    .select('key, value')
    .in('key', [QUEUE_KEY, DISMISSED_KEY, LAST_RUN_KEY]);

  if (error) throw error;

  let queue: PendingGmailTx[] = [];
  let dismissed: string[] = [];
  let lastRun: GmailSyncLastRun | null = null;

  for (const row of data || []) {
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

  return { queue, dismissed, lastRun };
}

/**
 * Approves selected pending transactions: inserts non-duplicates into `transaksi`
 * and removes them from `gmail_sync_queue`.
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

  return { inserted: rowsToInsert.length, skipped, remainingQueue };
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
