'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '@/lib/supabase';
import {
  BarChart3, RefreshCw, Calendar, Filter, TrendingUp,
  ArrowUpRight, ArrowDownLeft, Landmark, Wallet, HelpCircle,
  ChevronRight, CalendarDays, AlertTriangle, CheckCircle2, AlertCircle,
  Activity, Target
} from 'lucide-react';
import {
  ResponsiveContainer, ComposedChart, BarChart, PieChart, Pie, Cell,
  Line, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ReferenceLine,
  AreaChart, Area
} from 'recharts';
import { getWIBDateString, parseDateParts } from '@/lib/dateUtils';
import { calculateGajianCycle, getPaydayCycleRange } from '@/lib/gajianUtils';
import { computeFinancialBalances } from '@/lib/balanceUtils';

export default function AnalyticsPage() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [tabunganTotal, setTabunganTotal] = useState(0);
  const [investasiTotal, setInvestasiTotal] = useState(0);
  const [gajianDate, setGajianDate] = useState('2026-05-17'); // Default date string format
  const [categoryBudgets, setCategoryBudgets] = useState<Record<string, number>>({});

  // Tab state: 'grafik' | 'laporan'
  const [activeTab, setActiveTab] = useState<'grafik' | 'laporan'>('grafik');

  // Grafik Filter States
  const [graphRange, setGraphRange] = useState<'hari' | 'minggu' | 'bulan' | 'gajian' | 'tahun' | 'semua' | 'custom'>('bulan');
  const [customStart, setCustomStart] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return getWIBDateString(d);
  });
  const [customEnd, setCustomEnd] = useState(() => getWIBDateString());

  // Laporan Filter States
  const [laporanMode, setLaporanMode] = useState<'minggu' | 'bulan' | 'gajian' | 'custom'>('bulan');
  const [selectedBulanOffset, setSelectedBulanOffset] = useState(0); // 0 = Bulan ini, 1 = 1 bulan lalu, dst.
  const [selectedMingguOffset, setSelectedMingguOffset] = useState(0); // 0 = Minggu ini, 1 = 1 minggu lalu, dst.
  const [selectedGajianOffset, setSelectedGajianOffset] = useState(0); // 0 = Siklus gajian ini, 1 = 1 siklus lalu, dst.
  const [laporanCustomStart, setLaporanCustomStart] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return getWIBDateString(d);
  });
  const [laporanCustomEnd, setLaporanCustomEnd] = useState(() => getWIBDateString());

  // Hydration safety flag
  const [isMounted, setIsMounted] = useState(false);

  useEffect(() => {
    setIsMounted(true);
  }, []);

  const [excludeCategories, setExcludeCategories] = useState<string[]>([
    "Transfer Aset",
    "Scheduled Settlement",
    "Penyesuaian",
    "Menabung",
    "Piutang",
    "Piutang Kembali"
  ]);
  const EXCLUDE_FROM_LIMIT = excludeCategories;

  const fetchData = useCallback(async (isSilent = false) => {
    if (!isSilent) setLoading(true);
    else setRefreshing(true);

    try {
      // 1. Fetch transactions
      const { data: txnData, error: txnErr } = await supabase
        .from('transaksi')
        .select('*');
      if (txnErr) throw txnErr;
      setTransactions(txnData || []);

      // 2. Fetch tabungan
      const { data: tabunganData } = await supabase.from('tabungan').select('nominal_terkumpul');
      const totalTabungan = (tabunganData || []).reduce((sum, item) => sum + Number(item.nominal_terkumpul), 0);
      setTabunganTotal(totalTabungan);

      // 3. Fetch investasi
      const { data: invData } = await supabase.from('investasi').select('*');
      const totalInv = (invData || []).reduce((sum, item) => sum + Number(item.nominal_sekarang ?? item.nominal_modal), 0);
      setInvestasiTotal(totalInv);

      // 4. Fetch setting gajian & excluded categories
      const { data: settingData } = await supabase.from('settings').select('*');
      if (settingData && settingData.length > 0) {
        const found = settingData.find(s => s.key === 'tanggal_gajian');
        if (found) setGajianDate(found.value || '2026-05-17');

        const foundExclude = settingData.find(s => s.key === 'exclude_categories');
        if (foundExclude && foundExclude.value) {
          try {
            setExcludeCategories(JSON.parse(foundExclude.value));
          } catch (e) {
            console.error('Failed to parse exclude_categories setting:', e);
          }
        }

        const foundBudgets = settingData.find(s => s.key === 'category_budgets');
        if (foundBudgets && foundBudgets.value) {
          try {
            setCategoryBudgets(JSON.parse(foundBudgets.value));
          } catch (e) {
            console.error('Failed to parse category_budgets setting:', e);
          }
        }
      }
    } catch (e) {
      console.error('Failed to fetch analytics data:', e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Date limit logic (Batas Harian calculation)
  const stats = useMemo(() => {
    // Current WIB details
    const todayStr = getWIBDateString();

    // Compute Bank and Cash balances using unified formula
    const balances = computeFinancialBalances(transactions, tabunganTotal, investasiTotal);
    const bankSum = balances.saldoBank;
    const cashSum = balances.uangCash;
    const totalReal = balances.totalAset;
    const saldoOp = balances.saldoOp;

    // Remaining days to salary (dynamic cycle)
    const gCycle = calculateGajianCycle(gajianDate, todayStr);
    const sisaHari = gCycle.daysRemaining;
    const batasHr = Math.max(0, Math.floor(saldoOp / sisaHari));

    return { bankSum, cashSum, totalReal, saldoOp, sisaHari, batasHr, todayStr, targetGajianFormatted: gCycle.targetDateFormatted };
  }, [transactions, tabunganTotal, investasiTotal, gajianDate]);

  // Financial Health Score & Category Budget Actuals Computations
  const monthlyStats = useMemo(() => {
    const now = new Date();
    const curMonth = now.getMonth();
    const curYear = now.getFullYear();

    let monthlyIncome = 0;
    let monthlyExpense = 0;
    const categorySpendMap: Record<string, number> = {};

    transactions.forEach(t => {
      if (t.tanggal) {
        const d = new Date(t.tanggal);
        if (d.getMonth() === curMonth && d.getFullYear() === curYear) {
          const nom = Number(t.nominal) - (Number(t.titipan) || 0);
          if (t.tipe === 'Pemasukan') {
            // Transfer Aset antar Bank/Cash bukan pemasukan riil
            if (t.status === 'Cleared' && t.kategori !== 'Transfer Aset') {
              monthlyIncome += nom;
            }
          } else if (t.tipe === 'Pengeluaran') {
            // Transfer Aset antar Bank/Cash bukan pengeluaran riil
            if ((t.status === 'Cleared' || t.status === 'Pending') && t.kategori !== 'Transfer Aset') {
              monthlyExpense += nom;
              categorySpendMap[t.kategori] = (categorySpendMap[t.kategori] || 0) + nom;
            }
          }
        }
      }
    });

    const savingsRate = monthlyIncome > 0
      ? ((monthlyIncome - monthlyExpense) / monthlyIncome) * 100
      : (monthlyExpense > 0 ? -100 : 0);

    const expenseRatio = monthlyIncome > 0
      ? (monthlyExpense / monthlyIncome) * 100
      : (monthlyExpense > 0 ? 100 : 0);

    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(now.getDate() - 30);
    let last30DaysSpend = 0;
    transactions.forEach(t => {
      if (t.tanggal) {
        const d = new Date(t.tanggal);
        if (d >= thirtyDaysAgo && d <= now && t.tipe === 'Pengeluaran' && t.status === 'Cleared' && t.kategori !== 'Transfer Aset') {
          last30DaysSpend += Number(t.nominal) - (Number(t.titipan) || 0);
        }
      }
    });
    const avgMonthlySpend = last30DaysSpend || 100000;
    const emergencyFundMonths = stats.saldoOp / avgMonthlySpend;

    let lentTotal = 0;
    let returnedTotal = 0;
    transactions.forEach(t => {
      if (t.status === 'Cleared') {
        const nom = Number(t.nominal) || 0;
        if (t.kategori === 'Piutang') lentTotal += nom;
        else if (t.kategori === 'Piutang Kembali') returnedTotal += nom;
      }
    });
    const unpaidPiutang = Math.max(0, lentTotal - returnedTotal);
    const piutangRatio = stats.totalReal > 0 ? (unpaidPiutang / stats.totalReal) * 100 : 0;

    let savingsGrade = 'F';
    let savingsScore = 0;
    if (savingsRate >= 30) { savingsGrade = 'A'; savingsScore = 4; }
    else if (savingsRate >= 20) { savingsGrade = 'B'; savingsScore = 3; }
    else if (savingsRate >= 10) { savingsGrade = 'C'; savingsScore = 2; }
    else if (savingsRate >= 0) { savingsGrade = 'D'; savingsScore = 1; }
    else { savingsGrade = 'F'; savingsScore = 0; }

    let expenseGrade = 'F';
    let expenseScore = 0;
    if (expenseRatio <= 50) { expenseGrade = 'A'; expenseScore = 4; }
    else if (expenseRatio <= 70) { expenseGrade = 'B'; expenseScore = 3; }
    else if (expenseRatio <= 85) { expenseGrade = 'C'; expenseScore = 2; }
    else if (expenseRatio <= 100) { expenseGrade = 'D'; expenseScore = 1; }
    else { expenseGrade = 'F'; expenseScore = 0; }

    let emergencyGrade = 'F';
    let emergencyScore = 0;
    if (emergencyFundMonths >= 3) { emergencyGrade = 'A'; emergencyScore = 4; }
    else if (emergencyFundMonths >= 1.5) { emergencyGrade = 'B'; emergencyScore = 3; }
    else if (emergencyFundMonths >= 0.5) { emergencyGrade = 'C'; emergencyScore = 2; }
    else if (emergencyFundMonths >= 0.1) { emergencyGrade = 'D'; emergencyScore = 1; }
    else { emergencyGrade = 'F'; emergencyScore = 0; }

    let piutangGrade = 'A';
    let piutangScore = 4;
    if (piutangRatio <= 10) { piutangGrade = 'A'; piutangScore = 4; }
    else if (piutangRatio <= 25) { piutangGrade = 'B'; piutangScore = 3; }
    else if (piutangRatio <= 40) { piutangGrade = 'C'; piutangScore = 2; }
    else if (piutangRatio <= 60) { piutangGrade = 'D'; piutangScore = 1; }
    else { piutangGrade = 'F'; piutangScore = 0; }

    const gpa = (savingsScore + expenseScore + emergencyScore + piutangScore) / 4;
    let overallGrade = 'C';
    let overallText = 'Cukup Sehat';
    let overallColor = 'text-amber-400';
    let overallBg = 'bg-amber-500/10 border-amber-500/20';

    if (gpa >= 3.5) {
      overallGrade = 'A';
      overallText = 'Sangat Sehat';
      overallColor = 'text-emerald-400';
      overallBg = 'bg-emerald-500/10 border-emerald-500/20';
    } else if (gpa >= 2.5) {
      overallGrade = 'B';
      overallText = 'Sehat';
      overallColor = 'text-blue-400';
      overallBg = 'bg-blue-500/10 border-blue-500/20';
    } else if (gpa >= 1.5) {
      overallGrade = 'C';
      overallText = 'Cukup Sehat';
      overallColor = 'text-amber-400';
      overallBg = 'bg-amber-500/10 border-amber-500/20';
    } else {
      overallGrade = 'D';
      overallText = 'Perlu Evaluasi';
      overallColor = 'text-rose-400';
      overallBg = 'bg-rose-500/10 border-rose-500/20';
    }

    return {
      monthlyIncome,
      monthlyExpense,
      savingsRate,
      expenseRatio,
      emergencyFundMonths,
      unpaidPiutang,
      piutangRatio,
      savingsGrade,
      expenseGrade,
      emergencyGrade,
      piutangGrade,
      overallGrade,
      overallText,
      overallColor,
      overallBg,
      categorySpendMap
    };
  }, [transactions, stats.saldoOp, stats.totalReal]);

  // Period ranges mapping for Charts
  const chartFilteredData = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let startLimit = new Date();
    let endLimit = new Date();

    if (graphRange === 'hari') {
      startLimit = new Date(today);
      endLimit = new Date(today);
    } else if (graphRange === 'minggu') {
      const day = today.getDay();
      const diff = today.getDate() - day + (day === 0 ? -6 : 1); // start from Monday
      startLimit = new Date(today.setDate(diff));
      endLimit = new Date();
    } else if (graphRange === 'bulan') {
      startLimit = new Date(today.getFullYear(), today.getMonth(), 1);
      endLimit = new Date();
    } else if (graphRange === 'gajian') {
      const gCycle = getPaydayCycleRange(gajianDate, getWIBDateString(), 0);
      startLimit = new Date(gCycle.startDate + 'T00:00:00');
      endLimit = new Date(gCycle.endDate + 'T23:59:59.999');
    } else if (graphRange === 'tahun') {
      startLimit = new Date(today.getFullYear(), 0, 1);
      endLimit = new Date();
    } else if (graphRange === 'custom') {
      startLimit = new Date(customStart);
      endLimit = new Date(customEnd);
    } else {
      // Semua
      startLimit = new Date(0);
      endLimit = new Date(8640000000000000);
    }

    startLimit.setHours(0, 0, 0, 0);
    endLimit.setHours(23, 59, 59, 999);

    return transactions.filter(t => {
      const d = new Date(t.tanggal);
      return d >= startLimit && d <= endLimit;
    });
  }, [transactions, graphRange, customStart, customEnd, gajianDate]);

  // 1. Chart: Daily spending trend (Bank vs Cash vs E-Wallet stacked + Total Line)
  const dailyTrendChartData = useMemo(() => {
    const map: Record<string, { date: string; Bank: number; Cash: number; 'E-Wallet': number; Total: number }> = {};

    chartFilteredData.forEach(t => {
      // Exclude Transfer Aset karena hanya pemindahan bentuk saldo
      if (t.tipe === 'Pengeluaran' && t.kategori !== 'Transfer Aset') {
        const dStr = t.tanggal;
        if (!map[dStr]) {
          map[dStr] = { date: dStr, Bank: 0, Cash: 0, 'E-Wallet': 0, Total: 0 };
        }
        const amt = Number(t.nominal) - (Number(t.titipan) || 0);
        if (t.sumber === 'Bank') map[dStr].Bank += amt;
        else if (t.sumber === 'Cash') map[dStr].Cash += amt;
        else if (t.sumber === 'E-Wallet') map[dStr]['E-Wallet'] += amt;
        map[dStr].Total += amt;
      }
    });

    return Object.values(map).sort((a, b) => a.date.localeCompare(b.date));
  }, [chartFilteredData]);

  // 2. Chart: Category distribution donut & top list
  const categoryChartData = useMemo(() => {
    const map: Record<string, number> = {};
    chartFilteredData.forEach(t => {
      // Exclude Transfer Aset
      if (t.tipe === 'Pengeluaran' && t.kategori !== 'Transfer Aset') {
        const kat = t.kategori;
        const amt = Number(t.nominal) - (Number(t.titipan) || 0);
        map[kat] = (map[kat] || 0) + (amt || 0);
      }
    });

    const colors = [
      '#10B981', '#3B82F6', '#F59E0B', '#EF4444', '#8B5CF6',
      '#EC4899', '#06B6D4', '#14B8A6', '#F43F5E', '#10B981'
    ];

    return Object.entries(map)
      .map(([name, value], idx) => ({
        name,
        value,
        color: colors[idx % colors.length]
      }))
      .sort((a, b) => b.value - a.value);
  }, [chartFilteredData]);

  // 3. Chart: Cashflow bar (Pemasukan, Pengeluaran Bank, Cash, E-Wallet, Pending)
  const cashflowChartData = useMemo(() => {
    let pemasukan = 0;
    let bankKeluar = 0;
    let cashKeluar = 0;
    let ewalletKeluar = 0;
    let pendingKeluar = 0;

    chartFilteredData.forEach(t => {
      // Exclude Transfer Aset
      if (t.kategori === 'Transfer Aset') return;

      const nom = Number(t.nominal) - (Number(t.titipan) || 0);
      if (t.tipe === 'Pemasukan') {
        pemasukan += nom;
      } else if (t.tipe === 'Pengeluaran') {
        if (t.kategori === 'Scheduled Settlement' && t.status === 'Pending') {
          pendingKeluar += nom;
        } else {
          if (t.sumber === 'Bank') bankKeluar += nom;
          else if (t.sumber === 'Cash') cashKeluar += nom;
          else if (t.sumber === 'E-Wallet') ewalletKeluar += nom;
        }
      }
    });

    return [
      { name: 'Pemasukan', Nominal: pemasukan, fill: '#10B981' },
      { name: 'Exp Bank', Nominal: bankKeluar, fill: '#3B82F6' },
      { name: 'Exp Cash', Nominal: cashKeluar, fill: '#F59E0B' },
      { name: 'Exp E-Wallet', Nominal: ewalletKeluar, fill: '#8B5CF6' },
      { name: 'Pending', Nominal: pendingKeluar, fill: '#EF4444' }
    ];
  }, [chartFilteredData]);

  // 4. Chart: Comparison Month-over-Month (MoM)
  const momComparisonData = useMemo(() => {
    const now = new Date();
    const curMonth = now.getMonth();
    const curYear = now.getFullYear();

    const lastMonth = curMonth === 0 ? 11 : curMonth - 1;
    const lastYear = curMonth === 0 ? curYear - 1 : curYear;

    const mapThis: Record<string, number> = {};
    const mapLast: Record<string, number> = {};

    transactions.forEach(t => {
      // Exclude Transfer Aset
      if (t.tipe === 'Pengeluaran' && t.kategori !== 'Transfer Aset') {
        const d = new Date(t.tanggal);
        const amt = Number(t.nominal) - (Number(t.titipan) || 0);
        if (d.getMonth() === curMonth && d.getFullYear() === curYear) {
          mapThis[t.kategori] = (mapThis[t.kategori] || 0) + amt;
        } else if (d.getMonth() === lastMonth && d.getFullYear() === lastYear) {
          mapLast[t.kategori] = (mapLast[t.kategori] || 0) + amt;
        }
      }
    });

    const allCategories = Array.from(new Set([...Object.keys(mapThis), ...Object.keys(mapLast)]));
    return allCategories.map(kat => ({
      kategori: kat,
      'Bulan Lalu': mapLast[kat] || 0,
      'Bulan Ini': mapThis[kat] || 0
    })).sort((a, b) => b['Bulan Ini'] - a['Bulan Ini']);
  }, [transactions]);

  // 5. Chart: Daily Cumulative Balance Trend (Bank + Cash)
  const dailyBalanceChartData = useMemo(() => {
    const map: Record<string, number> = {};

    // Sort all transactions by date ascending
    const sortedAllTxns = [...transactions]
      .filter(t => t.status === 'Cleared') // only cleared transactions affect balance
      .sort((a, b) => a.tanggal.localeCompare(b.tanggal));

    sortedAllTxns.forEach(t => {
      const dStr = t.tanggal;
      const amt = Number(t.nominal) - (Number(t.titipan) || 0);
      const change = t.tipe === 'Pemasukan' ? amt : -amt;
      map[dStr] = (map[dStr] || 0) + change;
    });

    // Get all sorted dates
    const sortedDates = Object.keys(map).sort();

    // Calculate cumulative sum
    let cumulative = 0;
    const cumulativeData = sortedDates.map(date => {
      cumulative += map[date];
      return { date, Saldo: cumulative };
    });

    // Filter the cumulative data to match the selected range
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    let startLimit = new Date(0);
    let endLimit = new Date(8640000000000000);

    if (graphRange === 'hari') {
      startLimit = new Date(today);
      endLimit = new Date(today);
    } else if (graphRange === 'minggu') {
      const day = today.getDay();
      const diff = today.getDate() - day + (day === 0 ? -6 : 1);
      startLimit = new Date(today.setDate(diff));
      endLimit = new Date();
    } else if (graphRange === 'bulan') {
      startLimit = new Date(today.getFullYear(), today.getMonth(), 1);
      endLimit = new Date();
    } else if (graphRange === 'tahun') {
      startLimit = new Date(today.getFullYear(), 0, 1);
      endLimit = new Date();
    } else if (graphRange === 'custom') {
      startLimit = new Date(customStart);
      endLimit = new Date(customEnd);
    }

    startLimit.setHours(0, 0, 0, 0);
    endLimit.setHours(23, 59, 59, 999);

    return cumulativeData.filter(d => {
      const dateObj = new Date(d.date);
      return dateObj >= startLimit && dateObj <= endLimit;
    });
  }, [transactions, graphRange, customStart, customEnd]);

  // 6. Proyeksi & Prediksi Saldo saat Gajian (Rata-rata 7 Hari)
  const prediksiGajian = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(today.getDate() - 6);
    sevenDaysAgo.setHours(0, 0, 0, 0);

    const sevenDaysTxns = transactions.filter(t => {
      if (t.tipe !== 'Pengeluaran' || t.status !== 'Cleared' || t.kategori === 'Transfer Aset') return false;
      const d = new Date(t.tanggal);
      return d >= sevenDaysAgo && d <= today;
    });

    const totalSpent7Days = sevenDaysTxns.reduce((sum, t) => {
      const net = Number(t.nominal) - (Number(t.titipan) || 0);
      return sum + net;
    }, 0);

    const avg7Days = totalSpent7Days / 7;
    const proyeksiPengeluaran = avg7Days * stats.sisaHari;
    const prediksiSaldo = stats.saldoOp - proyeksiPengeluaran;

    return { avg7Days, proyeksiPengeluaran, prediksiSaldo };
  }, [transactions, stats.saldoOp, stats.sisaHari]);

  // Multi-Period Report calculation
  const reportPeriodLimits = useMemo(() => {
    const today = new Date();
    let start = new Date();
    let end = new Date();
    let label = '';

    if (laporanMode === 'minggu') {
      const mondayDiff = today.getDate() - today.getDay() + (today.getDay() === 0 ? -6 : 1);
      const startMonday = new Date(today.setDate(mondayDiff));
      startMonday.setDate(startMonday.getDate() - 7 * selectedMingguOffset);
      start = new Date(startMonday);
      end = new Date(startMonday);
      end.setDate(end.getDate() + 6);
      label = `Minggu ${selectedMingguOffset === 0 ? 'Ini' : `${selectedMingguOffset} Lalu`} (${start.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })} - ${end.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })})`;
    } else if (laporanMode === 'bulan') {
      const targetMonth = today.getMonth() - selectedBulanOffset;
      const targetYear = today.getFullYear();
      start = new Date(targetYear, targetMonth, 1);
      end = new Date(targetYear, targetMonth + 1, 0);
      label = start.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
    } else if (laporanMode === 'gajian') {
      const gCycle = getPaydayCycleRange(gajianDate, getWIBDateString(), selectedGajianOffset);
      start = new Date(gCycle.startDate + 'T00:00:00');
      end = new Date(gCycle.endDate + 'T23:59:59.999');
      label = `Siklus ${selectedGajianOffset === 0 ? 'Aktif' : `${selectedGajianOffset} Lalu`} (${gCycle.formattedLabel})`;
    } else {
      start = new Date(laporanCustomStart);
      end = new Date(laporanCustomEnd);
      label = `${start.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })} - ${end.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}`;
    }

    start.setHours(0, 0, 0, 0);
    end.setHours(23, 59, 59, 999);
    return { start, end, label };
  }, [laporanMode, selectedBulanOffset, selectedMingguOffset, selectedGajianOffset, gajianDate, laporanCustomStart, laporanCustomEnd]);

  // Report calculations based on period limit
  const reportStats = useMemo(() => {
    const filtered = transactions.filter(t => {
      // Exclude Transfer Aset
      if (t.kategori === 'Transfer Aset') return false;
      const d = new Date(t.tanggal);
      return d >= reportPeriodLimits.start && d <= reportPeriodLimits.end;
    });

    let totalIn = 0;
    let totalOut = 0;
    filtered.forEach(t => {
      const nom = Number(t.nominal) - (Number(t.titipan) || 0);
      if (t.tipe === 'Pemasukan') {
        totalIn += nom;
      } else if (t.tipe === 'Pengeluaran') {
        totalOut += nom;
      }
    });

    const diffDays = Math.max(1, Math.ceil((reportPeriodLimits.end.getTime() - reportPeriodLimits.start.getTime()) / (1000 * 60 * 60 * 24)));
    const avgHarian = totalOut / diffDays;
    const netFlow = totalIn - totalOut;

    return { totalIn, totalOut, avgHarian, netFlow, diffDays };
  }, [transactions, reportPeriodLimits]);

  // Generating payday options dynamically (up to 6 cycles)
  const gajianOptions = useMemo(() => {
    const options = [];
    for (let i = 0; i < 6; i++) {
      const c = getPaydayCycleRange(gajianDate, undefined, i);
      options.push({
        value: i,
        label: `Siklus ${i === 0 ? 'Aktif' : `${i} Lalu`} (${c.formattedLabel})`
      });
    }
    return options;
  }, [gajianDate]);

  // Generating monthly options dynamically for select box
  const monthOptions = useMemo(() => {
    const options = [];
    const today = new Date();
    for (let i = 0; i < 6; i++) {
      const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
      options.push({
        value: i,
        label: d.toLocaleDateString('id-ID', { month: 'long', year: 'numeric' })
      });
    }
    return options;
  }, []);

  // Generating weekly options dynamically
  const weekOptions = useMemo(() => {
    const options = [];
    const today = new Date();
    const mondayDiff = today.getDate() - today.getDay() + (today.getDay() === 0 ? -6 : 1);
    for (let i = 0; i < 4; i++) {
      const startMonday = new Date(today.getFullYear(), today.getMonth(), mondayDiff);
      startMonday.setDate(startMonday.getDate() - 7 * i);
      const endSunday = new Date(startMonday);
      endSunday.setDate(endSunday.getDate() + 6);
      options.push({
        value: i,
        label: `Minggu ${i === 0 ? 'Ini' : `${i} Lalu`} (${startMonday.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })} - ${endSunday.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' })})`
      });
    }
    return options;
  }, []);

  if (loading) return <div className="text-center text-emerald-400 py-20 animate-pulse">Memuat Analisis & Grafik...</div>;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">

      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white flex items-center gap-2">
            <BarChart3 className="w-6 h-6 text-emerald-400" /> Analisis & Laporan Multi-Periode
          </h1>
          <p className="text-sm text-slate-400">Pantau grafik tren arus kas dan laporan pengeluaran Anda.</p>
        </div>

        <div className="flex items-center gap-2">
          {/* Tab Switcher */}
          <div className="bg-slate-900 border border-slate-800 p-1 rounded-xl flex">
            <button
              onClick={() => setActiveTab('grafik')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${activeTab === 'grafik' ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 'text-slate-400 hover:text-slate-200'}`}
            >
              📊 Grafik Analitik
            </button>
            <button
              onClick={() => setActiveTab('laporan')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${activeTab === 'laporan' ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 'text-slate-400 hover:text-slate-200'}`}
            >
              📋 Laporan Ringkas
            </button>
          </div>

          <button
            onClick={() => fetchData(true)}
            className="p-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-sm transition"
            title="Refresh Data"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {activeTab === 'grafik' ? (
        // 📊 GRAFIK TAB
        <div className="space-y-6">
          {/* Chart Filter Range */}
          <div className="glass-card p-4 border-slate-700/50 flex flex-col md:flex-row gap-4 items-center">
            <div className="flex items-center gap-2 w-full md:w-auto">
              <Calendar className="w-4 h-4 text-slate-400" />
              <span className="text-xs text-slate-400 font-bold whitespace-nowrap">Rentang Waktu:</span>
              <select
                value={graphRange}
                onChange={(e) => setGraphRange(e.target.value as any)}
                className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-500 w-full"
              >
                <option value="hari">Hari Ini</option>
                <option value="minggu">Minggu Ini</option>
                <option value="bulan">Bulan Ini (Kalender)</option>
                <option value="gajian">💰 Siklus Gajian Aktif</option>
                <option value="tahun">Tahun Ini</option>
                <option value="semua">Semua Rentang</option>
                <option value="custom">Rentang Kustom</option>
              </select>
            </div>

            {graphRange === 'gajian' && (
              <span className="px-2.5 py-1 bg-emerald-950/40 text-emerald-300 border border-emerald-500/30 rounded-lg text-xs font-semibold whitespace-nowrap">
                📅 {getPaydayCycleRange(gajianDate, getWIBDateString(), 0).formattedLabel}
              </span>
            )}

            {graphRange === 'custom' && (
              <div className="flex items-center gap-2 w-full md:w-auto animate-fadeIn text-xs">
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  onClick={(e) => (e.target as any).showPicker()}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-xs text-white cursor-pointer"
                />
                <span className="text-xs text-slate-500">s/d</span>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  onClick={(e) => (e.target as any).showPicker()}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-xs text-white cursor-pointer"
                />
              </div>
            )}

            <div className="flex-1"></div>
            <div className="text-[10px] text-slate-400 italic">
              *Menampilkan data periode terfilter ({chartFilteredData.length} transaksi)
            </div>
          </div>

          {/* Financial Health Score & Category Budgets Overview */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

            {/* Financial Health Score Card */}
            <div className="glass-card p-5 border-slate-700/50 flex flex-col justify-between space-y-4">
              <div>
                <h3 className="text-sm font-bold text-slate-200 flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-emerald-400" /> Rasio & Kesehatan Keuangan
                </h3>
                <p className="text-[10px] text-slate-400">Skor kesehatan finansial dihitung otomatis berdasarkan rasio pengeluaran bulan ini</p>
              </div>

              <div className={`p-4 rounded-xl border flex items-center justify-between ${monthlyStats.overallBg}`}>
                <div className="space-y-1">
                  <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Financial Grade</p>
                  <p className={`text-lg font-black ${monthlyStats.overallColor}`}>{monthlyStats.overallText}</p>
                </div>
                <div className="h-12 w-12 rounded-full border border-slate-750 flex items-center justify-center bg-slate-900/60 font-black text-xl shadow-inner font-mono text-white">
                  {monthlyStats.overallGrade}
                </div>
              </div>

              {/* Sub-Metrics Grid */}
              <div className="space-y-2.5 text-xs">
                {/* 1. Savings Rate */}
                <div className="flex justify-between items-center bg-slate-900/40 p-2 border border-slate-850 rounded-lg">
                  <div className="space-y-0.5">
                    <p className="text-[10px] text-slate-400 font-semibold">Savings Rate (Ideal &gt;20%)</p>
                    <p className="font-bold text-slate-200">{monthlyStats.savingsRate.toFixed(1)}%</p>
                  </div>
                  <span className={`text-[10px] font-black px-2 py-0.5 rounded font-mono ${monthlyStats.savingsGrade === 'A' || monthlyStats.savingsGrade === 'B' ? 'bg-emerald-500/10 text-emerald-400' :
                      monthlyStats.savingsGrade === 'C' ? 'bg-amber-500/10 text-amber-400' : 'bg-rose-500/10 text-rose-450'
                    }`}>
                    {monthlyStats.savingsGrade}
                  </span>
                </div>

                {/* 2. Expense Ratio */}
                <div className="flex justify-between items-center bg-slate-900/40 p-2 border border-slate-850 rounded-lg">
                  <div className="space-y-0.5">
                    <p className="text-[10px] text-slate-400 font-semibold">Rasio Pengeluaran (Ideal &lt;70%)</p>
                    <p className="font-bold text-slate-200">{monthlyStats.expenseRatio.toFixed(1)}%</p>
                  </div>
                  <span className={`text-[10px] font-black px-2 py-0.5 rounded font-mono ${monthlyStats.expenseGrade === 'A' || monthlyStats.expenseGrade === 'B' ? 'bg-emerald-500/10 text-emerald-400' :
                      monthlyStats.expenseGrade === 'C' ? 'bg-amber-500/10 text-amber-400' : 'bg-rose-500/10 text-rose-450'
                    }`}>
                    {monthlyStats.expenseGrade}
                  </span>
                </div>

                {/* 3. Emergency Fund */}
                <div className="flex justify-between items-center bg-slate-900/40 p-2 border border-slate-850 rounded-lg">
                  <div className="space-y-0.5">
                    <p className="text-[10px] text-slate-400 font-semibold">Dana Darurat (Ideal &gt;3 bulan)</p>
                    <p className="font-bold text-slate-200">{monthlyStats.emergencyFundMonths.toFixed(2)} bln</p>
                  </div>
                  <span className={`text-[10px] font-black px-2 py-0.5 rounded font-mono ${monthlyStats.emergencyGrade === 'A' || monthlyStats.emergencyGrade === 'B' ? 'bg-emerald-500/10 text-emerald-400' :
                      monthlyStats.emergencyGrade === 'C' ? 'bg-amber-500/10 text-amber-400' : 'bg-rose-500/10 text-rose-450'
                    }`}>
                    {monthlyStats.emergencyGrade}
                  </span>
                </div>

                {/* 4. Piutang Ratio */}
                <div className="flex justify-between items-center bg-slate-900/40 p-2 border border-slate-850 rounded-lg">
                  <div className="space-y-0.5">
                    <p className="text-[10px] text-slate-400 font-semibold">Aset di Piutang (Ideal &lt;20%)</p>
                    <p className="font-bold text-slate-200">{monthlyStats.piutangRatio.toFixed(1)}%</p>
                  </div>
                  <span className={`text-[10px] font-black px-2 py-0.5 rounded font-mono ${monthlyStats.piutangGrade === 'A' || monthlyStats.piutangGrade === 'B' ? 'bg-emerald-500/10 text-emerald-400' :
                      monthlyStats.piutangGrade === 'C' ? 'bg-amber-500/10 text-amber-400' : 'bg-rose-500/10 text-rose-450'
                    }`}>
                    {monthlyStats.piutangGrade}
                  </span>
                </div>
              </div>
            </div>

            {/* Category Budgets Overview Card */}
            <div className="glass-card p-5 border-slate-700/50 flex flex-col justify-between space-y-4 lg:col-span-2">
              <div>
                <h3 className="text-sm font-bold text-slate-200 flex items-center gap-1.5">
                  <Target className="w-4 h-4 text-emerald-400" /> Monitoring Anggaran Bulanan Kategori
                </h3>
                <p className="text-[10px] text-slate-400">Status penyerapan limit anggaran bulanan untuk kategori yang Anda tetapkan</p>
              </div>

              <div className="flex-1 overflow-y-auto max-h-[260px] pr-2 space-y-3.5 custom-scrollbar min-h-[160px] flex flex-col justify-start">
                {Object.keys(categoryBudgets).length > 0 ? (
                  Object.entries(categoryBudgets).map(([cat, budget]) => {
                    const actual = monthlyStats.categorySpendMap[cat] || 0;
                    const pct = budget > 0 ? Math.min(100, (actual / budget) * 100) : 0;
                    const remaining = budget - actual;
                    const isOver = remaining < 0;

                    // Progress bar color
                    const progressColor = pct >= 90 ? 'bg-rose-500' : pct >= 70 ? 'bg-amber-500' : 'bg-emerald-500';
                    const textColor = pct >= 90 ? 'text-rose-455' : pct >= 70 ? 'text-amber-400' : 'text-slate-400';

                    return (
                      <div key={cat} className="space-y-1.5">
                        <div className="flex justify-between items-center text-xs">
                          <span className="font-semibold text-slate-300">{cat}</span>
                          <span className="font-mono text-slate-400">
                            Rp {actual.toLocaleString('id-ID')} / <span className="text-slate-500">Rp {budget.toLocaleString('id-ID')}</span>
                          </span>
                        </div>

                        {/* Progress Bar Container */}
                        <div className="w-full bg-slate-900 border border-slate-850 h-2.5 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${progressColor}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>

                        {/* Status Label */}
                        <div className="flex justify-between items-center text-[10px]">
                          <span className={`font-semibold ${textColor}`}>
                            {pct.toFixed(0)}% Terpakai
                          </span>
                          <span className={`font-medium ${isOver ? 'text-rose-455 font-bold' : 'text-slate-500'}`}>
                            {isOver ? `Overbudget Rp ${Math.abs(remaining).toLocaleString('id-ID')}` : `Sisa Rp ${remaining.toLocaleString('id-ID')}`}
                          </span>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center text-center p-6 space-y-2">
                    <p className="text-slate-500 text-xs italic">Belum ada anggaran kategori yang dikonfigurasi.</p>
                    <a
                      href="/settings"
                      className="text-[11px] font-bold text-emerald-400 hover:text-emerald-300 hover:underline transition"
                    >
                      Atur Anggaran Bulanan Kategori di Pengaturan &rarr;
                    </a>
                  </div>
                )}
              </div>
            </div>

          </div>

          {/* Grid Layout Charts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

            {/* Chart 1: Daily Spending (Composed Chart) */}
            <div className="glass-card p-5 border-slate-700/50 space-y-3">
              <h3 className="text-sm font-bold text-slate-200">📈 Tren Pengeluaran Harian (Bank vs Cash)</h3>
              <p className="text-[10px] text-slate-400">Pengeluaran harian vs batas harian jatah jajan (Rp {stats.batasHr.toLocaleString('id-ID')})</p>

              <div className="h-72 w-full pt-4">
                {isMounted && dailyTrendChartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={dailyTrendChartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                      <XAxis dataKey="date" stroke="#94A3B8" fontSize={9} tickLine={false} />
                      <YAxis stroke="#94A3B8" fontSize={9} tickLine={false} tickFormatter={(val) => `Rp ${val / 1000}k`} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0F172A', borderColor: '#334155', borderRadius: '12px' }}
                        labelStyle={{ color: '#E2E8F0', fontWeight: 'bold', fontSize: '11px' }}
                        itemStyle={{ fontSize: '11px' }}
                        formatter={(val: any) => [`Rp ${Number(val || 0).toLocaleString('id-ID')}`]}
                      />
                      <Legend wrapperStyle={{ fontSize: '10px', paddingTop: '10px' }} />
                      <Bar dataKey="Bank" stackId="a" fill="#3B82F6" radius={[0, 0, 0, 0]} />
                      <Bar dataKey="Cash" stackId="a" fill="#10B981" radius={[0, 0, 0, 0]} />
                      <Bar dataKey="E-Wallet" stackId="a" fill="#8B5CF6" radius={[2, 2, 0, 0]} />
                      <Line type="monotone" dataKey="Total" stroke="#F59E0B" strokeWidth={2.5} dot={{ r: 4 }} />
                      {stats.batasHr > 0 && (
                        <ReferenceLine
                          y={stats.batasHr}
                          stroke="#EF4444"
                          strokeDasharray="4 4"
                          label={{ value: `Limit: Rp ${stats.batasHr.toLocaleString('id-ID')}`, fill: '#EF4444', fontSize: 8, position: 'insideTopRight' }}
                        />
                      )}
                    </ComposedChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-slate-500 text-xs italic">
                    Belum ada pengeluaran tercatat dalam rentang ini.
                  </div>
                )}
              </div>
            </div>

            {/* Chart 2: Category Distribution Donut */}
            <div className="glass-card p-5 border-slate-700/50 space-y-3">
              <h3 className="text-sm font-bold text-slate-200">🍩 Distribusi Pengeluaran per Kategori</h3>
              <p className="text-[10px] text-slate-400">Total pembagian spending pengeluaran Bank & Cash</p>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4">
                <div className="h-60 w-full relative flex items-center justify-center">
                  {isMounted && categoryChartData.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={categoryChartData}
                          innerRadius={50}
                          outerRadius={80}
                          paddingAngle={3}
                          dataKey="value"
                        >
                          {categoryChartData.map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip
                          contentStyle={{ backgroundColor: '#0F172A', borderColor: '#334155', borderRadius: '12px' }}
                          itemStyle={{ fontSize: '11px', color: '#FFF' }}
                          formatter={(val: any) => `Rp ${Number(val || 0).toLocaleString('id-ID')}`}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="text-slate-500 text-xs italic">Belum ada data.</div>
                  )}
                  {categoryChartData.length > 0 && (
                    <div className="absolute text-center">
                      <p className="text-[10px] text-slate-400 uppercase font-semibold">Total Spending</p>
                      <p className="text-xs font-black text-white">
                        Rp {categoryChartData.reduce((s, c) => s + c.value, 0).toLocaleString('id-ID')}
                      </p>
                    </div>
                  )}
                </div>

                <div className="flex flex-col justify-center space-y-1.5 text-[11px] overflow-y-auto max-h-[240px] pr-2 font-mono">
                  {categoryChartData.slice(0, 7).map((item, idx) => (
                    <div key={idx} className="flex justify-between items-center bg-slate-900/40 border border-slate-800/40 px-2 py-1 rounded">
                      <div className="flex items-center gap-1.5 truncate max-w-[120px]">
                        <span className="h-2 w-2 rounded-full flex-shrink-0" style={{ backgroundColor: item.color }} />
                        <span className="text-slate-300 truncate" title={item.name}>{item.name}</span>
                      </div>
                      <span className="font-extrabold text-slate-100">Rp {item.value.toLocaleString('id-ID')}</span>
                    </div>
                  ))}
                  {categoryChartData.length > 7 && (
                    <div className="text-[10px] text-slate-500 text-center italic mt-1 font-sans">
                      + {categoryChartData.length - 7} kategori lainnya
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Chart 3: Cashflow Summary Bar Chart */}
            <div className="glass-card p-5 border-slate-700/50 space-y-3">
              <h3 className="text-sm font-bold text-slate-200">⚖️ Ringkasan Arus Kas</h3>
              <p className="text-[10px] text-slate-400">Total volume pemasukan vs pengeluaran bank/cash vs tagihan tertunda</p>

              <div className="h-64 w-full pt-4">
                {isMounted && (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={cashflowChartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                      <XAxis dataKey="name" stroke="#94A3B8" fontSize={10} tickLine={false} />
                      <YAxis stroke="#94A3B8" fontSize={9} tickLine={false} tickFormatter={(val) => `Rp ${val / 1000}k`} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0F172A', borderColor: '#334155', borderRadius: '12px' }}
                        itemStyle={{ fontSize: '11px' }}
                        formatter={(val: any) => [`Rp ${Number(val || 0).toLocaleString('id-ID')}`]}
                      />
                      <Bar dataKey="Nominal" radius={[4, 4, 0, 0]}>
                        {cashflowChartData.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={entry.fill} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            {/* Chart 4: Month-over-Month Comparison */}
            <div className="glass-card p-5 border-slate-700/50 space-y-3">
              <h3 className="text-sm font-bold text-slate-200">📊 Perbandingan Bulanan (Bulan Lalu vs Bulan Ini)</h3>
              <p className="text-[10px] text-slate-400">Perbandingan detail pengeluaran per kategori (Bulan Lalu vs Bulan Ini)</p>

              <div className="h-64 w-full pt-4">
                {isMounted && momComparisonData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={momComparisonData.slice(0, 6)}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                      <XAxis dataKey="kategori" stroke="#94A3B8" fontSize={9} tickLine={false} />
                      <YAxis stroke="#94A3B8" fontSize={9} tickLine={false} tickFormatter={(val) => `Rp ${val / 1000}k`} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0F172A', borderColor: '#334155', borderRadius: '12px' }}
                        itemStyle={{ fontSize: '11px' }}
                        formatter={(val: any) => [`Rp ${Number(val || 0).toLocaleString('id-ID')}`]}
                      />
                      <Legend wrapperStyle={{ fontSize: '10px' }} />
                      <Bar dataKey="Bulan Lalu" fill="#334155" radius={[2, 2, 0, 0]} />
                      <Bar dataKey="Bulan Ini" fill="#3B82F6" radius={[2, 2, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-slate-500 text-xs italic">
                    Belum ada data perbandingan bulanan.
                  </div>
                )}
              </div>
            </div>

            {/* Chart 5: Operational Balance Gauge */}
            <div className="glass-card p-5 border-slate-700/50 flex flex-col items-center justify-center space-y-4">
              <div className="w-full text-left">
                <h3 className="text-sm font-bold text-slate-200">📊 Status Dana Operasional (Gauge)</h3>
                <p className="text-[10px] text-slate-400">Rasio saldo operasional (siap pakai) terhadap total aset riil</p>
              </div>

              {(() => {
                const totalReal = stats.totalReal;
                const saldoOp = stats.saldoOp;
                const gaugeMax = Math.max(totalReal, saldoOp) * 1.2 || 1000000;
                const pct = Math.min(1, Math.max(0, saldoOp / gaugeMax));
                const fillLength = 251.3 * pct;
                const delta = totalReal - saldoOp;

                return (
                  <div className="relative w-full max-w-[280px] h-36 flex flex-col items-center justify-center">
                    <svg width="240" height="130" viewBox="0 0 200 110" className="overflow-visible">
                      <defs>
                        <linearGradient id="gauge-gradient" x1="0%" y1="0%" x2="100%" y2="0%">
                          <stop offset="0%" stopColor="#EF4444" />
                          <stop offset="30%" stopColor="#F59E0B" />
                          <stop offset="70%" stopColor="#10B981" />
                        </linearGradient>
                      </defs>
                      {/* Track */}
                      <path
                        d="M 20 90 A 80 80 0 0 1 180 90"
                        fill="none"
                        strokeWidth="12"
                        strokeLinecap="round"
                        className="stroke-slate-200 dark:stroke-slate-800"
                      />
                      {/* Active fill */}
                      <path
                        d="M 20 90 A 80 80 0 0 1 180 90"
                        fill="none"
                        stroke="url(#gauge-gradient)"
                        strokeWidth="12"
                        strokeDasharray={`${fillLength} 502.6`}
                        strokeLinecap="round"
                      />
                      {/* Pointer */}
                      <line
                        x1="100"
                        y1="90"
                        x2="40"
                        y2="90"
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        transform={`rotate(${pct * 180}, 100, 90)`}
                        className="stroke-slate-800 dark:stroke-slate-100 transition-transform duration-700 ease-out"
                      />
                      <circle cx="100" cy="90" r="6" strokeWidth="2" className="fill-slate-800 dark:fill-slate-100 stroke-slate-100 dark:stroke-slate-900" />
                      <text x="20" y="108" fontSize="8" textAnchor="middle" className="fill-slate-500 dark:fill-slate-400">Rp 0</text>
                      <text x="180" y="108" fontSize="8" textAnchor="middle" className="fill-slate-500 dark:fill-slate-400">
                        Rp {(gaugeMax / 1000).toFixed(0)}k
                      </text>
                    </svg>
                    <div className="absolute bottom-1 text-center">
                      <p className="text-xs font-black text-emerald-400">Rp {saldoOp.toLocaleString('id-ID')}</p>
                      <p className="text-[9px] text-slate-500 font-medium">
                        {delta >= 0 ? `Tabungan: Rp ${delta.toLocaleString('id-ID')}` : `Surplus: Rp ${Math.abs(delta).toLocaleString('id-ID')}`}
                      </p>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Chart 6: Daily Balance Area Chart */}
            <div className="glass-card p-5 border-slate-700/50 space-y-3">
              <h3 className="text-sm font-bold text-slate-200">📈 Tren Akumulasi Saldo (Bank + Cash)</h3>
              <p className="text-[10px] text-slate-400">Pergerakan total saldo operasional riil dari waktu ke waktu</p>

              <div className="h-64 w-full pt-4">
                {isMounted && dailyBalanceChartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={dailyBalanceChartData}>
                      <defs>
                        <linearGradient id="balance-glow" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10B981" stopOpacity={0.25} />
                          <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                      <XAxis dataKey="date" stroke="#94A3B8" fontSize={9} tickLine={false} />
                      <YAxis stroke="#94A3B8" fontSize={9} tickLine={false} tickFormatter={(val) => `Rp ${val / 1000}k`} />
                      <Tooltip
                        contentStyle={{ backgroundColor: '#0F172A', borderColor: '#334155', borderRadius: '12px' }}
                        labelStyle={{ color: '#E2E8F0', fontWeight: 'bold', fontSize: '11px' }}
                        itemStyle={{ fontSize: '11px' }}
                        formatter={(val: any) => [`Rp ${Number(val || 0).toLocaleString('id-ID')}`]}
                      />
                      <Area type="monotone" dataKey="Saldo" stroke="#10B981" strokeWidth={2} fillOpacity={1} fill="url(#balance-glow)" />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-slate-500 text-xs italic">
                    Belum ada transaksi untuk menampilkan tren saldo.
                  </div>
                )}
              </div>
            </div>

          </div>
        </div>
      ) : (
        // 📋 LAPORAN RINGKAS TAB
        <div className="space-y-6">

          {/* Laporan Config Filter */}
          <div className="glass-card p-5 border-slate-700/50 flex flex-col md:flex-row gap-5 items-center">

            <div className="flex items-center gap-3 w-full md:w-auto">
              <CalendarDays className="w-5 h-5 text-emerald-400 flex-shrink-0" />
              <div className="flex bg-slate-900 border border-slate-800 p-0.5 rounded-lg">
                <button
                  onClick={() => setLaporanMode('minggu')}
                  className={`px-3 py-1 rounded text-[11px] font-bold ${laporanMode === 'minggu' ? 'bg-slate-800 text-white' : 'text-slate-400'}`}
                >
                  Mingguan
                </button>
                <button
                  onClick={() => setLaporanMode('bulan')}
                  className={`px-3 py-1 rounded text-[11px] font-bold ${laporanMode === 'bulan' ? 'bg-slate-800 text-white' : 'text-slate-400'}`}
                >
                  Bulanan
                </button>
                <button
                  onClick={() => setLaporanMode('gajian')}
                  className={`px-3 py-1 rounded text-[11px] font-bold ${laporanMode === 'gajian' ? 'bg-emerald-500 text-slate-950 shadow' : 'text-slate-400'}`}
                >
                  Siklus Gajian
                </button>
                <button
                  onClick={() => setLaporanMode('custom')}
                  className={`px-3 py-1 rounded text-[11px] font-bold ${laporanMode === 'custom' ? 'bg-slate-800 text-white' : 'text-slate-400'}`}
                >
                  Kustom
                </button>
              </div>
            </div>

            {laporanMode === 'gajian' && (
              <div className="flex items-center gap-2 w-full md:w-auto animate-fadeIn text-xs">
                <span className="text-slate-400 font-semibold whitespace-nowrap">Pilih Siklus Gajian:</span>
                <select
                  value={selectedGajianOffset}
                  onChange={(e) => setSelectedGajianOffset(Number(e.target.value))}
                  className="bg-slate-900 border border-emerald-500/40 text-emerald-300 font-medium rounded-lg px-2.5 py-1.5 focus:outline-none w-full cursor-pointer"
                >
                  {gajianOptions.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
            )}

            {laporanMode === 'minggu' && (
              <div className="flex items-center gap-2 w-full md:w-auto animate-fadeIn text-xs">
                <span className="text-slate-400 font-semibold whitespace-nowrap">Pilih Minggu:</span>
                <select
                  value={selectedMingguOffset}
                  onChange={(e) => setSelectedMingguOffset(Number(e.target.value))}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white focus:outline-none w-full"
                >
                  {weekOptions.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
            )}

            {laporanMode === 'bulan' && (
              <div className="flex items-center gap-2 w-full md:w-auto animate-fadeIn text-xs">
                <span className="text-slate-400 font-semibold whitespace-nowrap">Pilih Bulan:</span>
                <select
                  value={selectedBulanOffset}
                  onChange={(e) => setSelectedBulanOffset(Number(e.target.value))}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-white focus:outline-none w-full"
                >
                  {monthOptions.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
            )}

            {laporanMode === 'custom' && (
              <div className="flex items-center gap-2 w-full md:w-auto animate-fadeIn text-xs">
                <input
                  type="date"
                  value={laporanCustomStart}
                  onChange={(e) => setLaporanCustomStart(e.target.value)}
                  onClick={(e) => (e.target as any).showPicker()}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-white cursor-pointer"
                />
                <span className="text-slate-500">s/d</span>
                <input
                  type="date"
                  value={laporanCustomEnd}
                  onChange={(e) => setLaporanCustomEnd(e.target.value)}
                  onClick={(e) => (e.target as any).showPicker()}
                  className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-white cursor-pointer"
                />
              </div>
            )}

            <div className="flex-1"></div>

            <span className="text-xs bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-3 py-1 rounded-full font-bold">
              📂 Periode: {reportPeriodLimits.label}
            </span>
          </div>

          {/* Laporan Statistics Dashboard */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">

            {/* Total Pemasukan */}
            <div className="glass-card p-5 border-slate-700/50 flex flex-col justify-between">
              <div>
                <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider mb-1 flex items-center gap-1.5">
                  <ArrowUpRight className="w-4.5 h-4.5 text-emerald-400 bg-emerald-500/10 p-0.5 rounded" /> Total Pemasukan
                </p>
                <p className="text-2xl font-black text-emerald-400">Rp {reportStats.totalIn.toLocaleString('id-ID')}</p>
              </div>
              <p className="text-[10px] text-slate-500 mt-2">Dana masuk pada periode terfilter</p>
            </div>

            {/* Total Pengeluaran */}
            <div className="glass-card p-5 border-slate-700/50 flex flex-col justify-between">
              <div>
                <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider mb-1 flex items-center gap-1.5">
                  <ArrowDownLeft className="w-4.5 h-4.5 text-rose-400 bg-rose-500/10 p-0.5 rounded" /> Total Pengeluaran
                </p>
                <p className="text-2xl font-black text-rose-400">Rp {reportStats.totalOut.toLocaleString('id-ID')}</p>
              </div>
              <p className="text-[10px] text-slate-500 mt-2">Seluruh pengeluaran pada periode terfilter</p>
            </div>

            {/* Net Cash Flow */}
            <div className="glass-card p-5 border-slate-700/50 flex flex-col justify-between">
              <div>
                <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider mb-1">⚖️ Net Cash Flow</p>
                <p className={`text-2xl font-black ${reportStats.netFlow >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  Rp {reportStats.netFlow.toLocaleString('id-ID')}
                </p>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded self-start mt-2 ${reportStats.netFlow >= 0 ? 'bg-emerald-500/10 text-emerald-400' : 'bg-rose-500/10 text-rose-400'}`}>
                {reportStats.netFlow >= 0 ? '📈 SURPLUS' : '📉 DEFISIT'}
              </span>
            </div>

            {/* Rata-rata Harian */}
            <div className="glass-card p-5 border-slate-700/50 flex flex-col justify-between">
              <div>
                <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider mb-1">⏳ Rata-rata Harian</p>
                <p className="text-2xl font-black text-amber-400">Rp {Math.floor(reportStats.avgHarian).toLocaleString('id-ID')}</p>
              </div>
              <p className="text-[10px] text-slate-500 mt-2">Dihitung selama {reportStats.diffDays} hari aktif</p>
            </div>

          </div>

          {/* Prediksi Saldo saat Gajian */}
          <div className="glass-card p-6 border-slate-700/50 space-y-4">
            <h3 className="font-bold text-slate-200 flex items-center gap-2">
              <span>🔮</span> Prediksi Saldo saat Gajian
            </h3>

            <p className="text-xs text-slate-400">
              Kalkulasi didasarkan pada rata-rata pengeluaran 7 hari terakhir (<strong>Rp {Math.round(prediksiGajian.avg7Days).toLocaleString('id-ID')}/hari</strong>) dengan sisa <strong>{stats.sisaHari} hari</strong> menuju tanggal gajian berikutnya.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-2">
              <div className="bg-slate-950/40 p-4 border border-slate-900 rounded-xl">
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mb-1">Rata-rata Pengeluaran (7 Hari)</p>
                <p className="text-lg font-black text-slate-200">Rp {Math.round(prediksiGajian.avg7Days).toLocaleString('id-ID')}</p>
              </div>

              <div className="bg-slate-950/40 p-4 border border-slate-900 rounded-xl">
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mb-1">Proyeksi Pengeluaran s/d Gajian</p>
                <p className="text-lg font-black text-amber-400">Rp {Math.round(prediksiGajian.proyeksiPengeluaran).toLocaleString('id-ID')}</p>
              </div>

              <div className="bg-slate-950/40 p-4 border border-slate-900 rounded-xl">
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mb-1">Prediksi Saldo saat Gajian</p>
                <p className={`text-lg font-black ${prediksiGajian.prediksiSaldo >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  Rp {Math.round(prediksiGajian.prediksiSaldo).toLocaleString('id-ID')}
                </p>
              </div>
            </div>

            {prediksiGajian.prediksiSaldo >= 0 ? (
              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-slate-300 flex items-center gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0 animate-pulse" />
                <span>
                  <strong>Luar biasa!</strong> Prediksi saldo Anda saat gajian diproyeksikan aman/surplus sebesar <strong>Rp {Math.round(prediksiGajian.prediksiSaldo).toLocaleString('id-ID')}</strong>. Pertahankan gaya hidup ini!
                </span>
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-slate-300 flex items-center gap-3">
                <AlertTriangle className="w-5 h-5 text-rose-400 flex-shrink-0" />
                <span>
                  <strong>Perhatian!</strong> Saldo operasional Anda diproyeksikan <strong>defisit sebesar Rp {Math.abs(Math.round(prediksiGajian.prediksiSaldo)).toLocaleString('id-ID')}</strong> pada hari gajian. Disarankan untuk menekan pengeluaran harian hingga di bawah <strong>Rp {(stats.saldoOp / stats.sisaHari > 0 ? Math.floor(stats.saldoOp / stats.sisaHari) : 0).toLocaleString('id-ID')}/hari</strong>.
                </span>
              </div>
            )}
          </div>

          {/* Insights / Tips */}
          <div className="glass-card p-6 border-emerald-500/20 bg-gradient-to-r from-emerald-950/5 to-transparent space-y-4">
            <h3 className="font-bold text-slate-200 flex items-center gap-2">
              <span>💡</span> Insights & Analisis Finansial
            </h3>

            <div className="space-y-2 text-slate-300 text-xs leading-relaxed">
              <div className="flex gap-2 items-start">
                <ChevronRight className="w-4 h-4 text-emerald-400 mt-0.5 flex-shrink-0" />
                <p>
                  Selama periode <strong>{reportPeriodLimits.label}</strong>, Anda mencatatkan rata-rata pengeluaran harian sebesar <strong>Rp {Math.floor(reportStats.avgHarian).toLocaleString('id-ID')}</strong>.
                </p>
              </div>
              <div className="flex gap-2 items-start">
                <ChevronRight className="w-4 h-4 text-emerald-400 mt-0.5 flex-shrink-0" />
                <p>
                  Status arus kas Anda adalah <strong className={reportStats.netFlow >= 0 ? 'text-emerald-400' : 'text-rose-400'}>{reportStats.netFlow >= 0 ? 'Surplus (Menguntungkan)' : 'Defisit (Waspada!)'}</strong> dengan selisih <strong>Rp {Math.abs(reportStats.netFlow).toLocaleString('id-ID')}</strong>.
                </p>
              </div>
              <div className="flex gap-2 items-start">
                <ChevronRight className="w-4 h-4 text-emerald-400 mt-0.5 flex-shrink-0" />
                <p>
                  Jika pengeluaran terus dipertahankan di rata-rata ini, Anda membutuhkan setidaknya <strong>Rp {(Math.floor(reportStats.avgHarian) * 30).toLocaleString('id-ID')}</strong> untuk operasional penuh selama 30 hari ke depan.
                </p>
              </div>
            </div>
          </div>

        </div>
      )}

    </div>
  );
}
