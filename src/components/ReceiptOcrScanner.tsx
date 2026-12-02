'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Camera, Upload, Loader2, Sparkles, X, Eye, EyeOff, CheckCircle2, AlertCircle } from 'lucide-react';
import { parseReceiptText, ParsedReceiptResult } from '@/lib/receiptOcrParser';

interface ReceiptOcrScannerProps {
  onApplyResult: (result: {
    nominal?: string;
    tanggal?: string;
    kategori?: string;
    sumber?: 'Bank' | 'Cash';
    catatan?: string;
  }) => void;
}

/**
 * Preprocesses a receipt image on an offscreen canvas (upscale + grayscale + contrast)
 * to improve OCR accuracy on faint thermal paper receipts.
 */
async function preprocessReceiptImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const minWidth = 1000;
        const maxWidth = 1600;
        const maxHeight = 2400;
        let targetWidth = img.width;
        let targetHeight = img.height;

        if (targetWidth < minWidth) {
          const scale = minWidth / targetWidth;
          targetWidth = minWidth;
          targetHeight = Math.round(img.height * scale);
        } else if (targetWidth > maxWidth) {
          const scale = maxWidth / targetWidth;
          targetWidth = maxWidth;
          targetHeight = Math.round(img.height * scale);
        }

        if (targetHeight > maxHeight) {
          const scale = maxHeight / targetHeight;
          targetHeight = maxHeight;
          targetWidth = Math.round(targetWidth * scale);
        }

        const canvas = document.createElement('canvas');
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve(url);
          return;
        }

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetWidth, targetHeight);
        ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

        // Grayscale + contrast boost
        const imgData = ctx.getImageData(0, 0, targetWidth, targetHeight);
        const data = imgData.data;
        const contrast = 1.35;
        const intercept = 128 * (1 - contrast);

        for (let i = 0; i < data.length; i += 4) {
          const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          const boosted = Math.min(255, Math.max(0, gray * contrast + intercept));
          data[i] = boosted;
          data[i + 1] = boosted;
          data[i + 2] = boosted;
        }
        ctx.putImageData(imgData, 0, 0);

        const dataUrl = canvas.toDataURL('image/png');
        URL.revokeObjectURL(url);
        resolve(dataUrl);
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Gagal membaca gambar struk.'));
    };
    img.src = url;
  });
}

export default function ReceiptOcrScanner({ onApplyResult }: ReceiptOcrScannerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [parsedResult, setParsedResult] = useState<ParsedReceiptResult | null>(null);
  const [scanError, setScanError] = useState('');
  const [showRawText, setShowRawText] = useState(false);

  const processFile = async (file: File) => {
    const isImageMime = file.type ? file.type.startsWith('image/') : /\.(png|jpe?g|webp|heic|heif|gif|bmp)$/i.test(file.name);
    if (!isImageMime) {
      setScanError('⚠️ File harus berupa gambar (JPG, PNG, WEBP).');
      return;
    }

    setScanError('');
    setParsedResult(null);
    setScanning(true);
    setProgress(5);
    setStatusText('Menyiapkan gambar...');

    const objectPreview = URL.createObjectURL(file);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return objectPreview;
    });

    try {
      const processedDataUrl = await preprocessReceiptImage(file);
      setProgress(15);
      setStatusText('Memuat mesin OCR...');

      const Tesseract = await import('tesseract.js');
      const result = await Tesseract.recognize(processedDataUrl, 'eng', {
        logger: (m: any) => {
          if (m.status === 'recognizing text' && typeof m.progress === 'number') {
            setProgress(Math.round(20 + m.progress * 78));
            setStatusText('Membaca teks struk...');
          } else if (m.status) {
            setStatusText('Menginisialisasi OCR...');
          }
        },
      });

      const rawText = result?.data?.text || '';
      if (!rawText.trim()) {
        setScanError('⚠️ Teks tidak terbaca. Pastikan foto struk jelas dan terang.');
        setScanning(false);
        return;
      }

      const parsed = parseReceiptText(rawText);
      setParsedResult(parsed);
      setProgress(100);
      setStatusText('Selesai!');

      // Automatically apply detected values into TransactionForm
      onApplyResult({
        nominal: parsed.nominal ? String(parsed.nominal) : undefined,
        tanggal: parsed.tanggal || undefined,
        kategori: parsed.kategori || undefined,
        sumber: parsed.sumber || undefined,
        catatan: parsed.catatan || undefined,
      });
    } catch (err: any) {
      console.error('OCR Error:', err);
      setScanError(`❌ Gagal memindai struk: ${err?.message || 'Terjadi kesalahan'}`);
    } finally {
      setScanning(false);
    }
  };

  // Support Ctrl+V paste image directly while form is open
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const blob = items[i].getAsFile();
          if (blob) {
            e.preventDefault();
            processFile(blob);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Revoke object URL on unmount / preview change to avoid memory leaks on mobile Safari
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const handleReset = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    setParsedResult(null);
    setScanError('');
    setProgress(0);
    setShowRawText(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <div className="p-3 bg-slate-900/60 rounded-xl border border-indigo-500/30 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="p-1.5 rounded-lg bg-indigo-500/15 text-indigo-400 border border-indigo-500/30">
            <Camera className="w-3.5 h-3.5" />
          </span>
          <div>
            <p className="text-[11px] font-bold text-slate-200 flex items-center gap-1">
              Scan Struk / QRIS (OCR Gratis)
              <Sparkles className="w-3 h-3 text-amber-400" />
            </p>
            <p className="text-[10px] text-slate-400">
              Upload foto struk atau <kbd className="px-1 py-0.2 bg-slate-800 rounded text-[9px] border border-slate-700">Ctrl+V</kbd> screenshot
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) processFile(file);
            }}
          />
          <button
            type="button"
            disabled={scanning}
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/40 text-xs sm:text-[11px] font-bold transition cursor-pointer disabled:opacity-50 active:scale-95 touch-manipulation"
          >
            {scanning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
            <span>{scanning ? 'Memindai...' : previewUrl ? 'Scan Ulang' : 'Pilih Foto'}</span>
          </button>

          {(previewUrl || scanError) && !scanning && (
            <button
              type="button"
              onClick={handleReset}
              className="p-2 min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-slate-700 transition active:scale-95 cursor-pointer touch-manipulation"
              title="Hapus hasil scan"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      {scanning && (
        <div className="space-y-1 pt-1">
          <div className="flex justify-between text-[10px] font-semibold text-indigo-300">
            <span>{statusText}</span>
            <span>{progress}%</span>
          </div>
          <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-indigo-500 to-emerald-400 transition-all duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      {/* Error */}
      {scanError && (
        <div className="flex items-center gap-2 p-2 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-400 text-[11px] font-medium">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{scanError}</span>
        </div>
      )}

      {/* Result Preview & Candidate Chips */}
      {parsedResult && !scanning && (
        <div className="pt-2 border-t border-slate-800/80 space-y-2">
          <div className="flex items-start gap-3">
            {previewUrl && (
              <img
                src={previewUrl}
                alt="Preview Struk"
                className="w-12 h-16 object-cover rounded-lg border border-slate-700 shrink-0"
              />
            )}
            <div className="flex-1 min-w-0 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-emerald-400 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {parsedResult.nominal
                    ? `Terdeteksi: Rp ${parsedResult.nominal.toLocaleString('id-ID')}`
                    : 'Nominal total belum terdeteksi otomatis'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowRawText(!showRawText)}
                  className="flex items-center gap-1 text-[10px] text-slate-400 hover:text-white cursor-pointer"
                >
                  {showRawText ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                  <span>{showRawText ? 'Tutup Teks' : 'Teks Struk'}</span>
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5 text-[10px] text-slate-400">
                {parsedResult.kategori && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                    🏷️ {parsedResult.kategori}
                  </span>
                )}
                {parsedResult.sumber && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                    💳 {parsedResult.sumber}
                  </span>
                )}
                {parsedResult.tanggal && (
                  <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                    📅 {parsedResult.tanggal}
                  </span>
                )}
              </div>

              {/* Candidate nominal selector if multiple numbers detected */}
              {parsedResult.candidates.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[10px] text-slate-400">Opsi angka:</span>
                  {parsedResult.candidates.map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => onApplyResult({ nominal: String(amt) })}
                      className={`px-2.5 py-1 min-h-[30px] rounded-lg text-[11px] font-mono font-semibold border transition active:scale-95 cursor-pointer touch-manipulation ${
                        amt === parsedResult.nominal
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                          : 'bg-slate-800 text-slate-300 border-slate-700 hover:border-indigo-400'
                      }`}
                    >
                      Rp {amt.toLocaleString('id-ID')}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {showRawText && (
            <pre className="p-2 rounded-lg bg-slate-950 border border-slate-800 text-[10px] text-slate-400 font-mono max-h-28 overflow-y-auto whitespace-pre-wrap">
              {parsedResult.rawText}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

