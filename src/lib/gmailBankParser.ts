import { ImapFlow } from 'imapflow';

export interface ParsedBankTransaction {
  tanggal: string;
  tipe: 'Pengeluaran' | 'Pemasukan' | 'Transfer';
  kategori: string;
  nominal: number;
  catatan: string;
  status: string;
  tenggat_waktu?: string;
  tanggal_bayar: string;
  sumber: 'Bank' | 'Cash' | 'E-Wallet';
  tujuan_sumber?: 'Bank' | 'Cash' | 'E-Wallet';
  titipan?: number;
}

export function getWIBDateStringServer(date = new Date()): string {
  const wibTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  return wibTime.toISOString().split('T')[0];
}

export function decodeQuotedPrintable(str: string): string {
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

export function decodeMimeWords(str: string): string {
  return str.replace(/=\?([^?]+)\?([QB])\?([^?]+)\?=/gi, (_, _charset, encoding, text) => {
    if (encoding.toUpperCase() === 'B') {
      return Buffer.from(text, 'base64').toString('utf-8');
    }
    return decodeQuotedPrintable(text.replace(/_/g, ' '));
  });
}

function getAllMimeParts(rawSource: string): Array<{ contentType: string; content: string }> {
  const partsList: Array<{ contentType: string; content: string }> = [];
  const MAX_DEPTH = 10;

  function walk(source: string, depth = 0) {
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

export function parseMimeEmail(rawSource: string): { body: string; subject: string } {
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

export function parseBankTransaction(body: string, subject: string): ParsedBankTransaction | null {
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

  // 2. Extract Date (WIB-safe, supports both space and hyphen separators)
  let tanggal = getWIBDateStringServer();
  const tglMatch =
    body.match(/Tanggal\s*(\d{1,2}[\s-]+\w+[\s-]+\d{4})/i) ||
    body.match(/(\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|Mei|Jun|Jul|Agu|Ags|Sep|Okt|Nov|Des)[\s-]+\d{4})/i) ||
    body.match(/(\d{1,2}[\s-]+(?:Januari|Februari|Maret|April|Mei|Juni|Juli|Agustus|September|Oktober|November|Desember)[\s-]+\d{4})/i);

  if (tglMatch) {
    try {
      const rawTgl = tglMatch[1];
      const bulanMap: Record<string, string> = {
        januari: '01', februari: '02', maret: '03', april: '04',
        mei: '05', juni: '06', juli: '07', agustus: '08',
        september: '09', oktober: '10', november: '11', desember: '12',
        jan: '01', feb: '02', mar: '03', apr: '04', jun: '06', jul: '07',
        agu: '08', ags: '08', sep: '09', okt: '10', nov: '11', des: '12',
        may: '05', aug: '08', oct: '10', dec: '12',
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
      // Keep WIB fallback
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
  let tipe: 'Pengeluaran' | 'Pemasukan' = 'Pengeluaran';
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

  // 6. Smart Category Detection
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
    titipan: 0,
  };
}

export async function fetchBankEmailsFromGmail(
  email: string,
  appPassword: string,
  limit = 25
): Promise<ParsedBankTransaction[]> {
  const cleanPass = appPassword.replace(/\s+/g, '');
  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: {
      user: email.trim(),
      pass: cleanPass,
    },
    logger: false,
    tls: {
      rejectUnauthorized: false,
    },
    connectionTimeout: 10000,
    socketTimeout: 20000,
    greetingTimeout: 8000,
  });

  client.on('error', (err) => {
    console.error('ImapFlow Client Error Event:', err);
  });

  await client.connect();
  const results: ParsedBankTransaction[] = [];

  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      let searchResult: number[] = [];
      try {
        const mandiriIds = (await client.search({ from: 'bankmandiri.co.id' })) || [];
        const bniIds = (await client.search({ from: 'bni.co.id' })) || [];
        searchResult = Array.from(new Set([...mandiriIds, ...bniIds])).sort((a, b) => a - b);
      } catch (searchErr) {
        console.warn('Fallback search query:', searchErr);
        searchResult = (await client.search({ from: 'noreply.livin@bankmandiri.co.id' })) || [];
      }

      if (searchResult.length > 0) {
        const limitVal = Math.min(Math.max(parseInt(String(limit), 10) || 25, 1), 100);
        const sortedIds = searchResult.slice(-limitVal).reverse();

        for (const uid of sortedIds) {
          const message = await client.fetchOne(uid, {
            envelope: true,
            source: true,
          });
          if (!message || !message.source) continue;

          const rawSubject = message.envelope?.subject || '';
          const subject = decodeMimeWords(rawSubject);
          if (/Tidak Berhasil|Gagal|Failed|Ditolak/i.test(subject)) continue;

          const parsedMime = parseMimeEmail(message.source.toString('utf-8'));
          const transaction = parseBankTransaction(parsedMime.body, parsedMime.subject);
          if (transaction) {
            results.push(transaction);
          }
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }

  return results;
}
