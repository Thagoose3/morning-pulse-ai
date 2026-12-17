/**
 * MorningPulse AI - Daily Briefing & Quotes Generator
 *
 * Runs in GitHub Actions (twice a day). No API keys needed.
 *  - Prices: Yahoo Finance chart API (1 month of daily bars per symbol)
 *  - News:   Google News RSS (Thai) + Yahoo Finance RSS (per symbol, English)
 *
 * Every sentence in the briefing is built from the numbers fetched in this run,
 * so the tone follows the market (no hard-coded "Bullish").
 *
 * Outputs:
 *  1. public/data/quotes.json          prices + computed technical signal + latest news per symbol
 *  2. public/data/daily_briefing.json  the morning briefing shown on the site
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = path.resolve(__dirname, '../public/data');
const TZ = 'Asia/Bangkok';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

// ── Universe ────────────────────────────────────────────────────────────────
const ASSETS = [
  // US stocks
  { sym: 'NVDA', name: 'NVIDIA', group: 'us', cur: '$' },
  { sym: 'TSLA', name: 'Tesla', group: 'us', cur: '$' },
  { sym: 'AAPL', name: 'Apple', group: 'us', cur: '$' },
  { sym: 'MSFT', name: 'Microsoft', group: 'us', cur: '$' },
  { sym: 'PLTR', name: 'Palantir', group: 'us', cur: '$' },
  { sym: 'AMD', name: 'AMD', group: 'us', cur: '$' },
  { sym: 'META', name: 'Meta', group: 'us', cur: '$' },
  { sym: 'GOOGL', name: 'Alphabet', group: 'us', cur: '$' },
  { sym: 'AMZN', name: 'Amazon', group: 'us', cur: '$' },
  { sym: 'COIN', name: 'Coinbase', group: 'us', cur: '$' },
  { sym: 'ARM', name: 'Arm', group: 'us', cur: '$' },
  { sym: 'INTC', name: 'Intel', group: 'us', cur: '$' },
  { sym: 'NFLX', name: 'Netflix', group: 'us', cur: '$' },
  { sym: 'TSM', name: 'TSMC', group: 'us', cur: '$' },
  // Crypto
  { sym: 'BTC-USD', name: 'Bitcoin', group: 'crypto', cur: '$' },
  { sym: 'ETH-USD', name: 'Ethereum', group: 'crypto', cur: '$' },
  { sym: 'SOL-USD', name: 'Solana', group: 'crypto', cur: '$' },
  // Commodities
  { sym: 'GC=F', name: 'ทองคำ', group: 'commodity', cur: '$' },
  { sym: 'BZ=F', name: 'น้ำมันดิบเบรนท์', group: 'commodity', cur: '$' },
  // Thailand
  { sym: '^SET.BK', name: 'SET Index', group: 'thai-index', cur: '' },
  { sym: 'DELTA.BK', name: 'DELTA', group: 'thai', cur: '฿' },
  { sym: 'PTT.BK', name: 'PTT', group: 'thai', cur: '฿' },
  { sym: 'CPALL.BK', name: 'CPALL', group: 'thai', cur: '฿' },
  { sym: 'ADVANC.BK', name: 'ADVANC', group: 'thai', cur: '฿' },
  { sym: 'KBANK.BK', name: 'KBANK', group: 'thai', cur: '฿' },
  { sym: 'SCB.BK', name: 'SCB', group: 'thai', cur: '฿' },
  { sym: 'AOT.BK', name: 'AOT', group: 'thai', cur: '฿' },
  { sym: 'BDMS.BK', name: 'BDMS', group: 'thai', cur: '฿' },
  { sym: 'GULF.BK', name: 'GULF', group: 'thai', cur: '฿' },
  { sym: 'BBL.BK', name: 'BBL', group: 'thai', cur: '฿' },
  { sym: 'OR.BK', name: 'OR', group: 'thai', cur: '฿' },
  // Market gauges (not shown as cards)
  { sym: '^GSPC', name: 'S&P 500', group: 'index', cur: '' },
  { sym: '^IXIC', name: 'Nasdaq', group: 'index', cur: '' },
  { sym: '^VIX', name: 'VIX', group: 'index', cur: '' }
];

// Symbols with per-symbol English headlines from Yahoo RSS
const YAHOO_NEWS_SYMBOLS = ASSETS.filter((a) => ['us', 'crypto', 'commodity'].includes(a.group)).map((a) => a.sym);

// Thai news topics (Google News RSS)
const THAI_NEWS_TOPICS = [
  { key: 'us', category: 'หุ้นสหรัฐฯ', q: 'หุ้นสหรัฐ วอลล์สตรีท' },
  { key: 'crypto', category: 'คริปโต', q: 'บิตคอยน์ คริปโต' },
  { key: 'thai', category: 'หุ้นไทย', q: 'ตลาดหุ้นไทย SET' },
  { key: 'gold', category: 'ทองคำ & น้ำมัน', q: 'ราคาทองคำ น้ำมัน' }
];

// ── Helpers ─────────────────────────────────────────────────────────────────
const round = (n, d = 2) => (Number.isFinite(n) ? parseFloat(n.toFixed(d)) : null);
const pct = (a, b) => (b ? ((a - b) / b) * 100 : 0);
const signed = (n, d = 2) => `${n >= 0 ? '+' : ''}${n.toFixed(d)}%`;
const fmtNum = (n, d = 2) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmtPrice = (a, p) => {
  const d = p >= 1000 ? 0 : 2;
  if (a.cur === '฿') return `${fmtNum(p, 2)} บาท`;
  if (a.group === 'thai-index' || a.group === 'index') return `${fmtNum(p, 2)} จุด`;
  return `${a.cur}${fmtNum(p, d)}`;
};
const cleanSym = (s) => s.replace('.BK', '').replace('-USD', '').replace('^', '').replace('=F', '');

async function fetchText(url, timeout = 8000) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.text();
}

async function withRetry(fn, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw lastErr;
}

/** Bangkok wall-clock parts for a Date */
function bkkParts(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(date).map((p) => [p.type, p.value])
  );
  return { weekday: parts.weekday, hour: parseInt(parts.hour, 10) % 24, minute: parseInt(parts.minute, 10) };
}

/** Minutes offset of a timezone from UTC at a given instant */
function tzOffsetMinutes(timeZone, date = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).formatToParts(date).map((x) => [x.type, x.value])
  );
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return Math.round((asUTC - date.getTime()) / 60000);
}

// ── Prices ──────────────────────────────────────────────────────────────────
async function fetchQuote(asset) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(asset.sym)}?range=1mo&interval=1d`;
  const json = JSON.parse(await withRetry(() => fetchText(url)));
  const r = json?.chart?.result?.[0];
  if (!r?.meta?.regularMarketPrice) throw new Error('no price');

  const q = r.indicators?.quote?.[0] || {};
  const bars = (r.timestamp || [])
    .map((t, i) => ({ t, c: q.close?.[i], h: q.high?.[i], l: q.low?.[i] }))
    .filter((b) => Number.isFinite(b.c));

  const price = r.meta.regularMarketPrice;
  // Last bar is today's (or the last session's) bar; previous close is the one before it.
  const prevClose = bars.length >= 2 ? bars[bars.length - 2].c : r.meta.chartPreviousClose || price;
  if (bars.length) bars[bars.length - 1].c = price;

  const closes = bars.map((b) => b.c);
  const last20 = bars.slice(-20);
  const ago = (n) => (closes.length > n ? closes[closes.length - 1 - n] : closes[0]);

  return {
    symbol: asset.sym,
    name: asset.name,
    group: asset.group,
    price: round(price),
    change24h: round(pct(price, prevClose)),
    changeAmount: round(price - prevClose),
    high24h: round(r.meta.regularMarketDayHigh ?? bars.at(-1)?.h),
    low24h: round(r.meta.regularMarketDayLow ?? bars.at(-1)?.l),
    change5d: round(pct(price, ago(5))),
    change1m: round(pct(price, closes[0])),
    sma5: round(closes.slice(-5).reduce((s, c) => s + c, 0) / Math.min(5, closes.length)),
    sma20: round(last20.reduce((s, b) => s + b.c, 0) / Math.max(1, last20.length)),
    low20: round(Math.min(...last20.map((b) => b.l ?? b.c))),
    high20: round(Math.max(...last20.map((b) => b.h ?? b.c))),
    sparkline: closes.slice(-7).map((c) => round(c)),
    marketTime: r.meta.regularMarketTime ? new Date(r.meta.regularMarketTime * 1000).toISOString() : null,
    updatedAt: new Date().toISOString()
  };
}

/** Rule-based technical read. Labelled in the UI as a computed signal, not advice. */
function technicalSignal(asset, q, news) {
  const aboveSma = pct(q.price, q.sma20);
  const trendUp = q.price > q.sma20 && q.sma5 >= q.sma20;
  const trendDown = q.price < q.sma20 && q.sma5 <= q.sma20;
  const direction = trendUp && q.change5d > 0 ? 'bullish' : trendDown && q.change5d < 0 ? 'bearish' : 'neutral';
  const strength = Math.round(Math.min(90, 45 + Math.abs(aboveSma) * 4 + Math.abs(q.change5d) * 1.5));

  const label = {
    bullish: 'แนวโน้มขาขึ้น (Uptrend)',
    bearish: 'แนวโน้มขาลง (Downtrend)',
    neutral: 'แกว่งในกรอบ (Sideways)'
  }[direction];

  const pos = aboveSma >= 0 ? 'เหนือ' : 'ใต้';
  const reasoning =
    `ราคา ${fmtPrice(asset, q.price)} อยู่${pos}ค่าเฉลี่ย 20 วัน (${fmtPrice(asset, q.sma20)}) ${Math.abs(aboveSma).toFixed(1)}% · ` +
    `5 วัน ${signed(q.change5d, 1)} · 1 เดือน ${signed(q.change1m, 1)}`;

  const top = news?.[0];
  return {
    direction,
    signalLabel: label,
    confidence: strength,
    reasoning,
    support: fmtPrice(asset, q.low20),
    resistance: fmtPrice(asset, q.high20),
    keyNews: top ? top.title : 'ยังไม่มีข่าวใหม่ใน 2 วันที่ผ่านมา',
    sourceUrl: top ? top.link : `https://finance.yahoo.com/quote/${encodeURIComponent(asset.sym)}`
  };
}

// ── News ────────────────────────────────────────────────────────────────────
const decodeXml = (s) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, '')
    .trim();

function parseRss(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const block = m[1];
    const get = (tag) => {
      const mm = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`));
      return mm ? decodeXml(mm[1]) : '';
    };
    let title = get('title');
    let source = get('source');
    // Google News titles end with " - Source"
    if (!source && title.includes(' - ')) source = title.split(' - ').pop();
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    const pub = Date.parse(get('pubDate'));
    items.push({ title, link: get('link'), source: source || 'Yahoo Finance', publishedAt: Number.isFinite(pub) ? new Date(pub).toISOString() : null });
  }
  return items;
}

const isFresh = (n, hours = 48) => !n.publishedAt || Date.now() - Date.parse(n.publishedAt) < hours * 3600 * 1000;

async function fetchYahooNews(sym) {
  try {
    const xml = await withRetry(() => fetchText(`https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(sym)}&region=US&lang=en-US`), 2);
    return parseRss(xml).filter((n) => n.title && isFresh(n)).slice(0, 3);
  } catch {
    return [];
  }
}

async function fetchThaiNews(topic) {
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(topic.q + ' when:2d')}&hl=th&gl=TH&ceid=TH:th`;
    const xml = await withRetry(() => fetchText(url), 2);
    const seen = new Set();
    return parseRss(xml)
      .filter((n) => n.title && isFresh(n) && !seen.has(n.title) && seen.add(n.title))
      .sort((a, b) => Date.parse(b.publishedAt || 0) - Date.parse(a.publishedAt || 0))
      .slice(0, 5)
      .map((n) => ({ ...n, category: topic.category, key: topic.key }));
  } catch {
    return [];
  }
}

const NEG = /(ร่วง|ดิ่ง|ทรุด|ลบ|ลดลง|ปรับลง|ต่ำลง|ปรับตัวลง|ขาดทุน|ดอย|กังวล|เทขาย|ต่ำสุด|วิกฤต|ถล่ม|ซึม|fall|drop|plunge|slump|sink|tumble|loss|fear|sell-?off|down)/i;
const POS = /(พุ่ง|ทะยาน|บวก|เพิ่มขึ้น|ปรับขึ้น|สูงขึ้น|ปรับตัวขึ้น|ฟื้น|สูงสุด|กำไร|แรงซื้อ|รีบาวด์|rise|rall|surge|jump|gain|soar|record|up\b|beat)/i;
const toneOf = (text) => (NEG.test(text) && !POS.test(text) ? 'negative' : POS.test(text) && !NEG.test(text) ? 'positive' : 'neutral');

// ── Phrasing helpers ───────────────────────────────────────────────────────
function moveWord(ch, { up = 'บวก', down = 'ลบ', flat = 'ทรงตัว' } = {}) {
  if (Math.abs(ch) < 0.15) return flat;
  return ch > 0 ? up : down;
}
function strengthWord(ch) {
  const a = Math.abs(ch);
  if (a >= 3) return ch > 0 ? 'พุ่งแรง' : 'ร่วงหนัก';
  if (a >= 1) return ch > 0 ? 'ปรับขึ้น' : 'ปรับลง';
  if (a >= 0.15) return ch > 0 ? 'ขยับขึ้น' : 'อ่อนตัว';
  return 'ทรงตัว';
}

// ── Main ───────────────────────────────────────────────────────────────────
async function run() {
  console.log('🍵 [MorningPulse AI] Fetching market data…');

  let previous = {};
  try {
    previous = JSON.parse(fs.readFileSync(path.join(OUTPUT_DIR, 'quotes.json'), 'utf-8'));
  } catch {
    /* first run */
  }

  // Prices (sequential with a small pause to stay polite to Yahoo)
  const quotes = {};
  let ok = 0;
  for (const a of ASSETS) {
    try {
      quotes[a.sym] = await fetchQuote(a);
      ok++;
      console.log(`✓ ${a.sym.padEnd(10)} ${quotes[a.sym].price} (${signed(quotes[a.sym].change24h)})`);
    } catch (e) {
      const prev = previous[a.sym];
      if (prev?.price) {
        // Older files may lack the trend fields; fill neutral defaults
        quotes[a.sym] = {
          change5d: 0, change1m: 0, sma5: prev.price, sma20: prev.price,
          low20: prev.low24h ?? prev.price, high20: prev.high24h ?? prev.price,
          ...prev, symbol: a.sym, name: a.name, group: a.group, stale: true
        };
        delete quotes[a.sym].news;
        delete quotes[a.sym].forecast;
        console.warn(`! ${a.sym} fetch failed (${e.message}) — keeping previous value from ${prev.updatedAt}`);
      } else {
        console.warn(`✗ ${a.sym} fetch failed (${e.message})`);
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  if (ok < ASSETS.length / 2) {
    console.error(`Only ${ok}/${ASSETS.length} quotes fetched — aborting so the site keeps the last good data.`);
    process.exit(1);
  }

  // News
  const [thaiNewsLists, yahooNewsLists] = await Promise.all([
    Promise.all(THAI_NEWS_TOPICS.map(fetchThaiNews)),
    Promise.all(YAHOO_NEWS_SYMBOLS.map((s) => fetchYahooNews(s).then((n) => [s, n])))
  ]);
  const thaiNews = Object.fromEntries(THAI_NEWS_TOPICS.map((t, i) => [t.key, thaiNewsLists[i]]));
  const symbolNews = Object.fromEntries(yahooNewsLists);
  console.log(`✓ news: ${thaiNewsLists.flat().length} Thai headlines, ${yahooNewsLists.reduce((s, [, n]) => s + n.length, 0)} symbol headlines`);

  // Attach signals + news, write quotes.json (also keyed by clean symbol for the web app)
  const quotesOut = {};
  for (const a of ASSETS) {
    const q = quotes[a.sym];
    if (!q) continue;
    const news = symbolNews[a.sym] || [];
    const entry = { ...q, news, forecast: technicalSignal(a, q, news) };
    quotesOut[a.sym] = entry;
    quotesOut[cleanSym(a.sym)] = entry;
  }
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUTPUT_DIR, 'quotes.json'), JSON.stringify(quotesOut, null, 2), 'utf-8');

  // ── Build the briefing ──
  const Q = (s) => quotes[s];
  const A = (s) => ASSETS.find((a) => a.sym === s);
  const spx = Q('^GSPC'), ndx = Q('^IXIC'), vix = Q('^VIX'), set = Q('^SET.BK');
  const btc = Q('BTC-USD'), eth = Q('ETH-USD'), gold = Q('GC=F'), oil = Q('BZ=F');

  const usStocks = ASSETS.filter((a) => a.group === 'us').map((a) => Q(a.sym)).filter((q) => q && !q.stale);
  const thaiStocks = ASSETS.filter((a) => a.group === 'thai').map((a) => Q(a.sym)).filter((q) => q && !q.stale);
  const watch = ASSETS.filter((a) => ['us', 'crypto', 'commodity', 'thai'].includes(a.group)).map((a) => Q(a.sym)).filter((q) => q && !q.stale);
  const byMove = [...watch].sort((x, y) => y.change24h - x.change24h);
  const topUS = [...usStocks].sort((x, y) => Math.abs(y.change24h) - Math.abs(x.change24h))[0];
  const thaiSorted = [...thaiStocks].sort((x, y) => y.change24h - x.change24h);

  // Market mood 0–100 (VIX level + breadth + S&P vs 20-day average)
  const vixScore = vix ? Math.max(0, Math.min(100, 100 - ((vix.price - 12) / (35 - 12)) * 100)) : 50;
  const breadth = (watch.filter((q) => q.change24h > 0).length / Math.max(1, watch.length)) * 100;
  const momScore = spx ? Math.max(0, Math.min(100, 50 + pct(spx.price, spx.sma20) * 10)) : 50;
  const fearGreedIndex = Math.round(vixScore * 0.4 + breadth * 0.3 + momScore * 0.3);

  const usMove = spx && ndx ? (spx.change24h + ndx.change24h) / 2 : 0;
  let sentiment = 'Neutral';
  if (fearGreedIndex <= 20 || usMove <= -2) sentiment = 'Extreme Fear';
  else if (usMove <= -0.3 || fearGreedIndex < 40) sentiment = 'Bearish';
  else if (usMove >= 1.2 && fearGreedIndex >= 60) sentiment = 'Strong Bullish';
  else if ((usMove >= 0.3 && fearGreedIndex >= 45) || fearGreedIndex > 60) sentiment = 'Bullish';

  // Time-aware framing
  const now = new Date();
  const { weekday, hour } = bkkParts(now);
  const isWeekend = weekday === 'Sat' || weekday === 'Sun';
  const kicker = hour < 12 ? 'ตลาดเช้านี้' : hour < 18 ? 'ตลาดบ่ายนี้' : 'ก่อนตลาดสหรัฐฯ เปิด';

  const generatedAt =
    now.toLocaleDateString('th-TH', { timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) +
    ` • ${now.toLocaleTimeString('th-TH', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })} น.`;

  // Headline: US market, the most notable US mover, Bitcoin
  const parts = [];
  if (spx) parts.push(`S&P 500 ${strengthWord(spx.change24h)} ${signed(spx.change24h)}`);
  if (topUS) parts.push(`${cleanSym(topUS.symbol)} ${signed(topUS.change24h)}`);
  if (btc) parts.push(`Bitcoin $${fmtNum(btc.price, 0)} (${signed(btc.change24h, 1)})`);
  const headline = `${kicker}: ${parts.join(' | ')}`;

  const marketStatusSummary = [
    spx && ndx
      ? `Wall Street ปิด${moveWord(usMove)} S&P 500 ${signed(spx.change24h)} ที่ ${fmtNum(spx.price)} จุด, Nasdaq ${signed(ndx.change24h)}`
      : null,
    vix ? `ดัชนีความกลัว VIX อยู่ที่ ${vix.price.toFixed(1)}${vix.price >= 25 ? ' (นักลงทุนกังวลสูง)' : vix.price <= 15 ? ' (ตลาดผ่อนคลาย)' : ''}` : null,
    set ? `SET ${signed(set.change24h)} ที่ ${fmtNum(set.price)} จุด` : null,
    btc ? `Bitcoin 1 เดือน ${signed(btc.change1m, 1)}` : null
  ]
    .filter(Boolean)
    .join(' · ');

  // Four bullets
  const usLeaders = [...usStocks].sort((x, y) => y.change24h - x.change24h);
  const bUS = spx
    ? `หุ้นสหรัฐฯ: S&P 500 ${strengthWord(spx.change24h)} ${signed(spx.change24h)} · ตัวนำ ${cleanSym(usLeaders[0].symbol)} ${signed(usLeaders[0].change24h)} · ตัวถ่วง ${cleanSym(usLeaders.at(-1).symbol)} ${signed(usLeaders.at(-1).change24h)}`
    : null;
  const bCrypto = btc
    ? `คริปโต: Bitcoin ${strengthWord(btc.change24h)} ${signed(btc.change24h)} ที่ $${fmtNum(btc.price, 0)} (7 วัน ${signed(btc.change5d, 1)}, 1 เดือน ${signed(btc.change1m, 1)})${eth ? ` · ETH $${fmtNum(eth.price, 0)} ${signed(eth.change24h)}` : ''}`
    : null;
  const bThai = set
    ? `หุ้นไทย: SET ${strengthWord(set.change24h)} ${signed(set.change24h)} ที่ ${fmtNum(set.price)} จุด · บวกเด่น ${cleanSym(thaiSorted[0].symbol)} ${signed(thaiSorted[0].change24h)} · ลบเด่น ${cleanSym(thaiSorted.at(-1).symbol)} ${signed(thaiSorted.at(-1).change24h)}`
    : null;
  const bCmd = gold
    ? `ทองคำ ${strengthWord(gold.change24h)} ${signed(gold.change24h)} ที่ $${fmtNum(gold.price, 0)}/oz${oil ? ` · น้ำมันเบรนท์ $${fmtNum(oil.price)} ${signed(oil.change24h)}` : ''}`
    : null;

  const bullets = [
    { text: bUS, key: 'us', q: spx, a: A('^GSPC'), title: 'ตลาดหุ้นสหรัฐฯ' },
    { text: bCrypto, key: 'crypto', q: btc, a: A('BTC-USD'), title: 'ตลาดคริปโต' },
    { text: bThai, key: 'thai', q: set, a: A('^SET.BK'), title: 'ตลาดหุ้นไทย' },
    { text: bCmd, key: 'gold', q: gold, a: A('GC=F'), title: 'ทองคำ & น้ำมัน' }
  ].filter((b) => b.text);

  const detailedArticles = bullets.map((b, i) => {
    const news = thaiNews[b.key] || [];
    const lines = [
      b.q ? `ช่วง 20 วันล่าสุด: ต่ำสุด ${fmtPrice(b.a, b.q.low20)} – สูงสุด ${fmtPrice(b.a, b.q.high20)} · 5 วัน ${signed(b.q.change5d, 1)} · 1 เดือน ${signed(b.q.change1m, 1)}` : null,
      news.length ? `\nข่าวล่าสุด:\n${news.slice(0, 3).map((n) => `• ${n.title} (${n.source})`).join('\n')}` : null
    ].filter(Boolean);
    return {
      id: `art-${i + 1}`,
      title: b.title,
      summary: b.text,
      fullText: lines.join('\n'),
      sourceName: news[0]?.source || 'Yahoo Finance',
      sourceUrl: news[0]?.link || `https://finance.yahoo.com/quote/${encodeURIComponent(b.q?.symbol || '')}`
    };
  });

  // Catalysts: freshest Thai headline per topic, tone from wording; fall back to biggest movers
  const moveForKey = { us: spx?.change24h, crypto: btc?.change24h, thai: set?.change24h, gold: gold?.change24h };
  let keyCatalysts = THAI_NEWS_TOPICS.map((t) => (thaiNews[t.key] || [])[0])
    .filter(Boolean)
    .sort((a, b) => Math.abs(moveForKey[b.key] ?? 0) - Math.abs(moveForKey[a.key] ?? 0))
    .slice(0, 3)
    .map((n, i) => {
      const mv = moveForKey[n.key] ?? 0;
      return {
        id: `cat-${i + 1}`,
        title: n.title,
        impact: Math.abs(mv) >= 1.5 ? 'High' : Math.abs(mv) >= 0.5 ? 'Medium' : 'Low',
        sentiment: toneOf(n.title),
        description: `${n.source} · ตลาดที่เกี่ยวข้องเคลื่อนไหว ${signed(mv)} ใน 24 ชม.`,
        category: n.category,
        fullDetail: {
          overview: `${n.title}\n\nที่มา: ${n.source}${n.publishedAt ? ` · ${new Date(n.publishedAt).toLocaleString('th-TH', { timeZone: TZ, dateStyle: 'medium', timeStyle: 'short' })} น.` : ''}`,
          marketImpact: `${n.category} เคลื่อนไหว ${signed(mv)} ใน 24 ชม.`,
          outlook: 'อ่านข่าวต้นฉบับเพื่อดูรายละเอียดก่อนตัดสินใจ',
          sourceName: n.source,
          sourceUrl: n.link
        }
      };
    });
  if (keyCatalysts.length < 3) {
    const extra = [...watch].sort((x, y) => Math.abs(y.change24h) - Math.abs(x.change24h)).slice(0, 3 - keyCatalysts.length);
    keyCatalysts = keyCatalysts.concat(
      extra.map((q, i) => ({
        id: `cat-m${i}`,
        title: `${cleanSym(q.symbol)} ${strengthWord(q.change24h)} ${signed(q.change24h)}`,
        impact: Math.abs(q.change24h) >= 3 ? 'High' : 'Medium',
        sentiment: q.change24h >= 0 ? 'positive' : 'negative',
        description: `ราคาล่าสุด ${fmtPrice(A(q.symbol), q.price)} · 1 เดือน ${signed(q.change1m, 1)}`,
        category: 'ตัวแรงประจำวัน'
      }))
    );
  }

  // Today's schedule in Bangkok time (US hours shift with daylight saving)
  const nyOffsetH = tzOffsetMinutes('America/New_York', now) / 60; // -5 or -4
  const usOpenBkk = 9.5 - nyOffsetH + 7; // 09:30 New York → Bangkok hour (21.5 in winter, 20.5 in summer)
  const hhmm = (h) => `${String(Math.floor(((h % 24) + 24) % 24)).padStart(2, '0')}:${h % 1 ? '30' : '00'} น.`;
  const watchItemsToday = isWeekend
    ? [{ time: 'ทั้งวัน', event: 'ตลาดหุ้นไทยและสหรัฐฯ ปิดทำการวันหยุดสุดสัปดาห์ (คริปโตยังเปิด 24 ชม.)', impact: 'Low' }]
    : [
        { time: '10:00 น.', event: 'ตลาดหุ้นไทย (SET) เปิดภาคเช้า', impact: 'Medium', forecast: set ? `SET ปิดล่าสุด ${fmtNum(set.price)} จุด (${signed(set.change24h)})` : undefined },
        { time: '16:30 น.', event: 'ตลาดหุ้นไทยปิดภาคบ่าย', impact: 'Low' },
        { time: hhmm(usOpenBkk), event: 'ตลาดหุ้นสหรัฐฯ เปิด', impact: 'High', forecast: spx ? `S&P 500 ล่าสุด ${fmtNum(spx.price)} (${signed(spx.change24h)}) · VIX ${vix ? vix.price.toFixed(1) : '-'}` : undefined },
        { time: hhmm(usOpenBkk + 6.5), event: 'ตลาดหุ้นสหรัฐฯ ปิด (เช้าวันถัดไปตามเวลาไทย)', impact: 'Medium' }
      ];

  const briefing = {
    generatedAt,
    generatedAtISO: now.toISOString(),
    headline,
    readingTimeSeconds: 45,
    sentiment,
    fearGreedIndex,
    fearGreedBasis: 'คำนวณจาก VIX 40% · สัดส่วนสินทรัพย์ที่ปรับขึ้น 30% · S&P 500 เทียบค่าเฉลี่ย 20 วัน 30%',
    marketStatusSummary,
    executiveSummary: bullets.map((b) => b.text),
    detailedArticles,
    keyCatalysts,
    watchItemsToday,
    topGainers: byMove.slice(0, 3).map((q) => ({ symbol: cleanSym(q.symbol), change: q.change24h })),
    topLosers: byMove.slice(-3).reverse().map((q) => ({ symbol: cleanSym(q.symbol), change: q.change24h })),
    dataStats: { quotes: ok, totalSymbols: ASSETS.length, thaiHeadlines: thaiNewsLists.flat().length }
  };

  fs.writeFileSync(path.join(OUTPUT_DIR, 'daily_briefing.json'), JSON.stringify(briefing, null, 2), 'utf-8');
  console.log(`✓ ${headline}`);
  console.log(`✓ sentiment=${sentiment} mood=${fearGreedIndex} · saved briefing + ${Object.keys(quotesOut).length} quote keys`);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
