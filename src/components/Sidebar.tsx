'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { QUEUE_KEY } from '@/lib/gmailSyncQueue';
import { computeFinancialBalances } from '@/lib/balanceUtils';
import TransactionForm from '@/components/TransactionForm';
import { 
  LayoutDashboard, History, Target, HandCoins, Settings, 
  CalendarRange, BarChart3, RefreshCw, Sun, Moon, Landmark, 
  Menu, X, ChevronLeft, ChevronRight, PlusCircle 
} from 'lucide-react';

export default function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const normalizePath = (p: string) => p.replace(/\/$/, '') || '/';
  
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [isOpen, setIsOpen] = useState(false); // Mobile drawer state
  const [isCollapsed, setIsCollapsed] = useState(false); // Desktop collapsed state
  const [isMounted, setIsMounted] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);

  // Global Quick Catat Modal (used when user taps mobile Catat FAB outside Dashboard '/')
  const [isQuickCatatOpen, setIsQuickCatatOpen] = useState(false);
  const [quickBalances, setQuickBalances] = useState({ saldoBank: 0, uangCash: 0, saldoEwallet: 0, saldoOp: 0 });

  const openGlobalCatatModal = async () => {
    if (normalizePath(pathname) === '/') {
      window.dispatchEvent(new CustomEvent('open-transaction-modal'));
      return;
    }

    setIsQuickCatatOpen(true);
    try {
      const [{ data: txns }, { data: settings }] = await Promise.all([
        supabase.from('transaksi').select('tipe, sumber, nominal, kategori, status'),
        supabase.from('settings').select('key, value').eq('key', 'subtract_settlement_from_daily').limit(1)
      ]);
      const allTxns = txns || [];
      const computed = computeFinancialBalances(allTxns);
      const bufferActive = settings?.[0]?.value === 'true';
      const pendingSetSum = allTxns
        .filter(t => t.kategori === 'Scheduled Settlement' && t.status === 'Pending')
        .reduce((acc, cur) => acc + (Number(cur.nominal) || 0), 0);
      const effectiveOp = bufferActive
        ? Math.max(0, computed.saldoOp - pendingSetSum)
        : computed.saldoOp;

      setQuickBalances({
        saldoBank: computed.saldoBank,
        uangCash: computed.uangCash,
        saldoEwallet: computed.saldoEwallet,
        saldoOp: effectiveOp
      });
    } catch (err) {
      console.error('Failed to fetch quick balances:', err);
    }
  };

  const fetchPendingSyncCount = useCallback(async () => {
    try {
      const { data } = await supabase
        .from('settings')
        .select('value')
        .eq('key', QUEUE_KEY)
        .limit(1);
      if (data && data.length > 0 && data[0].value) {
        const parsed = JSON.parse(data[0].value);
        setPendingSyncCount(Array.isArray(parsed) ? parsed.length : 0);
      } else {
        setPendingSyncCount(0);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    fetchPendingSyncCount();
    const handler = () => fetchPendingSyncCount();
    window.addEventListener('gmail-queue-changed', handler);
    return () => window.removeEventListener('gmail-queue-changed', handler);
  }, [fetchPendingSyncCount, pathname]);

  // Load theme and collapsed state on mount
  useEffect(() => {
    setIsMounted(true);
    const savedTheme = localStorage.getItem('theme') || 'dark';
    setTheme(savedTheme as 'dark' | 'light');
    
    const savedCollapsed = localStorage.getItem('sidebar_collapsed') === 'true';
    setIsCollapsed(savedCollapsed);
    
    // Sync class to body for page layout padding
    if (savedCollapsed) {
      document.body.classList.add('sidebar-collapsed');
    } else {
      document.body.classList.remove('sidebar-collapsed');
    }
  }, []);

  const toggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    localStorage.setItem('theme', nextTheme);
    if (nextTheme === 'light') {
      document.documentElement.classList.add('light');
    } else {
      document.documentElement.classList.remove('light');
    }
  };

  const toggleCollapse = () => {
    const nextCollapsed = !isCollapsed;
    setIsCollapsed(nextCollapsed);
    localStorage.setItem('sidebar_collapsed', String(nextCollapsed));
    
    if (nextCollapsed) {
      document.body.classList.add('sidebar-collapsed');
    } else {
      document.body.classList.remove('sidebar-collapsed');
    }
  };

  const links = [
    { href: '/', label: 'Dashboard', icon: LayoutDashboard },
    { href: '/history', label: 'Riwayat', icon: History },
    { href: '/budget', label: 'Tabungan', icon: Target },
    { href: '/piutang', label: 'Piutang', icon: HandCoins },
    { href: '/investasi', label: 'Investasi', icon: Landmark },
    { href: '/settlement', label: 'Settlement', icon: CalendarRange },
    { href: '/analytics', label: 'Analisis', icon: BarChart3 },
    { href: '/sync', label: 'Sinkronisasi', icon: RefreshCw },
    { href: '/settings', label: 'Pengaturan', icon: Settings },
  ];

  return (
    <>

      {/* 📱 Mobile Drawer Overlay / Backdrop */}
      {isOpen && (
        <div 
          onClick={() => setIsOpen(false)}
          className="md:hidden fixed inset-0 z-50 bg-black/60 backdrop-blur-sm transition-opacity duration-300 animate-fadeIn"
        />
      )}

      {/* 📂 Sidebar Container */}
      <aside className={`
        fixed top-0 bottom-0 left-0 z-50 flex flex-col bg-[color:var(--background)] border-r border-[color:var(--card-border)] transition-all duration-300 ease-in-out
        ${isOpen ? 'translate-x-0 w-64' : '-translate-x-full md:translate-x-0'}
        ${isMounted && isCollapsed ? 'md:w-16' : 'md:w-64'}
      `}>
        {/* Sidebar Header (Logo & Close Button on Mobile) */}
        <div className={`
          flex h-16 items-center justify-between border-b border-[color:var(--card-border)] transition-all duration-300
          ${isMounted && isCollapsed ? 'md:px-0 md:justify-center' : 'px-6'}
        `}>
          <Link 
            href="/" 
            className="text-lg font-black tracking-tight text-white flex items-center gap-2.5"
            onClick={() => setIsOpen(false)}
          >
            <img src="/logo.png" alt="Logo" className="w-6 h-6 object-contain rounded-lg shadow-emerald-500/20 shadow-md animate-pulse" />
            <span className={`transition-all duration-300 ${isMounted && isCollapsed ? 'md:hidden md:w-0' : 'block'}`}>
              Cashflow
            </span>
          </Link>
          <button
            onClick={() => setIsOpen(false)}
            className="md:hidden p-1.5 -mr-1.5 rounded-lg text-slate-450 hover:text-white hover:bg-slate-800/50 transition cursor-pointer"
            title="Tutup Menu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Links List */}
        <nav className={`
          flex-1 space-y-1.5 py-6 overflow-y-auto custom-scrollbar transition-all duration-300
          ${isMounted && isCollapsed ? 'md:px-2' : 'px-4'}
        `}>
          {links.map((link) => {
            const isActive = normalizePath(pathname) === normalizePath(link.href);
            const Icon = link.icon;
            const showSyncBadge = link.href === '/sync' && pendingSyncCount > 0;
            
            return (
              <Link
                key={link.href}
                href={link.href}
                onClick={() => setIsOpen(false)}
                title={isCollapsed ? (showSyncBadge ? `${link.label} (${pendingSyncCount} menunggu)` : link.label) : undefined}
                className={`
                  relative flex items-center rounded-xl text-xs sm:text-sm font-semibold transition-all
                  ${isMounted && isCollapsed ? 'md:justify-center md:h-10 md:w-12 md:mx-auto' : 'px-4 py-2.5 gap-3.5'}
                  ${isActive 
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 shadow-[0_0_15px_rgba(16,185,129,0.04)]' 
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-850/50 border border-transparent'}
                `}
              >
                <Icon className="w-4.5 h-4.5 flex-shrink-0" />
                <span className={`flex-1 transition-all duration-300 ${isMounted && isCollapsed ? 'md:hidden md:w-0' : 'block'}`}>
                  {link.label}
                </span>
                {showSyncBadge && (
                  <span
                    className={`flex items-center justify-center rounded-full bg-amber-500 text-slate-950 font-black text-[10px] leading-none shadow-sm ${
                      isMounted && isCollapsed
                        ? 'absolute -top-1 -right-1 min-w-[16px] h-4 px-1'
                        : 'min-w-[20px] h-5 px-1.5'
                    }`}
                  >
                    {pendingSyncCount > 99 ? '99+' : pendingSyncCount}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        {/* Sidebar Footer (Theme Toggler & Collapse Button) */}
        <div className={`
          flex flex-col gap-2 p-3 border-t border-[color:var(--card-border)] transition-all duration-300 pb-[max(1rem,env(safe-area-inset-bottom))]
          ${isMounted && isCollapsed ? 'items-center' : 'items-stretch'}
        `}>
          {/* Theme Toggle Button */}
          <button
            onClick={toggleTheme}
            title={isCollapsed ? (theme === 'dark' ? 'Mode Terang' : 'Mode Gelap') : undefined}
            className={`
              flex items-center rounded-xl text-xs sm:text-sm font-semibold text-slate-300 hover:text-white hover:bg-slate-800/60 border border-slate-700/40 transition-all cursor-pointer bg-slate-900/40
              ${isMounted && isCollapsed ? 'justify-center h-10 w-10' : 'px-4 py-2.5 gap-3'}
            `}
          >
            {theme === 'dark' ? (
              <>
                <Sun className="w-4.5 h-4.5 text-amber-400 flex-shrink-0" />
                <span className={isMounted && isCollapsed ? 'hidden' : 'block'}>Mode Terang</span>
              </>
            ) : (
              <>
                <Moon className="w-4.5 h-4.5 text-indigo-400 flex-shrink-0" />
                <span className={isMounted && isCollapsed ? 'hidden' : 'block'}>Mode Gelap</span>
              </>
            )}
          </button>

          {/* Desktop Collapse Toggle Button */}
          <button
            onClick={toggleCollapse}
            title={isCollapsed ? 'Perluas Menu' : 'Ciutkan Menu'}
            className={`
              hidden md:flex items-center rounded-xl text-xs sm:text-sm font-semibold text-slate-450 hover:text-white hover:bg-slate-850/50 border border-transparent transition-all cursor-pointer
              ${isMounted && isCollapsed ? 'justify-center h-10 w-10' : 'px-4 py-2.5 gap-3'}
            `}
          >
            {isMounted && isCollapsed ? (
              <ChevronRight className="w-4.5 h-4.5 flex-shrink-0" />
            ) : (
              <>
                <ChevronLeft className="w-4.5 h-4.5 flex-shrink-0" />
                <span>Ciutkan Menu</span>
              </>
            )}
          </button>

          {/* Mobile Close Button at Bottom of Drawer */}
          <button
            onClick={() => setIsOpen(false)}
            className="md:hidden flex items-center justify-center gap-2 px-4 py-2 text-xs font-bold text-slate-400 hover:text-white hover:bg-slate-800/40 rounded-xl transition cursor-pointer"
          >
            <X className="w-4 h-4" />
            <span>Tutup Menu</span>
          </button>
        </div>
      </aside>

      {/* 📱 Mobile Floating Bottom Dock (Ergonomic for iPhone 13 & one-handed thumb reach) */}
      <nav 
        aria-label="Mobile Bottom Navigation"
        className="md:hidden fixed bottom-[max(0.65rem,env(safe-area-inset-bottom))] inset-x-2.5 z-40 bg-slate-900/95 dark:bg-slate-950/95 backdrop-blur-xl border border-slate-700/60 shadow-[0_10px_25px_rgba(0,0,0,0.5)] rounded-2xl px-1.5 py-1.5 flex items-center justify-around touch-manipulation"
      >
        <Link
          href="/"
          className={`flex flex-col items-center justify-center min-h-[46px] min-w-[48px] py-1.5 px-2 rounded-xl text-[10px] font-bold transition-transform duration-75 active:scale-90 touch-manipulation ${
            normalizePath(pathname) === '/' 
              ? 'text-emerald-400 bg-emerald-500/15' 
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <LayoutDashboard className="w-5 h-5 mb-0.5" />
          <span>Dashboard</span>
        </Link>

        <Link
          href="/history"
          className={`flex flex-col items-center justify-center min-h-[46px] min-w-[48px] py-1.5 px-2 rounded-xl text-[10px] font-bold transition-transform duration-75 active:scale-90 touch-manipulation ${
            normalizePath(pathname) === '/history' 
              ? 'text-emerald-400 bg-emerald-500/15' 
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <History className="w-5 h-5 mb-0.5" />
          <span>Riwayat</span>
        </Link>

        {/* ➕ Quick Add Transaction FAB (Centered prominent button, works on all routes) */}
        <button
          type="button"
          onClick={openGlobalCatatModal}
          className="flex flex-col items-center justify-center -mt-4 min-h-[54px] min-w-[58px] py-1.5 px-3 rounded-2xl bg-emerald-500 hover:bg-emerald-400 active:scale-90 text-slate-950 font-black shadow-[0_4px_16px_rgba(16,185,129,0.4)] transition-transform duration-75 cursor-pointer border-2 border-slate-900 touch-manipulation"
          title="Catat Transaksi Baru"
        >
          <PlusCircle className="w-6 h-6 stroke-[2.5]" />
          <span className="text-[10px] tracking-tight">Catat</span>
        </button>

        <Link
          href="/budget"
          className={`flex flex-col items-center justify-center min-h-[46px] min-w-[48px] py-1.5 px-2 rounded-xl text-[10px] font-bold transition-transform duration-75 active:scale-90 touch-manipulation ${
            normalizePath(pathname) === '/budget' 
              ? 'text-emerald-400 bg-emerald-500/15' 
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Target className="w-5 h-5 mb-0.5" />
          <span>Tabungan</span>
        </Link>

        {/* 🌓 Quick Theme Toggle right at thumb */}
        <button
          type="button"
          onClick={toggleTheme}
          className="flex flex-col items-center justify-center min-h-[46px] min-w-[46px] py-1.5 px-2 rounded-xl text-[10px] font-bold text-slate-400 hover:text-slate-200 transition-transform duration-75 active:scale-90 cursor-pointer touch-manipulation"
          title={theme === 'dark' ? 'Mode Terang' : 'Mode Gelap'}
        >
          {theme === 'dark' ? (
            <>
              <Sun className="w-5 h-5 mb-0.5 text-amber-400" />
              <span className="text-amber-400">Terang</span>
            </>
          ) : (
            <>
              <Moon className="w-5 h-5 mb-0.5 text-indigo-400" />
              <span className="text-indigo-400">Gelap</span>
            </>
          )}
        </button>

        {/* ☰ Full Menu / Sidebar Drawer Trigger */}
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className={`relative flex flex-col items-center justify-center min-h-[46px] min-w-[46px] py-1.5 px-2 rounded-xl text-[10px] font-bold transition-transform duration-75 active:scale-90 cursor-pointer touch-manipulation ${
            isOpen ? 'text-emerald-400 bg-emerald-500/15' : 'text-slate-400 hover:text-slate-200'
          }`}
          title="Buka Menu Lengkap"
        >
          <Menu className="w-5 h-5 mb-0.5" />
          <span>Menu</span>
          {pendingSyncCount > 0 && (
            <span className="absolute top-1 right-1.5 w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
          )}
        </button>
      </nav>

      {/* Global Transaction Modal when opened from non-Dashboard pages */}
      {isQuickCatatOpen && (
        <div
          className="fixed inset-0 bg-slate-950/80 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-4 z-50 animate-fadeIn"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsQuickCatatOpen(false);
          }}
        >
          <div className="w-full sm:max-w-lg max-h-[90dvh] overflow-y-auto rounded-t-3xl sm:rounded-2xl border-t sm:border border-slate-700/60 shadow-2xl bg-slate-950/95 pb-[max(1rem,env(safe-area-inset-bottom))] animate-slideUp sm:animate-scaleUp">
            <TransactionForm
              saldoBank={quickBalances.saldoBank}
              uangCash={quickBalances.uangCash}
              saldoEwallet={quickBalances.saldoEwallet}
              saldoOp={quickBalances.saldoOp}
              onSuccess={() => {
                setIsQuickCatatOpen(false);
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('transaction-saved'));
                }
                router.refresh();
              }}
              onClose={() => setIsQuickCatatOpen(false)}
            />
          </div>
        </div>
      )}
    </>
  );
}
