import { getText, parseCsv, safely } from "../http.js";
import { tool } from "../types.js";

const BASE = "http://mis.nyiso.com/public/csv";
const cache = new Map<string, { at: number; rows: Record<string, string>[] }>();

/** yyyymmdd for a date in New York time, which NYISO uses to name its daily files. */
export function nyDate(daysAgo = 0): string {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  return parts.replaceAll("-", "");
}

async function daily(dataset: "realtime" | "pal", suffix: string, daysAgo = 0) {
  const url = `${BASE}/${dataset}/${nyDate(daysAgo)}${suffix}.csv`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 60_000) return hit.rows;
  const rows = parseCsv(await getText(url));
  cache.set(url, { at: Date.now(), rows });
  return rows;
}

const stamp = (r: Record<string, string>) => r["Time Stamp"];
const num = (s: string) => Number.parseFloat(s);

/** Sortable key (yyyymmddhhmm) for NYISO's "MM/DD/YYYY HH:mm:ss" local-time stamps. */
const stampKey = (s: string) => {
  const m = s.match(/(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d)/);
  return m ? `${m[3]}${m[1]}${m[2]}${m[4]}${m[5]}` : "";
};

/** Current New York wall-clock time as a stampKey. */
const nowKey = () => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}${p.month}${p.day}${p.hour}${p.minute}`;
};

/**
 * The real-time price file also carries forward-looking 15-minute advisory intervals (RTD look-ahead) after the
 * 5-minute actuals. Those are forecasts, so only intervals at or before "now" are treated as real-time data.
 */
const actuals = (rows: Record<string, string>[]) => {
  const now = nowKey();
  return rows.filter((r) => stampKey(stamp(r)) <= now);
};

const latest = (rows: Record<string, string>[]) => {
  const last = stamp(rows[rows.length - 1]);
  return rows.filter((r) => stamp(r) === last);
};

export const latestPricesTool = tool(
  "get_latest_prices",
  "Latest 5-minute real-time locational based marginal price (LBMP, $/MWh) for every NYISO zone, including congestion and losses components. Timestamps are New York local time.",
  {},
  [],
  () =>
    safely(async () => {
      let pool = actuals(await daily("realtime", "realtime_zone").catch(() => []));
      if (!pool.length) pool = await daily("realtime", "realtime_zone", 1); // just after midnight, today's file is missing or has no actuals yet
      const rows = latest(pool);
      return {
        source: "NYISO public real-time zonal LBMP (mis.nyiso.com)",
        interval: stamp(rows[0]),
        timezone: "America/New_York",
        note: "Latest actual 5-minute interval at or before now; forward-looking advisory intervals in the file are excluded.",
        zones: rows.map((r) => ({ zone: r.Name, lbmp: num(r["LBMP ($/MWHr)"]), losses: num(r["Marginal Cost Losses ($/MWHr)"]), congestion: num(r["Marginal Cost Congestion ($/MWHr)"]) })),
      };
    }),
);

export const priceHistoryTool = tool<{ zone: string; hours?: number }>(
  "get_price_history",
  "Hourly summary (mean/min/max LBMP in $/MWh) of NYISO real-time prices for one zone over the last N hours, with the most recent 5-minute interval.",
  {
    zone: { type: "string", description: "NYISO zone name exactly as returned by get_latest_prices, e.g. N.Y.C., LONGIL, WEST, CAPITL" },
    hours: { type: "number", description: "Look-back window in hours (1-48, default 12)" },
  },
  ["zone"],
  ({ zone, hours }) =>
    safely(async () => {
      const span = Math.min(48, Math.max(1, Math.round(hours ?? 12)));
      const today = actuals(await daily("realtime", "realtime_zone").catch(() => []));
      const rows = [...(await daily("realtime", "realtime_zone", 1).catch(() => [])), ...today].filter((r) => r.Name.toLowerCase() === zone.toLowerCase());
      if (!rows.length) return { error: `No data for zone '${zone}'. Call get_latest_prices to list valid zone names.` };
      const recent = rows.slice(-span * 12);
      const byHour = new Map<string, number[]>();
      for (const r of recent) {
        const [d, t] = stamp(r).split(" ");
        const key = `${d} ${t.slice(0, 2)}:00`;
        byHour.set(key, [...(byHour.get(key) ?? []), num(r["LBMP ($/MWHr)"])]);
      }
      return {
        source: "NYISO public real-time zonal LBMP (mis.nyiso.com)",
        zone: rows[0].Name,
        timezone: "America/New_York",
        latestInterval: { time: stamp(recent[recent.length - 1]), lbmp: num(recent[recent.length - 1]["LBMP ($/MWHr)"]) },
        hourly: [...byHour].map(([hour, v]) => ({ hour, meanLbmp: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2), minLbmp: Math.min(...v), maxLbmp: Math.max(...v) })),
      };
    }),
);

export const zonalLoadTool = tool(
  "get_zonal_load",
  "Latest integrated real-time actual load (MW) for every NYISO zone plus the system total.",
  {},
  [],
  () =>
    safely(async () => {
      // The load file for a new day is published later than the price file, so just after midnight use yesterday's.
      const rows = latest(await daily("pal", "pal").catch(() => daily("pal", "pal", 1)));
      const zones = rows.map((r) => ({ zone: r.Name, loadMw: +num(r.Load).toFixed(1) }));
      return {
        source: "NYISO public real-time integrated load (mis.nyiso.com)",
        interval: `${stamp(rows[0])} ${rows[0]["Time Zone"]}`,
        totalLoadMw: +zones.reduce((a, z) => a + z.loadMw, 0).toFixed(1),
        zones,
      };
    }),
);
