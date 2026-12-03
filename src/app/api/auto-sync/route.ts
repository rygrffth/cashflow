import { NextResponse } from 'next/server';
import { fetchBankEmailsFromGmail, ParsedBankTransaction } from '@/lib/gmailBankParser';
import {
  DEFAULT_MERCHANT_RULES,
  GmailMerchantRule,
  GmailSyncLastRun,
  PendingGmailTx,
  QUEUE_KEY,
  DISMISSED_KEY,
  LAST_RUN_KEY,
  RULES_KEY,
  EWALLET_TRANSFER_KEY,
  applyMerchantRulesToRow,
  buildTxFingerprint,
} from '@/lib/gmailSyncQueue';

const COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes between automatic background IMAP checks

async function upsertSupabaseSettingRest(
  settingsRestUrl: string,
  headers: Record<string, string>,
  key: string,
  value: any
) {
  const isStr = typeof value === 'string';
  const serialized = isStr ? value : JSON.stringify(value);
  const tipeData = isStr ? 'text' : 'json';

  const checkRes = await fetch(
    `${settingsRestUrl}?select=key&key=eq.${encodeURIComponent(key)}&limit=1`,
    { method: 'GET', headers, cache: 'no-store' }
  );
  if (!checkRes.ok) {
    throw new Error(`Supabase settings check error (${checkRes.status}): ${await checkRes.text()}`);
  }
  const existing = await checkRes.json();

  if (Array.isArray(existing) && existing.length > 0) {
    const patchRes = await fetch(`${settingsRestUrl}?key=eq.${encodeURIComponent(key)}`, {
      method: 'PATCH',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify({ value: serialized, tipe_data: tipeData }),
    });
    if (!patchRes.ok) {
      throw new Error(`Supabase settings update error (${patchRes.status}): ${await patchRes.text()}`);
    }
  } else {
    const postRes = await fetch(settingsRestUrl, {
      method: 'POST',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify([{ key, value: serialized, tipe_data: tipeData }]),
    });
    if (!postRes.ok) {
      throw new Error(`Supabase settings insert error (${postRes.status}): ${await postRes.text()}`);
    }
  }
}

async function runAutoSync(options: { force?: boolean; fallbackEmail?: string; fallbackPass?: string }) {
  const gmailUser = (process.env.GMAIL_USER || options.fallbackEmail || '').trim();
  const gmailPass = (process.env.GMAIL_APP_PASSWORD || options.fallbackPass || '').replace(/\s+/g, '');

  if (!gmailUser || !gmailPass) {
    return NextResponse.json({
      success: false,
      configured: false,
      message: 'GMAIL_USER dan GMAIL_APP_PASSWORD belum diatur di Environment Variables hosting.',
    });
  }

  const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const supabaseKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();

  if (!supabaseUrl || !supabaseKey) {
    return NextResponse.json(
      { success: false, configured: true, error: 'Supabase URL / Key tidak ditemukan di environment server.' },
      { status: 500 }
    );
  }

  const restRoot = `${supabaseUrl}/rest/v1`;
  const txRestUrl = `${restRoot}/transaksi`;
  const settingsRestUrl = `${restRoot}/settings`;
  const headers = {
    apikey: supabaseKey,
    Authorization: `Bearer ${supabaseKey}`,
    'Content-Type': 'application/json',
  };

  // 1. Fetch queue, dismissed, lastRun, rules, and ewallet mode from settings
  const keysIn = [QUEUE_KEY, DISMISSED_KEY, LAST_RUN_KEY, RULES_KEY, EWALLET_TRANSFER_KEY].join(',');
  const settingsRes = await fetch(`${settingsRestUrl}?select=key,value&key=in.(${keysIn})`, {
    method: 'GET',
    headers,
    cache: 'no-store',
  });
  if (!settingsRes.ok) {
    throw new Error(`Supabase settings fetch error (${settingsRes.status}): ${await settingsRes.text()}`);
  }
  const settingsRows = await settingsRes.json();

  let currentQueue: PendingGmailTx[] = [];
  let dismissedFingerprints: string[] = [];
  let lastRun: GmailSyncLastRun | null = null;
  let merchantRules: GmailMerchantRule[] = DEFAULT_MERCHANT_RULES;
  let hasRulesRow = false;
  let ewalletTopupAsTransfer = true;

  for (const s of Array.isArray(settingsRows) ? settingsRows : []) {
    if (s.key === RULES_KEY) {
      hasRulesRow = true;
      if (s.value) {
        try {
          const parsed = JSON.parse(s.value);
          if (Array.isArray(parsed)) merchantRules = parsed;
        } catch {
          // keep default
        }
      }
      continue;
    }

    if (s.key === EWALLET_TRANSFER_KEY) {
      ewalletTopupAsTransfer = s.value !== 'false';
      continue;
    }

    if (!s.value) continue;
    try {
      const parsed = JSON.parse(s.value);
      if (s.key === QUEUE_KEY && Array.isArray(parsed)) currentQueue = parsed;
      else if (s.key === DISMISSED_KEY && Array.isArray(parsed)) dismissedFingerprints = parsed;
      else if (s.key === LAST_RUN_KEY) lastRun = parsed;
    } catch {
      // ignore malformed JSON
    }
  }

  if (!hasRulesRow) {
    merchantRules = DEFAULT_MERCHANT_RULES;
  }

  // Cooldown guard for automatic background triggers
  if (!options.force && lastRun?.timestamp) {
    const lastMs = new Date(lastRun.timestamp).getTime();
    if (!isNaN(lastMs) && Date.now() - lastMs < COOLDOWN_MS) {
      return NextResponse.json({
        success: true,
        configured: true,
        skippedCooldown: true,
        queued: 0,
        pendingTotal: currentQueue.length,
        lastRun,
      });
    }
  }

  // 2. Fetch latest bank emails from Gmail IMAP
  const parsedTransactions = await fetchBankEmailsFromGmail(gmailUser, gmailPass, 25);

  const transformedTransactions: ParsedBankTransaction[] = parsedTransactions.map((row) => {
    let adjusted: ParsedBankTransaction = { ...row };
    if (
      ewalletTopupAsTransfer &&
      /\btop-?up\s+(?:shopeepay|gopay|ovo|dana|linkaja|isaku)\b/i.test(adjusted.catatan || '')
    ) {
      adjusted = {
        ...adjusted,
        tipe: 'Transfer',
        kategori: 'Transfer Aset',
        sumber: 'Bank',
        tujuan_sumber: 'E-Wallet',
      };
    }
    return applyMerchantRulesToRow(adjusted, merchantRules);
  });

  const dismissedSet = new Set(dismissedFingerprints);
  const queuedSet = new Set(currentQueue.map((item) => item.id || buildTxFingerprint(item)));
  const syncedAt = new Date().toISOString();

  if (transformedTransactions.length === 0) {
    const updatedLastRun: GmailSyncLastRun = {
      timestamp: syncedAt,
      parsed: 0,
      queued: 0,
      skipped: 0,
      pending_total: currentQueue.length,
    };
    await upsertSupabaseSettingRest(settingsRestUrl, headers, LAST_RUN_KEY, updatedLastRun);
    return NextResponse.json({
      success: true,
      configured: true,
      parsed: 0,
      queued: 0,
      skipped: 0,
      pendingTotal: currentQueue.length,
      lastRun: updatedLastRun,
    });
  }

  // 3. Deduplicate against existing `transaksi` and queue
  const minDate = transformedTransactions
    .map((tx) => tx.tanggal)
    .filter(Boolean)
    .sort()[0];

  const queryParams = new URLSearchParams({
    select: 'nominal,tanggal,catatan',
    order: 'tanggal.desc,id.desc',
    limit: '1000',
  });
  if (minDate) {
    queryParams.set('tanggal', `gte.${minDate}`);
  }

  const fetchRes = await fetch(`${txRestUrl}?${queryParams.toString()}`, {
    method: 'GET',
    headers,
    cache: 'no-store',
  });
  if (!fetchRes.ok) {
    throw new Error(`Supabase fetch error (${fetchRes.status}): ${await fetchRes.text()}`);
  }
  const existingTx = await fetchRes.json();
  const knownList: Array<{ nominal?: number | string; tanggal?: string; catatan?: string }> = [
    ...(Array.isArray(existingTx) ? existingTx : []),
    ...currentQueue,
  ];

  const newlyQueued: PendingGmailTx[] = [];
  let skippedCount = 0;

  for (const row of transformedTransactions) {
    const fingerprint = buildTxFingerprint(row);
    if (dismissedSet.has(fingerprint) || queuedSet.has(fingerprint)) {
      skippedCount++;
      continue;
    }

    const rowCatatanClean = (row.catatan || '').toLowerCase().trim();
    const prefixMatchLength = Math.min(rowCatatanClean.length, 30);
    const rowPrefix = rowCatatanClean.slice(0, prefixMatchLength);

    const isDup = knownList.some((tx) => {
      if (Number(tx.nominal) !== Number(row.nominal)) return false;
      if (tx.tanggal !== row.tanggal) return false;
      const txCatatanClean = (tx.catatan || '').toLowerCase().trim();
      if (!rowPrefix || !txCatatanClean) return true;
      return (
        txCatatanClean.includes(rowPrefix) ||
        rowCatatanClean.includes(txCatatanClean.slice(0, prefixMatchLength))
      );
    });

    if (!isDup) {
      const pendingItem: PendingGmailTx = {
        id: fingerprint,
        tanggal: row.tanggal,
        tipe: row.tipe,
        kategori: row.kategori,
        nominal: Number(row.nominal),
        catatan: row.catatan,
        sumber: row.sumber || 'Bank',
        ...(row.tipe === 'Transfer' ? { tujuan_sumber: row.tujuan_sumber || 'E-Wallet' } : {}),
        synced_at: syncedAt,
      };
      newlyQueued.push(pendingItem);
      knownList.push(pendingItem);
      queuedSet.add(fingerprint);
    } else {
      skippedCount++;
    }
  }

  const updatedQueue = [...newlyQueued, ...currentQueue].slice(0, 100);
  if (newlyQueued.length > 0) {
    await upsertSupabaseSettingRest(settingsRestUrl, headers, QUEUE_KEY, updatedQueue);
  }

  const updatedLastRun: GmailSyncLastRun = {
    timestamp: syncedAt,
    parsed: transformedTransactions.length,
    queued: newlyQueued.length,
    skipped: skippedCount,
    pending_total: updatedQueue.length,
  };
  await upsertSupabaseSettingRest(settingsRestUrl, headers, LAST_RUN_KEY, updatedLastRun);

  return NextResponse.json({
    success: true,
    configured: true,
    parsed: transformedTransactions.length,
    queued: newlyQueued.length,
    skipped: skippedCount,
    pendingTotal: updatedQueue.length,
    lastRun: updatedLastRun,
  });
}

export async function POST(req: Request) {
  try {
    let body: any = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    return await runAutoSync({
      force: Boolean(body?.force),
      fallbackEmail: body?.email,
      fallbackPass: body?.pass,
    });
  } catch (error: any) {
    console.error('Auto-Sync API Error:', error);
    return NextResponse.json(
      { success: false, configured: true, error: error?.message || String(error) },
      { status: 500 }
    );
  }
}

export async function GET() {
  try {
    return await runAutoSync({ force: false });
  } catch (error: any) {
    console.error('Auto-Sync GET Error:', error);
    return NextResponse.json(
      { success: false, configured: true, error: error?.message || String(error) },
      { status: 500 }
    );
  }
}
