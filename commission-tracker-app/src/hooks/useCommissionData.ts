import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchLiveRates, type LiveRates } from "../lib/criptoya";
import {
  loadEnabledWallets, saveEnabledWallets, ROUTE_WALLET,
  type EnabledWallets, type SelectableWallet,
} from "../lib/wallets";
import {
  DEFAULTS, withoutRates, applyLiveRates, missingRates,
  type MarketConfig,
} from "../lib/marketConfig";
export type { MarketConfig, RateKey, FeeKey } from "../lib/marketConfig";
import type {
  WalletCommission,
  TransferPath,
  TransferStep,
  ComparisonResult,
} from "../types/commission";
import { appendHistory, type HistoryPoint } from "../lib/history";

const CFG_KEY = "marketConfig.v1";
const MANUAL_KEY = "marketConfig.manualKeys.v1";

const clamp = (v: number, mn: number, mx: number) => Math.max(mn, Math.min(mx, v));
const step = (
  from: string, to: string, type: TransferStep["type"],
  fee: number, feeType: TransferStep["feeType"], amount: number, resultAmount: number | null,
): TransferStep => ({ from, to, type, fee, feeType, amount, resultAmount });

export type { HistoryPoint } from "../lib/history";

// Las tasas guardadas en localStorage se descartan al cargar: serían valores viejos.
// De lo guardado solo se toman las comisiones editadas a mano: el resto sale siempre de DEFAULTS,
// así una comisión corregida en el código (p. ej. Belo 0,5% → $3 fijos) no queda tapada por un valor viejo.
function loadConfig(): MarketConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(CFG_KEY) || "{}");
    const cfg: MarketConfig = { ...DEFAULTS };
    for (const k of loadManual()) {
      if (k in DEFAULTS && typeof saved[k] === "number") (cfg as unknown as Record<string, number>)[k] = saved[k];
    }
    return withoutRates(cfg);
  }
  catch { return { ...DEFAULTS }; }
}

function loadManual(): string[] {
  try { return JSON.parse(localStorage.getItem(MANUAL_KEY) || "[]"); }
  catch { return []; }
}

export function useCommissionData() {
  const [commissions, setCommissions] = useState<WalletCommission[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [fetchFailed, setFetchFailed] = useState(false);
  const [enabledWallets, setEnabledWallets] = useState<EnabledWallets>(loadEnabledWallets);

  const setWalletEnabled = useCallback((id: SelectableWallet, on: boolean) => {
    setEnabledWallets((prev) => {
      const next = { ...prev, [id]: on };
      saveEnabledWallets(next);
      return next;
    });
  }, []);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);
  const [marketConfig, setMarketConfigState] = useState<MarketConfig>(loadConfig);
  const [manualKeys, setManualKeys] = useState<string[]>(loadManual);
  const [liveRates, setLiveRates] = useState<LiveRates | null>(null);

  const cfgRef = useRef(marketConfig);
  const manRef = useRef(manualKeys);
  const ratesRef = useRef<LiveRates | null>(null);
  cfgRef.current = marketConfig;
  manRef.current = manualKeys;

  const persist = (cfg: MarketConfig, man: string[]) => {
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
    localStorage.setItem(MANUAL_KEY, JSON.stringify(man));
  };

  const setMarketConfig = useCallback((key: keyof MarketConfig, value: number) => {
    setMarketConfigState((prev) => {
      const next = { ...prev, [key]: value };
      const man = manRef.current.includes(key) ? manRef.current : [...manRef.current, key];
      setManualKeys(man);
      persist(next, man);
      return next;
    });
  }, []);

  const resetMarketConfig = useCallback(() => {
    const next = applyLiveRates({ ...DEFAULTS }, ratesRef.current, []);
    setMarketConfigState(next);
    setManualKeys([]);
    persist(next, []);
  }, []);

  const buildCommissions = (cfg: MarketConfig, rates: Awaited<ReturnType<typeof fetchLiveRates>> | null): WalletCommission[] => {
    const now = new Date();
    return [
      { name: "Banco en USD", slug: "mercury", achIncoming: 0, achOutgoing: cfg.mercuryAchOut, wireIncoming: 0, wireOutgoing: cfg.mercuryWireOut, internalTransfer: 0, conversionFee: 0, monthlyFee: 0, lastUpdated: now, feeSource: "official-documentation" },
      { name: "Payoneer", slug: "payoneer", achIncoming: cfg.payoneerAchIn, achOutgoing: cfg.payoneerAchOutFixed, wireIncoming: 0, wireOutgoing: 0, internalTransfer: 0, conversionFee: 0, monthlyFee: 0, usdToArsRate: rates?.payoneer ?? undefined, lastUpdated: now, rateSource: "CCL x 0.99 (estimado)", feeSource: "official-documentation" },
      { name: "GrabrFi", slug: "grabrfi", achIncoming: 0, achOutgoing: cfg.grabrfiAchOutPct, achOutgoingMin: cfg.grabrfiAchOutMin, achOutgoingMax: cfg.grabrfiAchOutMax, wireIncoming: 15, wireOutgoing: 0, internalTransfer: 0, conversionFee: 0, monthlyFee: 0, usdToArsRate: rates?.grabrfi ?? undefined, lastUpdated: now, rateSource: "Dolar MEP", feeSource: "official-documentation" },
      { name: "Astropay", slug: "astropay", achIncoming: cfg.astropayReceiveFee, achOutgoing: 3.5, wireIncoming: 0, wireOutgoing: 0, internalTransfer: 0, conversionFee: 2.5, monthlyFee: 0, usdToArsRate: cfg.astropayUsdtToArs ?? undefined, lastUpdated: now, rateSource: "CriptoYa", rateIsManual: manRef.current.includes("astropayUsdtToArs") },
      { name: "Belo", slug: "belo", achIncoming: cfg.beloAchInFixed, achOutgoing: 5, wireIncoming: 20, wireOutgoing: 0, internalTransfer: 0, conversionFee: 0, monthlyFee: 0, usdToArsRate: cfg.beloUsdtToArs ?? undefined, lastUpdated: now, rateSource: "CriptoYa", rateIsManual: manRef.current.includes("beloUsdtToArs") },
      { name: "Santander", slug: "santander", achIncoming: 0, achOutgoing: 0, wireIncoming: 0, wireOutgoing: 0, internalTransfer: 0, conversionFee: 0, monthlyFee: 0, usdToArsRate: rates?.santander ?? undefined, lastUpdated: now, rateSource: "Dolar MEP" },
      { name: "Takenos", slug: "takenos", achIncoming: 0, achOutgoing: 0, wireIncoming: 0, wireOutgoing: 0, internalTransfer: 0, conversionFee: 0, monthlyFee: 0, usdToArsRate: cfg.takenosUsdToArs ?? undefined, lastUpdated: now, rateSource: "TiendaCrypto USDT/ARS (bid), vía CriptoYa", feeSource: "official-documentation", rateIsManual: manRef.current.includes("takenosUsdToArs") },
    ];
  };

  // Histórico: solo tasas de mercado (no dependen del monto). Un punto sin ninguna tasa no se guarda.
  const snapshot = useCallback(() => {
    try {
      const lr = ratesRef.current;
      const point: HistoryPoint = {
        t: Date.now(),
        belo: lr?.belo ?? null,
        binance: lr?.binance ?? null,
        mep: lr?.mep ?? null,
        takenos: lr?.takenos ?? null,
        blue: lr?.blue ?? null,
      };
      if (point.belo == null && point.binance == null && point.mep == null && point.takenos == null && point.blue == null) return;
      appendHistory(point); // conserva los últimos 60 días
    } catch { /* noop */ }
  }, []);

  const calculateComparison = useCallback((amountUSD: number): ComparisonResult => {
    const c = cfgRef.current;
    const list = commissions.length ? commissions : buildCommissions(c, null);
    const bySlug = (s: string) => list.find((w) => w.slug === s)!;
    const mercury = bySlug("mercury");
    const payoneer = bySlug("payoneer");
    const grabrfi = bySlug("grabrfi");
    const beloRate = c.beloUsdtToArs;
    // null si la tasa en vivo no está disponible: la ruta se marca con error, sin valor de respaldo.
    const toARS = (usd: number, rate: number | null | undefined) => (rate ? usd * rate : null);
    const perUSD = (ars: number | null) => (ars == null ? null : ars / amountUSD);

    // R1 AstroPay (Crypto)
    // NOTA: la comisión de conversión de AstroPay (~2.5%) NO se descuenta acá a propósito.
    // `astropayUsdtToArs` viene de CriptoYa `totalBid`, que ya es neto de las comisiones del
    // exchange. Restarla de nuevo sería contarla dos veces. El 2.5% que muestra RatesTable es
    // informativo. Mismo criterio para Binance P2P en R5.
    // GrabrFi (tarifario 3-sep-2026): enviar USDT cuesta 0,5% + $1 sobre el monto en USD y ya
    // incluye la conversión USD→USDT. No se cobra además el ACH saliente (no hay ACH: sale USDT).
    const a = amountUSD - c.mercuryAchOut;
    const wd = (a * c.grabrfiUsdtWithdrawPct) / 100 + c.grabrfiUsdtWithdrawFixed;
    const d = a - wd - c.astropayReceiveFee;
    const r1ARS = toARS(d, c.astropayUsdtToArs);
    const astropayPath: TransferPath = {
      id: "astropay", name: "Banco en USD → GrabrFi → USDT → AstroPay", finalAmountARS: r1ARS,
      effectiveRate: perUSD(r1ARS), totalFees: amountUSD - d,
      missingRate: r1ARS == null ? "AstroPay" : undefined,
      transferMethod: "Banco en USD → GrabrFi: ACH  ·  GrabrFi → AstroPay: USDT (Tron/BSC)",
      steps: [
        step("Banco en USD", "GrabrFi", "ach", c.mercuryAchOut, "fixed", amountUSD, a),
        step("GrabrFi envío USDT (0,5% + $1, incluye conversión)", "Red Cripto", "conversion", wd, "fixed", a, a - wd),
        step("AstroPay (USDT)", "AstroPay (ARS)", "conversion", c.astropayReceiveFee, "fixed", a - wd, r1ARS),
      ],
    };

    // R5 Binance P2P (misma adquisición de USDT que R1; venta P2P 0% al mejor precio)
    const binanceUSDT = a - wd;
    const r5ARS = toARS(binanceUSDT, c.binanceUsdtToArs);
    const binancePath: TransferPath = {
      id: "binance", name: "Banco en USD → GrabrFi → USDT → Binance P2P", finalAmountARS: r5ARS,
      effectiveRate: perUSD(r5ARS), totalFees: amountUSD - binanceUSDT,
      missingRate: r5ARS == null ? "Binance P2P" : undefined,
      transferMethod: "Banco en USD → GrabrFi: ACH  ·  GrabrFi → Binance P2P: USDT (Tron/BSC)",
      steps: [
        step("Banco en USD", "GrabrFi", "ach", c.mercuryAchOut, "fixed", amountUSD, a),
        step("GrabrFi envío USDT (0,5% + $1, incluye conversión)", "Binance (red)", "conversion", wd, "fixed", a, binanceUSDT),
        step("Binance P2P (USDT→ARS)", "ARS", "conversion", 0, "fixed", binanceUSDT, r5ARS),
      ],
    };

    // R2 Payoneer → Belo
    let p = amountUSD - mercury.achOutgoing;
    const pAfterMercury = p;
    p -= (p * payoneer.achIncoming) / 100;
    const pAfterPayoneerRecv = p;
    // Retiro Payoneer USD→USD (a la cuenta US de Belo): fee FIJO desde mar-2025
    // $1.5 estándar (<$50k/mes); $4 si el monto es < umbral (~$400).
    const pOut = p < c.payoneerSmallThreshold ? c.payoneerAchOutSmall : c.payoneerAchOutFixed;
    p -= pOut;
    const pAfterPayoneerRetiro = p;
    p -= c.beloAchInFixed;
    const r2ARS = toARS(p, beloRate);
    const payoneerPath: TransferPath = {
      id: "payoneer", name: "Banco en USD → Payoneer → Belo", finalAmountARS: r2ARS,
      effectiveRate: perUSD(r2ARS), totalFees: amountUSD - p,
      missingRate: r2ARS == null ? "Belo" : undefined,
      transferMethod: "Banco en USD → Payoneer: ACH  ·  Payoneer → Belo: ACH",
      steps: [
        step("Banco en USD", "Payoneer", "ach", mercury.achOutgoing, "fixed", amountUSD, pAfterMercury),
        step("Payoneer recepción", "Payoneer", "ach", payoneer.achIncoming, "percentage", pAfterMercury, pAfterPayoneerRecv),
        step("Payoneer retiro USD", "Belo", "ach", pOut, "fixed", pAfterPayoneerRecv, pAfterPayoneerRetiro),
        step("Belo recepción (ACH, $3 fijos)", "Belo", "ach", c.beloAchInFixed, "fixed", pAfterPayoneerRetiro, p),
        step("Belo (USD)", "Belo (ARS)", "conversion", 0, "fixed", p, r2ARS),
      ],
    };

    // R3 GrabrFi → Belo
    let g = amountUSD - mercury.achOutgoing;
    const gAfterMercury = g;
    g -= clamp((g * grabrfi.achOutgoing) / 100, grabrfi.achOutgoingMin!, grabrfi.achOutgoingMax!);
    const gAfterGrabrfi = g;
    g -= c.beloAchInFixed;
    const r3ARS = toARS(g, beloRate);
    const grabrfiPath: TransferPath = {
      id: "grabrfi", name: "Banco en USD → GrabrFi → Belo", finalAmountARS: r3ARS,
      effectiveRate: perUSD(r3ARS), totalFees: amountUSD - g,
      missingRate: r3ARS == null ? "Belo" : undefined,
      transferMethod: "Banco en USD → GrabrFi: ACH  ·  GrabrFi → Belo: ACH",
      steps: [
        step("Banco en USD", "GrabrFi", "ach", mercury.achOutgoing, "fixed", amountUSD, gAfterMercury),
        step("GrabrFi", "Belo", "ach", grabrfi.achOutgoing, "percentage", gAfterMercury, gAfterGrabrfi),
        step("Belo recepción (ACH, $3 fijos)", "Belo", "ach", c.beloAchInFixed, "fixed", gAfterGrabrfi, g),
        step("Belo (USD)", "Belo (ARS)", "conversion", 0, "fixed", g, r3ARS),
      ],
    };

    // R4 Santander Wire → Dólar MEP (liquidación directa, ¡sin pasar por Belo!)
    // El monto llega a la cuenta USD de Santander vía wire y se convierte directo a ARS
    // operando el dólar MEP ahí mismo. `santander.usdToArsRate` YA es la tasa MEP (ver
    // criptoya.ts: `santander: mep`), así que no hay spread adicional que modelar acá —
    // mismo criterio que R1/R5 con el `totalBid` de CriptoYa.
    const santander = bySlug("santander");
    const s = amountUSD - c.mercuryWireOut;
    const r4ARS = toARS(s, santander.usdToArsRate);
    const santanderPath: TransferPath = {
      id: "santander", name: "Banco en USD Wire → Santander → Dólar MEP", finalAmountARS: r4ARS,
      effectiveRate: perUSD(r4ARS), totalFees: amountUSD - s,
      missingRate: r4ARS == null ? "Dólar MEP" : undefined,
      transferMethod: "Banco en USD → Santander: Wire  ·  Santander → ARS: Dólar MEP",
      steps: [
        step("Banco en USD", "Santander", "wire", c.mercuryWireOut, "fixed", amountUSD, s),
        step("Santander recepción Wire", "Santander", "wire", 0, "fixed", s, s),
        step("Santander (USD)", "ARS (Dólar MEP)", "conversion", 0, "fixed", s, r4ARS),
      ],
    };

    // R6 Takenos (ACH directo, sin intermediarios; 0% en todos los pasos)
    const tk = amountUSD - c.mercuryAchOut;
    const r6ARS = toARS(tk, c.takenosUsdToArs);
    const takenosPath: TransferPath = {
      id: "takenos", name: "Banco en USD → Takenos → CBU/CVU", finalAmountARS: r6ARS,
      effectiveRate: perUSD(r6ARS), totalFees: amountUSD - tk,
      missingRate: r6ARS == null ? "Takenos" : undefined,
      transferMethod: "Banco en USD → Takenos: ACH  ·  Takenos → CBU/CVU: transferencia local",
      steps: [
        step("Banco en USD", "Takenos", "ach", c.mercuryAchOut, "fixed", amountUSD, tk),
        step("Takenos recepción (ACH)", "Takenos", "ach", 0, "percentage", tk, tk),
        step("Takenos (USD)", "CBU/CVU (ARS)", "conversion", 0, "fixed", tk, r6ARS),
      ],
    };

    // Solo compiten (y se muestran) las rutas cuya billetera de destino está seleccionada.
    const paths = [astropayPath, payoneerPath, grabrfiPath, santanderPath, binancePath, takenosPath]
      .filter((x) => enabledWallets[ROUTE_WALLET[x.id]]);
    const best = paths.reduce<TransferPath | null>(
      (m, x) => (x.finalAmountARS != null && (!m || x.finalAmountARS > m.finalAmountARS!) ? x : m), null);
    // Ahorro de la mejor ruta vs. la referencia Banco en USD Wire → Santander → Dólar MEP (R4).
    // Si Santander no está seleccionado no hay referencia: no se calcula.
    const savings = enabledWallets.santander && best && r4ARS != null ? best.finalAmountARS! - r4ARS : null;

    return {
      astropayPath, payoneerPath, grabrfiPath, santanderPath, binancePath, takenosPath, paths,
      recommendation: (best?.id ?? null) as ComparisonResult["recommendation"],
      savings, savingsPercentage: savings != null && r4ARS ? (savings / r4ARS) * 100 : null,
    };
  }, [commissions, enabledWallets]);

  const refreshData = useCallback(async () => {
    setIsLoading(true);
    setFetchFailed(false);
    try {
      const rates = await fetchLiveRates();
      ratesRef.current = rates;
      setLiveRates(rates);
      const next = applyLiveRates(cfgRef.current, rates, manRef.current);
      cfgRef.current = next;
      setMarketConfigState(next);
      localStorage.setItem(CFG_KEY, JSON.stringify(next));
      setCommissions(buildCommissions(next, rates));
      setLastRefresh(new Date());
    } catch (e) {
      const next = applyLiveRates(cfgRef.current, null, manRef.current);
      cfgRef.current = next;
      setMarketConfigState(next);
      setCommissions(buildCommissions(next, null));
      setFetchFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // snapshot histórico cuando cambian las comisiones
  useEffect(() => {
    if (commissions.length) snapshot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commissions]);

  useEffect(() => {
    refreshData();
    const id = setInterval(refreshData, 5 * 60 * 1000);
    const onVis = () => { if (document.visibilityState === "visible") refreshData(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", onVis); };
  }, [refreshData]);

  // El aviso de tasas faltantes solo nombra billeteras seleccionadas (se recalcula al cambiar la selección).
  const error = useMemo(() => {
    if (fetchFailed) return "No se pudieron cargar las tasas en vivo.";
    if (!lastRefresh) return null;
    const missing = missingRates(marketConfig, liveRates, enabledWallets);
    if (enabledWallets.blue && liveRates?.blue == null) missing.push("Dólar Blue");
    return missing.length ? `No se pudo obtener la tasa en vivo de: ${missing.join(", ")}.` : null;
  }, [fetchFailed, lastRefresh, marketConfig, liveRates, enabledWallets]);

  return {
    commissions, isLoading, error, lastRefresh,
    refreshData, calculateComparison,
    marketConfig, setMarketConfig, resetMarketConfig, manualKeys,
    enabledWallets, setWalletEnabled,
    binanceP2p: liveRates?.binance ?? null,
    mep: liveRates?.mep ?? null,
    blue: liveRates?.blue ?? null,
    blueSource: liveRates?.blueSource ?? null,
  };
}
