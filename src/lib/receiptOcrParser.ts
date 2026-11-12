export interface ParsedReceiptResult {
  nominal: number | null;
  candidates: number[];
  tanggal: string | null;
  catatan: string;
  kategori: string | null;
  sumber: 'Bank' | 'Cash' | null;
  rawText: string;
}

const MONTH_MAP: Record<string, string> = {
  jan: '01', januari: '01', january: '01',
  feb: '02', februari: '02', february: '02',
  mar: '03', maret: '03', march: '03',
  apr: '04', april: '04',
  mei: '05', may: '05',
  jun: '06', juni: '06', june: '06',
  jul: '07', juli: '07', july: '07',
  agu: '08', ags: '08', agustus: '08', aug: '08', august: '08',
  sep: '09', sept: '09', september: '09',
  okt: '10', oktober: '10', oct: '10', october: '10',
  nov: '11', november: '11',
  des: '12', desember: '12', dec: '12', december: '12',
};

/**
 * Normalizes an Indonesian price string like "25.000", "25,000", "25.000,00", "150000" into an integer.
 */
function parseIndonesianAmount(raw: string): number | null {
  let cleaned = raw.trim().replace(/[^\d.,]/g, '');
  if (!cleaned) return null;

  // Strip trailing decimals like ,00 or .00
  cleaned = cleaned.replace(/([.,]00)$/, '');

  // Remove thousand separators (dots or commas)
  const digitsOnly = cleaned.replace(/[.,]/g, '');
  const num = parseInt(digitsOnly, 10);

  if (isNaN(num) || num < 500 || num > 100_000_000) return null;
  return num;
}

/**
 * Extracts plausible monetary amounts from a single line of receipt text.
 */
function extractAmountsFromLine(line: string): number[] {
  const results: number[] = [];
  // Match numbers formatted with dots/commas or plain >= 4 digits
  const matches = line.match(/(?:rp\.?|idr)?\s*\d{1,3}(?:[.,\s]\d{3})+(?:[.,]\d{2})?|\b\d{4,8}\b/gi);
  if (!matches) return results;

  for (const m of matches) {
    // Skip things that look like years or phone numbers / long IDs
    const compact = m.replace(/\s+/g, '');
    if (/^(19|20)\d{2}$/.test(compact)) continue;
    const parsed = parseIndonesianAmount(compact.replace(/\s/g, ''));
    if (parsed !== null) {
      results.push(parsed);
    }
  }
  return results;
}

/**
 * Parses raw OCR text from an Indonesian receipt or QRIS payment screenshot.
 */
export function parseReceiptText(rawText: string): ParsedReceiptResult {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const upperText = rawText.toUpperCase();

  // 1. Extract Total Nominal with priority keywords
  let bestNominal: number | null = null;
  const allCandidates = new Set<number>();

  const highPriorityRegex = /(GRAND\s*TOTAL|TOTAL\s*BAYAR|TOTAL\s*BELANJA|TOTAL\s*PEMBAYARAN|JUMLAH\s*BAYAR|TAGIHAN|AMOUNT|NOMINAL)/i;
  const mediumPriorityRegex = /\b(TOTAL|JUMLAH|BAYAR|NETTO|SUBTOTAL|HARGA\s*JUAL)\b/i;
  const ignoreLineRegex = /(KEMBALI|CHANGE|DISKON|DISCOUNT|HEMAT|POIN|POINT|NPWP|TELP|HP|WA|NO\.|REF|TRACE|APPROVAL|TID|MID)/i;

  const highCandidates: number[] = [];
  const medCandidates: number[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ignoreLineRegex.test(line) && !highPriorityRegex.test(line)) {
      continue;
    }

    const amounts = extractAmountsFromLine(line);
    amounts.forEach((a) => allCandidates.add(a));

    // Sometimes "TOTAL" is on one line and the number is on the next line
    if (amounts.length === 0 && (highPriorityRegex.test(line) || mediumPriorityRegex.test(line)) && i + 1 < lines.length) {
      const nextAmounts = extractAmountsFromLine(lines[i + 1]);
      if (nextAmounts.length > 0) {
        if (highPriorityRegex.test(line)) highCandidates.push(...nextAmounts);
        else medCandidates.push(...nextAmounts);
        nextAmounts.forEach((a) => allCandidates.add(a));
      }
      continue;
    }

    if (amounts.length > 0) {
      if (highPriorityRegex.test(line)) {
        highCandidates.push(...amounts);
      } else if (mediumPriorityRegex.test(line)) {
        medCandidates.push(...amounts);
      }
    }
  }

  if (highCandidates.length > 0) {
    bestNominal = Math.max(...highCandidates);
  } else if (medCandidates.length > 0) {
    bestNominal = Math.max(...medCandidates);
  } else if (allCandidates.size > 0) {
    // Fallback to the largest plausible amount found
    bestNominal = Math.max(...Array.from(allCandidates));
  }

  // Sort unique candidates descending (keep top 5 for quick user selection)
  const candidates = Array.from(allCandidates)
    .sort((a, b) => b - a)
    .slice(0, 5);

  // 2. Extract Date (YYYY-MM-DD)
  let tanggal: string | null = null;
  // Pattern YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = rawText.match(/\b(20\d{2})[-/](0?[1-9]|1[0-2])[-/](0?[1-9]|[12]\d|3[01])\b/);
  if (isoMatch) {
    tanggal = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  } else {
    // Pattern DD/MM/YYYY or DD-MM-YYYY or DD/MM/YY
    const dmyMatch = rawText.match(/\b(0?[1-9]|[12]\d|3[01])[-/](0?[1-9]|1[0-2])[-/]((?:20)?\d{2})\b/);
    if (dmyMatch) {
      const year = dmyMatch[3].length === 2 ? `20${dmyMatch[3]}` : dmyMatch[3];
      tanggal = `${year}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
    } else {
      // Pattern "12 Nov 2026"
      const textDateMatch = rawText.match(/\b(0?[1-9]|[12]\d|3[01])\s+([a-zA-Z]{3,9})\s+(20\d{2})\b/);
      if (textDateMatch) {
        const monthKey = textDateMatch[2].toLowerCase();
        if (MONTH_MAP[monthKey]) {
          tanggal = `${textDateMatch[3]}-${MONTH_MAP[monthKey]}-${textDateMatch[1].padStart(2, '0')}`;
        }
      }
    }
  }

  // 3. Guess Merchant / Catatan & Kategori
  let kategori: string | null = null;
  let merchantName = '';

  const categoryRules: Array<{ keywords: RegExp; category: string; label?: string }> = [
    { keywords: /(PERTAMINA|SHELL|SPBU|PERTALITE|PERTAMAX|SOLAR|BENSIN|GOJEK|GRAB|MAXIM|PARKIR|KAI|TRANSJAKARTA|TOL)/i, category: 'Bensin / Mobilitas' },
    { keywords: /(INDOMARET|ALFAMART|ALFAMIDI|SUPERINDO|HYPERMART|LAWSON|FAMILYMART|CIRCLE\s*K|MINIMARKET|SWALAYAN)/i, category: 'Belanja Dapur' },
    { keywords: /(KOPI|COFFEE|STARBUCKS|KENANGAN|JANJI\s*JIWA|FORE|MIXUE|KFC|MCD|MCDONALD|BURGER|PIZZA|WARUNG|RESTO|CAFE|BAKSO|MIE|AYAM|SATE|NASI|MAKAN|MINUM|RESTO)/i, category: 'Makan' },
    { keywords: /(SHOPEE|SPAY|TOKOPEDIA|LAZADA|TIKTOK)/i, category: 'SPay' },
    { keywords: /(XXI|CGV|CINEPOLIS|BIOSKOP|NETFLIX|SPOTIFY|STEAM)/i, category: 'Hiburan' },
    { keywords: /(FOTOKOPI|PRINT|LAB|APOTEK|KIMIA\s*FARMA|GUARDIAN|WATSONS)/i, category: 'Kebutuhan Lab / Magang' },
  ];

  for (const rule of categoryRules) {
    if (rule.keywords.test(upperText)) {
      kategori = rule.category;
      break;
    }
  }

  // Pick merchant name from first meaningful header line (avoid dates, phone numbers, generic greetings)
  for (const line of lines.slice(0, 5)) {
    const clean = line.replace(/[^a-zA-Z0-9\s.&'-]/g, '').trim();
    if (
      clean.length >= 3 &&
      !/^(SELAMAT|TERIMA\s*KASIH|STRUK|RECEIPT|TGL|TANGGAL|KASIR|NO\.|JL\.|JALAN|\d+$)/i.test(clean)
    ) {
      merchantName = clean.slice(0, 40);
      break;
    }
  }

  const catatan = merchantName ? `Struk: ${merchantName}` : 'Scan Struk OCR';

  // 4. Guess Payment Source
  let sumber: 'Bank' | 'Cash' | null = null;
  if (/(QRIS|DEBIT|KREDIT|BCA|MANDIRI|BNI|BRI|CIMB|JAGO|SEABANK|GOPAY|OVO|DANA|SHOPEEPAY|TRANSFER|NON\s*TUNAI|EDC)/i.test(upperText)) {
    sumber = 'Bank';
  } else if (/(TUNAI|CASH|UANG\s*TUNAI)/i.test(upperText)) {
    sumber = 'Cash';
  }

  return {
    nominal: bestNominal,
    candidates,
    tanggal,
    catatan,
    kategori,
    sumber,
    rawText,
  };
}

