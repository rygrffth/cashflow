import { ImapFlow } from 'imapflow';
import { NextResponse } from 'next/server';

// Helper to decode quoted-printable encoding
function decodeQuotedPrintable(str: string): string {
  return str
    .replace(/=\r?\n/g, '') // Join line wraps
    .replace(/(?:=[0-9A-Fa-f]{2})+/g, (match) => {
      const bytes = match
        .split('=')
        .slice(1)
        .map(hex => parseInt(hex, 16));
      return Buffer.from(bytes).toString('utf-8');
    });
}

// Decode MIME encoded-words (like =?UTF-8?B?...?= or =?UTF-8?Q?...?=)
function decodeMimeWords(str: string): string {
  return str.replace(/=\?([^?]+)\?([QB])\?([^?]+)\?=/gi, (_, charset, encoding, text) => {
    if (encoding.toUpperCase() === 'B') {
      return Buffer.from(text, 'base64').toString('utf-8');
    } else {
      return decodeQuotedPrintable(text.replace(/_/g, ' '));
    }
  });
}

function getAllMimeParts(rawSource: string): Array<{ contentType: string; content: string }> {
  const partsList: Array<{ contentType: string; content: string }> = [];
  const MAX_DEPTH = 10; // Guard against malformed/adversarial MIME with infinite nesting

  function walk(source: string, depth = 0) {
    if (depth > MAX_DEPTH) return; // Bug fix #2: prevent stack overflow on malformed MIME

    const sepMatch = source.match(/\r?\n\r?\n/);
    const sepIndex = sepMatch?.index ?? -1; // Bug fix #1: null-safe index access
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
          walk(sp, depth + 1); // Bug fix #2: pass depth counter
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

function parseMimeEmail(rawSource: string): { body: string; subject: string } {
  const sepMatch = rawSource.match(/\r?\n\r?\n/);
  const sepIndex = sepMatch?.index ?? -1; // Bug fix #1: null-safe index access
  const headersPart = sepIndex !== -1 ? rawSource.slice(0, sepIndex) : '';

  const subjectMatch = headersPart.match(/^Subject:\s*(.*)$/im);
  let subject = '';
  if (subjectMatch) {
    subject = decodeMimeWords(subjectMatch[1].trim());
  }

  const parts = getAllMimeParts(rawSource);
  const htmlPart = parts.find(p => p.contentType.includes('text/html'));
  const textPart = parts.find(p => p.contentType.includes('text/plain'));
  const bestBody = htmlPart ? htmlPart.content : (textPart ? textPart.content : rawSource);

  // Strip HTML tags and clean up whitespace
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

function parseTransaction(body: string, subject: string) {
  // 1. Extract Nominal
  let nominal = 0;
  let nominalMatch = body.match(/Total\s*Transaksi\s*Rp\s*([\d.,]+)/i)
    || body.match(/Nominal\s*Transaksi\s*Rp\s*([\d.,]+)/i)
    || body.match(/Nominal\s*Top-?up\s*Rp\s*([\d.,]+)/i)
    || body.match(/Nominal\s*Transfer\s*Rp\s*([\d.,]+)/i)
    || body.match(/Detail\s*pembayaran[\s\S]*?Total\s*Rp\.?\s*([\d.,]+)/i)
    || body.match(/Detail\s*top-?up[\s\S]*?Total\s*Rp\.?\s*([\d.,]+)/i)
    || body.match(/Detail\s*pembayaran[\s\S]*?Nominal\s*Rp\.?\s*([\d.,]+)/i)
    || body.match(/Detail\s*top-?up[\s\S]*?Nominal\s*Rp\.?\s*([\d.,]+)/i)
    || body.match(/Total\s*Rp\s*([\d.,]+)/i)
    || body.match(/Nominal\s*Rp\s*([\d.,]+)/i)
    || body.match(/Rp\s*([\d.,]+)/i);

  if (nominalMatch) {
    const nominalStr = nominalMatch[1].replace(/\./g, '').replace(/,/g, '.');
    nominal = Math.floor(parseFloat(nominalStr));
  }

  if (nominal <= 0) return null;

  // 2. Extract Date (supports both space and hyphen separators like "02-Des-2026" or "2 Des 2026")
  let tanggal = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().split('T')[0];
  let tglMatch = body.match(/Tanggal\s*(\d{1,2}[\s-]+\w+[\s-]+\d{4})/i)
    || body.match(/(\d{1,2}[\s-]+(?:Jan|Feb|Mar|Apr|Mei|Jun|Jul|Agu|Ags|Sep|Okt|Nov|Des)[\s-]+\d{4})/i)
    || body.match(/(\d{1,2}[\s-]+(?:Januari|Februari|Maret|April|Mei|Juni|Juli|Agustus|September|Oktober|November|Desember)[\s-]+\d{4})/i);

  if (tglMatch) {
    try {
      const rawTgl = tglMatch[1];
      const bulanMap: { [key: string]: string } = {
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
    } catch (e) {
      // Use fallback
    }
  }

  // 3. Extract Time (Jam)
  let jamMatch = body.match(/(\d{2}:\d{2}:\d{2})\s*WIB/i);
  if (!jamMatch) jamMatch = body.match(/Waktu\s*(\d{2}:\d{2}:\d{2})/i);
  if (!jamMatch) jamMatch = body.match(/Jam\s*(\d{2}:\d{2}:\d{2})/i);
  const jam = jamMatch ? jamMatch[1] : '';

  // 4. Extract Recipient & Bank Platform (Livin' Mandiri vs wondr by BNI)
  // Bug fix #3: use \b word boundaries to prevent false positives on words like
  // "kombinasi", "turbin", etc. from Mandiri emails matching the BNI pattern.
  const isBNI = /\bwondr\b|\bbni\b/i.test(body) || /\bbni\b/i.test(subject);
  let penerima = isBNI ? 'BNI Transaction' : 'Mandiri Transaction';

  if (isBNI) {
    const isLifeGoals = /Life\s*Goals/i.test(body) || /Life\s*Goals/i.test(subject);
    const isQRIS = /bayar\s*pakai\s*QRIS|Jenis\s*transaksi\s*QRIS/i.test(body);
    const isTopUp = /top-?up\s*berhasil|top-?up\s*e-wallet/i.test(subject + ' ' + body);
    const isTransfer = /transfer\s*berhasil|transfer\s*uang/i.test(subject + ' ' + body);

    if (isLifeGoals) {
      const lifeGoalsMatch = body.match(/Rekening\s*Life\s*Goals\s+([A-Za-z0-9\s,.\-&'/()]+?)(?:\s+\d{8,}|\s+Sumber\s*dana)/i);
      if (lifeGoalsMatch) {
        penerima = `Setoran Life Goals: ${lifeGoalsMatch[1].trim()}`;
      } else {
        penerima = 'Setoran Life Goals (BNI)';
      }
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
    // Livin' Mandiri regexes
    const penerimaMatch = body.match(/Penerima\s+"?([\s\S]*?)"?\s+[\w\s().,\-]*?\s*-\s*ID/i);
    if (penerimaMatch) {
      const kandidat = penerimaMatch[1].trim();
      const blacklist = ["Tanggal", "Nominal", "Jam", "Halo", "Berikut"];
      if (kandidat.length > 2 && kandidat.length < 80 && !blacklist.some(k => kandidat.includes(k))) {
        penerima = kandidat;
      }
    }

    if (penerima === 'Mandiri Transaction') {
      const penyediaMatch = body.match(/Penyedia\s*Jasa\s+([\w\s]+?)(?:\s*\*{4}\d+)/i);
      if (penyediaMatch) {
        penerima = penyediaMatch[1].trim();
      }
    }

    if (penerima === 'Mandiri Transaction') {
      const transferMatch = body.match(/(?:Tujuan|Kepada)\s+([A-Za-z0-9\s,.\-]{3,50}?)(?:\s{2,}|\d{10,})/i);
      if (transferMatch) {
        penerima = transferMatch[1].trim();
      }
    }

    if (penerima === 'Mandiri Transaction') {
      const fallback = body.match(/(?:Penerima|Penyedia\s*Jasa|Tujuan|Kepada)\s+"?([\w\s',.\-&/()]{3,60}?)"?(?:\s*-\s*ID|\*{4}|\s{2,})/i);
      if (fallback) {
        penerima = fallback[1].trim();
      }
    }
  }

  penerima = penerima.replace(/['"]/g, '').replace(/\s+/g, ' ').trim();

  // 5. Determine Transaction Type (Tipe)
  let tipe = 'Pengeluaran';
  const isLifeGoalsTx = /Life\s*Goals/i.test(body) || /Life\s*Goals/i.test(subject);
  const outKeywords = ["Pembayaran", "Debit", "Transfer Keluar", "Transfer berhasil", "transfer uang", "Tarik", "Top-up", "Top Up", "Bayar", "QRIS", "Setoran", "Life Goals"];
  const inKeywords = ["Kredit", "Transfer Masuk", "Terima Transfer", "Dana Masuk", "Uang Masuk", "Setoran Masuk"];

  if (isLifeGoalsTx) {
    tipe = 'Pengeluaran';
  } else if (outKeywords.some(k => subject.includes(k) || body.includes(k))) {
    tipe = 'Pengeluaran';
  } else if (inKeywords.some(k => subject.includes(k) || body.includes(k))) {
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
    sumber: 'Bank',
    tanggal_bayar: tanggal
  };
}

export async function POST(req: Request) {
  try {
    const { email, pass, limit } = await req.json();
    if (!email || !pass) {
      return NextResponse.json({ success: false, error: 'Email dan password dibutuhkan' }, { status: 400 });
    }

    const client = new ImapFlow({
      host: 'imap.gmail.com',
      port: 993,
      secure: true,
      auth: {
        user: email,
        pass: pass
      },
      logger: false,
      tls: {
        rejectUnauthorized: false
      },
      connectionTimeout: 10000,
      socketTimeout: 20000,
      greetTimeout: 8000
    });

    // Prevent unhandled 'error' events from crashing the process
    client.on('error', err => {
      console.error('ImapFlow Client Error Event:', err);
    });

    await client.connect();

    const results: any[] = [];

    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        // Search for emails from both Mandiri (Livin') and BNI (wondr)
        let searchResult: number[] = [];
        try {
          const mandiriIds = (await client.search({ from: 'bankmandiri.co.id' })) || [];
          const bniIds = (await client.search({ from: 'bni.co.id' })) || [];
          searchResult = Array.from(new Set([...mandiriIds, ...bniIds])).sort((a, b) => a - b);
        } catch (searchErr) {
          console.warn('Fallback search query:', searchErr);
          const fallbackIds = (await client.search({ from: 'noreply.livin@bankmandiri.co.id' })) || [];
          searchResult = fallbackIds;
        }

        if (searchResult && searchResult.length > 0) {
          const limitVal = Math.min(Math.max(parseInt(String(limit), 10) || 10, 1), 100);
          const sortedIds = searchResult.slice(-limitVal).reverse();

          for (const uid of sortedIds) {
            const message = await client.fetchOne(uid, {
              envelope: true,
              source: true
            });

            if (!message) continue;

            const rawSubject = message.envelope?.subject || '';
            const subject = decodeMimeWords(rawSubject);

            // Skip failed transactions
            if (/Tidak Berhasil|Gagal|Failed|Ditolak/i.test(subject)) {
              continue;
            }

            const sourceBuffer = message.source;
            if (!sourceBuffer) continue;
            
            const sourceStr = sourceBuffer.toString('utf-8');
            const parsedMime = parseMimeEmail(sourceStr);
            
            const transaction = parseTransaction(parsedMime.body, parsedMime.subject);
            if (transaction) {
              results.push(transaction);
            }
          }
        }
      } finally {
        if (lock) {
          try {
            lock.release();
          } catch (lockErr) {
            console.warn('Error releasing lock:', lockErr);
          }
        }
      }
    } finally {
      try {
        await client.logout();
      } catch (logoutErr) {
        console.warn('Error during IMAP logout:', logoutErr);
      }
    }

    return NextResponse.json({ success: true, data: results });
  } catch (error: any) {
    console.error('IMAP API Error:', error);
    return NextResponse.json({ success: false, error: error.message || String(error) }, { status: 500 });
  }
}
