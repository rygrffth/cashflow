import { ImapFlow } from 'imapflow';

const GMAIL_USER = (process.env.GMAIL_USER || '').trim();
const GMAIL_APP_PASSWORD = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
const SUPABASE_KEY = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '').trim();
const SYNC_LIMIT = Math.min(Math.max(parseInt(process.env.SYNC_LIMIT || '25', 10) || 25, 1), 100);

function getWIBDateString(date = new Date()) {
  const wibTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  return wibTime.toISOString().split('T')[0];
}

// Helper to decode quoted-printable encoding
function decodeQuotedPrintable(str) {
  return str
    .replace(/=\r?\n/g, '')
    .replace(/(?:=[0-9A-Fa-f]{2})+/g, (match) => {
      const bytes = match
        .split('=')
        .slice(1)
        .map((hex) => parseInt(hex, 16));
      return Buffer.from(bytes).toString('utf-8');
    });
}

// Decode MIME encoded-words (=?UTF-8?B?...?= or =?UTF-8?Q?...?=)
function decodeMimeWords(str) {
  return str.replace(/=\?([^?]+)\?([QB])\?([^?]+)\?=/gi, (_, _charset, encoding, text) => {
    if (encoding.toUpperCase() === 'B') {
      return Buffer.from(text, 'base64').toString('utf-8');
    }
    return decodeQuotedPrintable(text.replace(/_/g, ' '));
  });
}

function getAllMimeParts(rawSource) {
  const partsList = [];
  const MAX_DEPTH = 10;

  function walk(source, depth = 0) {
    if (depth > MAX_DEPTH) return;

    const sepMatch = source.match(/\r?\n\r?\n/);
    const sepIndex = sepMatch?.index ?? -1;
    const sepLen = sepMatch ? sepMatch[0].length : 0;

    const headers = sepIndex !== -1 ? source.slice(0, sepIndex) : '';
    const body = sepIndex !== -1 ? source.slice(sepIndex + sepLen) : source;

    const contentTypeMatch = headers.match(/^Content-Type:\s*([^;]+)/im);
    const contentType = contentTypeMatch ? contentTypeMatch[1].trim().toLowerCase() : 'text/plain';

    const encodingMatch = headers.match(/^Content-Transfer-Encoding:\s*([^\s;]+)/im);
    const encoding = encodingMatch ? encodingMatch[1].trim().toLowerCase() : '7bit';

    if (contentType.startsWith('multipart/')) {
      const boundaryMatch = headers.match(/boundary="?([^"\n\r;]+)"?/i);
      if (boundaryMatch) {
        const boundary = boundaryMatch[1];
        const subParts = body.split('--' + boundary);
        for (const sp of subParts) {
          if (!sp.trim() || sp.trim() === '--') continue;
          walk(sp, depth + 1);
        }
      }
    } else {
      let decoded = body;
      if (encoding === 'quoted-printable') {
        decoded = decodeQuotedPrintable(body);
      } else if (encoding === 'base64') {
        decoded = Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf-8');
      }
      partsList.push({ contentType, content: decoded });
    }
  }

  walk(rawSource);
  return partsList;
}

function parseMimeEmail(rawSource) {
  const sepMatch = rawSource.match(/\r?\n\r?\n/);
  const sepIndex = sepMatch?.index ?? -1;
  const headersPart = sepIndex !== -1 ? rawSource.slice(0, sepIndex) : '';

  const subjectMatch = headersPart.match(/^Subject:\s*(.*)$/im);
  const subject = subjectMatch ? decodeMimeWords(subjectMatch[1].trim()) : '';

  const parts = getAllMimeParts(rawSource);
  const htmlPart = parts.find((p) => p.contentType.includes('text/html'));
  const textPart = parts.find((p) => p.contentType.includes('text/plain'));
  const bestBody = htmlPart ? htmlPart.content : (textPart ? textPart.content : rawSource);

  const cleanedBody = bestBody
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return { body: cleanedBody, subject };
}

function parseTransaction(body, subject) {
  // 1. Extract Nominal
  let nominal = 0;
  const nominalMatch =
    body.match(/Total\s*Transaksi\s*Rp\.?\s*([\d.,]+)/i) ||
    body.match(/Nominal\s*Transaksi\s*Rp\.?\s*([\d.,]+)/i) ||
    body.match(/Nominal\s*Top-?up\s*Rp\.?\s*([\d.,]+)/i) ||
    body.match(/Nominal\s*Transfer\s*Rp\.?\s*([\d.,]+)/i) ||
    body.match(/Detail\s*pembayaran[\s\S]*?Total\s*Rp\.?\s*([\d.,]+)/i) ||
    body.match(/Detail\s*top-?up[\s\S]*?Total\s*Rp\.?\s*([\d.,]+)/i) ||
    body.match(/Detail\s*pembayaran[\s\S]*?Nominal\s*Rp\.?\s*([\d.,]+)/i) ||
    body.match(/Detail\s*top-?up[\s\S]*?Nominal\s*Rp\.?\s*([\d.,]+)/i) ||
    body.match(/Total\s*Rp\.?\s*([\d.,]+)/i) ||
    body.match(/Nominal\s*Rp\.?\s*([\d.,]+)/i) ||
    body.match(/Rp\.?\s*([\d.,]+)/i);

  if (nominalMatch) {
    const nominalStr = nominalMatch[1].replace(/\./g, '').replace(/,/g, '.');
    nominal = Math.floor(parseFloat(nominalStr));
  }

  if (!nominal || nominal <= 0) return null;

  // 2. Extract Date (WIB-safe, supports both space and hyphen separators like "02-Des-2026" or "2 Des 2026")
  let tanggal = getWIBDateString();
  const tglMatch =
    body.match(/Tanggal\s*(\d{1,2}[\s-]+\w+[\s-]+\d{4})/i) ||
    body.match(/(\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|Mei|Jun|Jul|Agu|Ags|Sep|Okt|Nov|Des)[\s-]+\d{4})/i) ||
    body.match(/(\d{1,2}[\s-]+(?:Januari|Februari|Maret|April|Mei|Juni|Juli|Agustus|September|Oktober|November|Desember)[\s-]+\d{4})/i);

  if (tglMatch) {
    try {
      const rawTgl = tglMatch[1];
      const bulanMap = {
        januari: '01', februari: '02', maret: '03', april: '04',
        mei: '05', juni: '06', juli: '07', agustus: '08',
        september: '09', oktober: '10', november: '11', desember: '12',
        jan: '01', feb: '02', mar: '03', apr: '04', jun: '06', jul: '07',
        agu: '08', ags: '08', sep: '09', okt: '10', nov: '11', des: '12',
        may: '05', aug: '08', oct: '10', dec: '12'
      };
      const parts = rawTgl.trim().split(/[\s-]+/);
      if (parts.length === 3) {
        const day = parts[0].padStart(2, '0');
        const month = bulanMap[parts[1].toLowerCase()];
        const year = parts[2];
        if (month && /^\d{4}$/.test(year)) {
          tanggal = `${year}-${month}-${day}`;
        }
      }
    } catch {
      // keep WIB fallback
    }
  }

  // 3. Extract Time (Jam)
  const jamMatch =
    body.match(/(\d{2}:\d{2}:\d{2})\s*WIB/i) ||
    body.match(/Waktu\s*(\d{2}:\d{2}:\d{2})/i) ||
    body.match(/Jam\s*(\d{2}:\d{2}:\d{2})/i);
  const jam = jamMatch ? jamMatch[1] : '';

  // 4. Extract Recipient & Bank Platform (Livin' Mandiri vs wondr by BNI)
  const isBNI = /\bwondr\b|\bbni\b/i.test(body) || /\bbni\b/i.test(subject);
  let penerima = isBNI ? 'BNI Transaction' : 'Mandiri Transaction';

  if (isBNI) {
    const isLifeGoals = /Life\s*Goals/i.test(body) || /Life\s*Goals/i.test(subject);
    const isQRIS = /bayar\s*pakai\s*QRIS|Jenis\s*transaksi\s*QRIS/i.test(body);
    const isTopUp = /top-?up\s*berhasil|top-?up\s*e-wallet/i.test(subject + ' ' + body);
    const isTransfer = /transfer\s*berhasil|transfer\s*uang/i.test(subject + ' ' + body);

    if (isLifeGoals) {
      const lifeGoalsMatch = body.match(/Rekening\s*Life\s*Goals\s+([A-Za-z0-9\s,.\-&'/()]+?)(?:\s+\d{8,}|\s+Sumber\s*dana)/i);
      penerima = lifeGoalsMatch
        ? `Setoran Life Goals: ${lifeGoalsMatch[1].trim()}`
        : 'Setoran Life Goals (BNI)';
    } else {
      // Isolate only the "Penerima ... Sumber dana" segment so we never bleed into "Sumber dana ... TAPLUS • ***"
      const penerimaSegment =
        body.match(/Penerima\s+([\s\S]+?)(?:\s+Sumber\s*dana|\s+Tanggal\s*&\s*waktu|\s+Detail)/i)?.[1]?.trim() || '';

      const bniTransferBankMatch = penerimaSegment.match(
        /^([A-Za-z0-9\s,.\-&'/()]+?)\s+(BANK\s+[A-Za-z0-9\s]+?|BNI|BCA|BRI|MANDIRI|BSI|CIMB(?:\s+NIAGA)?|PERMATA|DANAMON|BTN|OCBC(?:\s+NISP)?|MEGA|PANIN|SEABANK|JAGO|NEO|BLU|GOPAY|OVO|DANA|SHOPEEPAY|LINKAJA)\s*[•·]\s*[\d*]+/i
      );
      const bniTransferBulletMatch = penerimaSegment.match(/^([A-Za-z0-9\s,.\-&'/()]+?)\s*[•·]\s*[\d*]+/i);
      const bniQrisMerchantMatch = penerimaSegment.match(
        /^([\w\s,.\-&'/()]+?)(?:\s+(?:(?:JAKARTA|TANGERANG|BEKASI|BOGOR|DEPOK|KAB\.?|KOTA)\s+)?[A-Za-z.-]+,\s*\d{5},\s*ID)?$/i
      );

      if (bniTransferBankMatch) {
        const namaPenerima = bniTransferBankMatch[1].trim();
        const bankTujuan = bniTransferBankMatch[2].trim();
        penerima = isTopUp
          ? `Top-up ${bankTujuan}: ${namaPenerima}`
          : isTransfer
            ? `Transfer: ${namaPenerima} (${bankTujuan})`
            : `${namaPenerima} (${bankTujuan})`;
      } else if (bniTransferBulletMatch) {
        const namaPenerima = bniTransferBulletMatch[1].trim();
        penerima = isTopUp
          ? `Top-up: ${namaPenerima}`
          : isTransfer
            ? `Transfer: ${namaPenerima}`
            : namaPenerima;
      } else if (bniQrisMerchantMatch && bniQrisMerchantMatch[1].trim()) {
        const namaMerchant = bniQrisMerchantMatch[1].trim();
        penerima = isQRIS
          ? `QRIS: ${namaMerchant}`
          : isTopUp
            ? `Top-up: ${namaMerchant}`
            : isTransfer
              ? `Transfer: ${namaMerchant}`
              : namaMerchant;
      } else if (penerimaSegment) {
        penerima = isQRIS ? `QRIS: ${penerimaSegment}` : isTopUp ? `Top-up: ${penerimaSegment}` : penerimaSegment;
      } else if (isQRIS) {
        penerima = 'QRIS wondr BNI';
      } else if (isTopUp) {
        penerima = 'Top-up wondr BNI';
      } else if (isTransfer) {
        penerima = 'Transfer wondr BNI';
      }
    }
  } else {
    const penerimaMatch = body.match(/Penerima\s+"?([\s\S]*?)"?\s+[\w\s().,\-]*?\s*-\s*ID/i);
    if (penerimaMatch) {
      const kandidat = penerimaMatch[1].trim();
      const blacklist = ['Tanggal', 'Nominal', 'Jam', 'Halo', 'Berikut'];
      if (kandidat.length > 2 && kandidat.length < 80 && !blacklist.some((k) => kandidat.includes(k))) {
        penerima = kandidat;
      }
    }

    if (penerima === 'Mandiri Transaction') {
      const penyediaMatch = body.match(/Penyedia\s*Jasa\s+([\w\s]+?)(?:\s*\*{4}\d+)/i);
      if (penyediaMatch) penerima = penyediaMatch[1].trim();
    }

    if (penerima === 'Mandiri Transaction') {
      const transferMatch = body.match(/(?:Tujuan|Kepada)\s+([A-Za-z0-9\s,.\-]{3,50}?)(?:\s{2,}|\d{10,})/i);
      if (transferMatch) penerima = transferMatch[1].trim();
    }

    if (penerima === 'Mandiri Transaction') {
      const fallback = body.match(/(?:Penerima|Penyedia\s*Jasa|Tujuan|Kepada)\s+"?([\w\s',.\-&/()]{3,60}?)"?(?:\s*-\s*ID|\*{4}|\s{2,})/i);
      if (fallback) penerima = fallback[1].trim();
    }
  }

  penerima = penerima.replace(/['"]/g, '').replace(/\s+/g, ' ').trim();

  // 5. Determine Transaction Type (Tipe)
  let tipe = 'Pengeluaran';
  const isLifeGoalsTx = /Life\s*Goals/i.test(body) || /Life\s*Goals/i.test(subject);
  const outKeywords = ['Pembayaran', 'Debit', 'Transfer Keluar', 'Transfer berhasil', 'transfer uang', 'Tarik', 'Top-up', 'Top Up', 'Bayar', 'QRIS', 'Setoran', 'Life Goals'];
  const inKeywords = ['Kredit', 'Transfer Masuk', 'Terima Transfer', 'Dana Masuk', 'Uang Masuk', 'Setoran Masuk'];

  if (isLifeGoalsTx) {
    tipe = 'Pengeluaran';
  } else if (outKeywords.some((k) => subject.includes(k) || body.includes(k))) {
    tipe = 'Pengeluaran';
  } else if (inKeywords.some((k) => subject.includes(k) || body.includes(k))) {
    tipe = 'Pemasukan';
  }

  // 6. Smart Category Detection (use penerima + subject to avoid matching legal disclaimer footers)
  let kategori = 'Lainnya';
  const lowerDesc = (penerima + ' ' + subject).toLowerCase();

  if (isLifeGoalsTx || /life\s*goals|menabung|nabung/i.test(lowerDesc)) {
    kategori = 'Menabung';
  } else if (/\b(pisang|mie|ayam|nasi|resto|warung|cafe|kopi|coffee|food|bakso|sate|makan|dapur|burger|pizza|martabak|roti|kuliner|snack|dimsum|seblak|soto|geprek|pecel|padang|ramen|sushi|boba|tea)(?:\b|\d)/i.test(lowerDesc)) {
    kategori = 'Makan';
  } else if (/\b(spbu|pertamina|shell|bp-akr|bensin|parkir|toll|tol|transport|grab|gojek|maxim)\b/i.test(lowerDesc)) {
    kategori = 'Bensin / Mobilitas';
  } else if (/\b(shopee|shopeepay|spay|tokopedia|lazada|tiktok|blibli)\b/i.test(lowerDesc)) {
    kategori = 'SPay';
  } else if (/\b(kos|kost|kontrakan)\b/i.test(lowerDesc)) {
    kategori = 'Kos';
  } else if (/\b(pln|listrik|pdam|wifi|indihome|pulsa|telkomsel|indosat|xl|tri|smartfren)\b/i.test(lowerDesc)) {
    kategori = 'Bulanan';
  } else if (/\b(netflix|spotify|bioskop|cinema|xxi|cgv|steam|playstation|game)\b/i.test(lowerDesc)) {
    kategori = 'Hiburan';
  }

  return {
    tanggal,
    tipe,
    kategori,
    nominal,
    catatan: jam ? `[${jam}] ${penerima}` : penerima,
    status: 'Cleared',
    tenggat_waktu: '',
    tanggal_bayar: tanggal,
    sumber: 'Bank',
    titipan: 0
  };
}

function buildTxFingerprint(tx) {
  const tgl = (tx.tanggal || '').trim();
  const nom = Math.floor(Number(tx.nominal) || 0);
  const note = (tx.catatan || '').toLowerCase().trim().slice(0, 40);
  return `${tgl}|${nom}|${note}`;
}

const DEFAULT_MERCHANT_RULES = [
  {
    id: 'default-haqi-kos',
    keyword: 'HAQI',
    kategori: 'Kos',
    tipe: 'Pengeluaran',
    custom_catatan: 'Bayar Kos'
  }
];

function applyEwalletAndMerchantRules(row, rules, ewalletTopupAsTransfer) {
  let result = { ...row };

  // 1. Auto-convert E-Wallet Top-up (ShopeePay / GoPay / OVO / DANA / LinkAja) to Transfer Bank -> E-Wallet
  if (
    ewalletTopupAsTransfer &&
    /\btop-?up\s+(?:shopeepay|gopay|ovo|dana|linkaja|isaku)\b/i.test(result.catatan || '')
  ) {
    result = {
      ...result,
      tipe: 'Transfer',
      kategori: 'Transfer Aset',
      sumber: 'Bank',
      tujuan_sumber: 'E-Wallet'
    };
  }

  // 2. Apply user custom merchant rules (highest priority)
  const haystack = (result.catatan || '').toLowerCase();
  if (haystack && Array.isArray(rules)) {
    for (const rule of rules) {
      const keywords = (rule.keyword || '')
        .split(',')
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean);
      if (keywords.length === 0) continue;

      if (keywords.some((kw) => haystack.includes(kw))) {
        const timeMatch = (result.catatan || '').match(/^(\[\d{2}:\d{2}:\d{2}\])\s*/);
        const timePrefix = timeMatch ? `${timeMatch[1]} ` : '';
        const nextCatatan = rule.custom_catatan?.trim()
          ? `${timePrefix}${rule.custom_catatan.trim()}`
          : result.catatan;
        const nextTipe = rule.tipe || result.tipe;
        const nextKategori = nextTipe === 'Transfer' ? 'Transfer Aset' : (rule.kategori || result.kategori);
        const nextSumber = rule.sumber || result.sumber || 'Bank';
        const nextTujuan = nextTipe === 'Transfer'
          ? (rule.tujuan_sumber || result.tujuan_sumber || (nextSumber === 'Bank' ? 'E-Wallet' : 'Bank'))
          : undefined;

        result = {
          ...result,
          kategori: nextKategori,
          tipe: nextTipe,
          sumber: nextSumber,
          tujuan_sumber: nextTujuan,
          catatan: nextCatatan
        };
        break;
      }
    }
  }

  return result;
}

async function upsertSupabaseSetting(settingsRestUrl, headers, key, jsonVal) {
  const serialized = JSON.stringify(jsonVal);
  const checkRes = await fetch(`${settingsRestUrl}?select=key&key=eq.${encodeURIComponent(key)}&limit=1`, {
    method: 'GET',
    headers
  });
  if (!checkRes.ok) {
    throw new Error(`Supabase settings check error (${checkRes.status}): ${await checkRes.text()}`);
  }
  const existing = await checkRes.json();

  if (Array.isArray(existing) && existing.length > 0) {
    const patchRes = await fetch(`${settingsRestUrl}?key=eq.${encodeURIComponent(key)}`, {
      method: 'PATCH',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify({ value: serialized, tipe_data: 'json' })
    });
    if (!patchRes.ok) {
      throw new Error(`Supabase settings update error (${patchRes.status}): ${await patchRes.text()}`);
    }
  } else {
    const postRes = await fetch(settingsRestUrl, {
      method: 'POST',
      headers: { ...headers, Prefer: 'return=minimal' },
      body: JSON.stringify([{ key, value: serialized, tipe_data: 'json' }])
    });
    if (!postRes.ok) {
      throw new Error(`Supabase settings insert error (${postRes.status}): ${await postRes.text()}`);
    }
  }
}

async function main() {
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD) {
    console.error('❌ Missing GMAIL_USER or GMAIL_APP_PASSWORD in GitHub Secrets.');
    console.error('   Set them under: GitHub Repo -> Settings -> Secrets and variables -> Actions');
    process.exit(1);
  }

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error('❌ Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY.');
    process.exit(1);
  }

  console.log(`🔄 Starting Gmail Auto-Sync on Node ${process.version} for ${GMAIL_USER} (limit: ${SYNC_LIMIT})...`);

  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: {
      user: GMAIL_USER,
      pass: GMAIL_APP_PASSWORD
    },
    logger: false,
    connectionTimeout: 15000,
    socketTimeout: 30000,
    greetTimeout: 10000
  });

  client.on('error', (err) => {
    console.error('ImapFlow error event:', err.message);
  });

  const parsedTransactions = [];

  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      let searchResult = [];
      try {
        const mandiriIds = (await client.search({ from: 'bankmandiri.co.id' })) || [];
        const bniIds = (await client.search({ from: 'bni.co.id' })) || [];
        searchResult = Array.from(new Set([...mandiriIds, ...bniIds])).sort((a, b) => a - b);
      } catch (searchErr) {
        console.warn('Fallback search query:', searchErr.message);
        searchResult = (await client.search({ from: 'noreply.livin@bankmandiri.co.id' })) || [];
      }

      console.log(`📬 Found ${searchResult.length} bank emails total. Inspecting latest ${SYNC_LIMIT}...`);

      if (searchResult.length > 0) {
        const targetIds = searchResult.slice(-SYNC_LIMIT).reverse();

        for (const uid of targetIds) {
          const message = await client.fetchOne(uid, { envelope: true, source: true });
          if (!message || !message.source) continue;

          const subject = decodeMimeWords(message.envelope?.subject || '');
          if (/Tidak Berhasil|Gagal|Failed|Ditolak/i.test(subject)) continue;

          const parsedMime = parseMimeEmail(message.source.toString('utf-8'));
          const tx = parseTransaction(parsedMime.body, parsedMime.subject);
          if (tx) {
            parsedTransactions.push(tx);
          }
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }

  console.log(`🧾 Parsed ${parsedTransactions.length} valid transactions from Gmail.`);

  const restRoot = `${SUPABASE_URL.replace(/\/+$/, '')}/rest/v1`;
  const txRestUrl = `${restRoot}/transaksi`;
  const settingsRestUrl = `${restRoot}/settings`;
  const supabaseHeaders = {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    'Content-Type': 'application/json'
  };

  // 1. Fetch existing queue, dismissed fingerprints, merchant rules & e-wallet mode from settings
  const settingsRes = await fetch(
    `${settingsRestUrl}?select=key,value&key=in.(gmail_sync_queue,gmail_sync_dismissed,gmail_merchant_rules,ewallet_topup_as_transfer)`,
    { method: 'GET', headers: supabaseHeaders }
  );
  if (!settingsRes.ok) {
    throw new Error(`Supabase settings fetch error (${settingsRes.status}): ${await settingsRes.text()}`);
  }
  const settingsRows = await settingsRes.json();

  let currentQueue = [];
  let dismissedFingerprints = [];
  let merchantRules = DEFAULT_MERCHANT_RULES;
  let hasRulesRow = false;
  let ewalletTopupAsTransfer = true;

  for (const s of Array.isArray(settingsRows) ? settingsRows : []) {
    if (s.key === 'gmail_merchant_rules') {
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

    if (s.key === 'ewallet_topup_as_transfer') {
      ewalletTopupAsTransfer = s.value !== 'false';
      continue;
    }

    if (!s.value) continue;
    try {
      const parsed = JSON.parse(s.value);
      if (s.key === 'gmail_sync_queue' && Array.isArray(parsed)) currentQueue = parsed;
      if (s.key === 'gmail_sync_dismissed' && Array.isArray(parsed)) dismissedFingerprints = parsed;
    } catch {
      // ignore malformed JSON
    }
  }

  if (!hasRulesRow) {
    merchantRules = DEFAULT_MERCHANT_RULES;
  }

  const transformedTransactions = parsedTransactions.map((row) =>
    applyEwalletAndMerchantRules(row, merchantRules, ewalletTopupAsTransfer)
  );

  const dismissedSet = new Set(dismissedFingerprints);
  const queuedSet = new Set(currentQueue.map((item) => item.id || buildTxFingerprint(item)));

  if (parsedTransactions.length === 0) {
    await upsertSupabaseSetting(settingsRestUrl, supabaseHeaders, 'gmail_sync_last_run', {
      timestamp: new Date().toISOString(),
      parsed: 0,
      queued: 0,
      skipped: 0,
      pending_total: currentQueue.length
    });
    console.log('✅ Nothing to queue. Updated last run timestamp. Done!');
    return;
  }

  // 2. Fetch existing transactions from `transaksi` since earliest date in batch
  const minDate = parsedTransactions
    .map((tx) => tx.tanggal)
    .filter(Boolean)
    .sort()[0];

  const queryParams = new URLSearchParams({
    select: 'nominal,tanggal,catatan',
    order: 'tanggal.desc,id.desc',
    limit: '1000'
  });
  if (minDate) {
    queryParams.set('tanggal', `gte.${minDate}`);
  }

  const fetchRes = await fetch(`${txRestUrl}?${queryParams.toString()}`, {
    method: 'GET',
    headers: supabaseHeaders
  });

  if (!fetchRes.ok) {
    const errText = await fetchRes.text();
    throw new Error(`Supabase fetch error (${fetchRes.status}): ${errText}`);
  }

  const existingTx = await fetchRes.json();
  const knownList = [...(Array.isArray(existingTx) ? existingTx : []), ...currentQueue];

  const newlyQueued = [];
  let skippedCount = 0;
  const syncedAt = new Date().toISOString();

  for (const row of transformedTransactions) {
    const fingerprint = buildTxFingerprint(row);

    // Skip if already dismissed by user or already in queue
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
      const pendingItem = {
        id: fingerprint,
        tanggal: row.tanggal,
        tipe: row.tipe,
        kategori: row.kategori,
        nominal: Number(row.nominal),
        catatan: row.catatan,
        sumber: row.sumber || 'Bank',
        ...(row.tipe === 'Transfer' ? { tujuan_sumber: row.tujuan_sumber || 'E-Wallet' } : {}),
        synced_at: syncedAt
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
    await upsertSupabaseSetting(settingsRestUrl, supabaseHeaders, 'gmail_sync_queue', updatedQueue);
    console.log(`📬 Added ${newlyQueued.length} new transaction(s) to Inbox Konfirmasi! (Skipped ${skippedCount}, Total pending: ${updatedQueue.length})`);
    for (const r of newlyQueued) {
      console.log(`   + [${r.tanggal}] ${r.tipe} Rp ${r.nominal.toLocaleString('id-ID')} | ${r.kategori} | ${r.catatan}`);
    }
  } else {
    console.log(`ℹ️ No new transactions to queue (${skippedCount} already in History/Inbox/Dismissed). Total pending: ${updatedQueue.length}.`);
  }

  await upsertSupabaseSetting(settingsRestUrl, supabaseHeaders, 'gmail_sync_last_run', {
    timestamp: syncedAt,
    parsed: parsedTransactions.length,
    queued: newlyQueued.length,
    skipped: skippedCount,
    pending_total: updatedQueue.length
  });
}

main().catch((err) => {
  console.error('❌ Auto-sync failed:', err);
  process.exit(1);
});
