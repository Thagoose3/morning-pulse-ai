import { MorningBriefingData, TickerItem, SentimentType } from '../types';

// Shown only until daily_briefing.json loads (or if it can't be reached).
// Deliberately contains no prices so nothing stale is ever displayed.
export const FALLBACK_BRIEFING: MorningBriefingData = {
  generatedAt: 'กำลังโหลด…',
  headline: 'กำลังโหลดสรุปตลาดล่าสุด…',
  readingTimeSeconds: 45,
  sentiment: 'Neutral',
  fearGreedIndex: 50,
  marketStatusSummary: '',
  executiveSummary: [],
  keyCatalysts: [],
  watchItemsToday: [],
  topGainers: [],
  topLosers: []
};

export function generateDynamicBriefing(tickers: TickerItem[]): MorningBriefingData {
  const gainers = tickers.filter(t => t.change24h > 0);
  const gainerRatio = gainers.length / Math.max(1, tickers.length);

  let sentiment: SentimentType = 'Neutral';
  let fearGreed = 50;

  if (gainerRatio >= 0.65) {
    sentiment = 'Bullish';
    fearGreed = 68;
  } else if (gainerRatio <= 0.35) {
    sentiment = 'Bearish';
    fearGreed = 38;
  } else {
    sentiment = 'Neutral';
    fearGreed = 52;
  }

  const sortedGainers = [...tickers]
    .sort((a, b) => b.change24h - a.change24h)
    .slice(0, 3)
    .map(t => ({ symbol: t.symbol, change: t.change24h }));

  const sortedLosers = [...tickers]
    .sort((a, b) => a.change24h - b.change24h)
    .slice(0, 2)
    .map(t => ({ symbol: t.symbol, change: t.change24h }));

  return {
    ...FALLBACK_BRIEFING,
    sentiment,
    fearGreedIndex: fearGreed,
    topGainers: sortedGainers,
    topLosers: sortedLosers
  };
}

export async function loadMorningBriefing(currentTickers: TickerItem[]): Promise<MorningBriefingData> {
  try {
    const res = await fetch(`./data/daily_briefing.json?t=${Math.floor(Date.now() / 300000)}`, { cache: 'no-cache' });
    if (res.ok) {
      const data = await res.json();
      return data;
    }
  } catch (e) {
    // fallback
  }
  return generateDynamicBriefing(currentTickers);
}
