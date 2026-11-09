import { getJson, safely } from "../http.js";
import { tool } from "../types.js";

interface GeoResult { name: string; admin1?: string; country?: string; latitude: number; longitude: number; timezone?: string; population?: number }

export const geocodeTool = tool<{ query: string }>(
  "geocode_location",
  "Resolve a place name (e.g. 'Midland, TX' or 'Houston') to latitude/longitude using Open-Meteo geocoding. Use this before any tool that needs coordinates.",
  { query: { type: "string", description: "Place name; a city alone works best, add region/country to disambiguate" } },
  ["query"],
  ({ query }) =>
    safely(async () => {
      // The geocoder matches on the place name only, so "Midland, TX" is searched as "Midland" and filtered by region.
      const [place, ...rest] = query.split(",").map((s) => s.trim());
      const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=10&language=en&format=json`;
      const data = await getJson<{ results?: GeoResult[] }>(url);
      const hint = rest.join(" ").toLowerCase();
      const results = (data.results ?? []).filter((r) => !hint || `${r.admin1 ?? ""} ${r.country ?? ""}`.toLowerCase().includes(hint) || hint.length <= 3);
      return {
        source: "Open-Meteo Geocoding API",
        results: (results.length ? results : data.results ?? []).slice(0, 5).map((r) => ({ name: r.name, region: r.admin1, country: r.country, latitude: r.latitude, longitude: r.longitude, timezone: r.timezone })),
      };
    }),
);

const HOURLY = ["temperature_2m", "cloud_cover", "shortwave_radiation", "wind_speed_100m", "wind_gusts_10m"].join(",");

/** Normalized wind-turbine power curve (cut-in 3 m/s, rated 12 m/s, cut-out 25 m/s) at hub-height wind speed. */
export const windCapacityFactor = (ms: number) => (ms < 3 || ms >= 25 ? 0 : ms >= 12 ? 1 : (ms ** 3 - 27) / (12 ** 3 - 27));

/** Simple PV model: plane-of-array ≈ GHI, 1 kW/m² STC, 0.80 performance ratio. */
export const solarCapacityFactor = (ghiWm2: number) => Math.min(1, Math.max(0, (ghiWm2 / 1000) * 0.8));

export const renewableForecastTool = tool<{ latitude: number; longitude: number; hours?: number }>(
  "get_renewable_forecast",
  "Hourly weather-driven forecast for a site from Open-Meteo, with estimated solar and wind capacity factors (0-1) per hour and per-day summaries. Times are in the site's local timezone.",
  {
    latitude: { type: "number", description: "Site latitude" },
    longitude: { type: "number", description: "Site longitude" },
    hours: { type: "number", description: "Forecast horizon in hours (1-96, default 48)" },
  },
  ["latitude", "longitude"],
  ({ latitude, longitude, hours }) =>
    safely(async () => {
      const horizon = Math.min(96, Math.max(1, Math.round(hours ?? 48)));
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&hourly=${HOURLY}&wind_speed_unit=ms&forecast_days=5&timezone=auto`;
      const data = await getJson<any>(url);
      const h = data.hourly;
      const nowIso = new Date(Date.now() + data.utc_offset_seconds * 1000).toISOString().slice(0, 13);
      const start = Math.max(0, (h.time as string[]).findIndex((t) => t.slice(0, 13) >= nowIso));
      const rows = (h.time as string[]).slice(start, start + horizon).map((time, i) => {
        const j = start + i;
        return {
          time,
          tempC: h.temperature_2m[j],
          cloudPct: h.cloud_cover[j],
          ghiWm2: h.shortwave_radiation[j],
          wind100mMs: h.wind_speed_100m[j],
          gust10mMs: h.wind_gusts_10m[j],
          solarCF: +solarCapacityFactor(h.shortwave_radiation[j]).toFixed(3),
          windCF: +windCapacityFactor(h.wind_speed_100m[j]).toFixed(3),
        };
      });
      const byDay = new Map<string, typeof rows>();
      for (const r of rows) byDay.set(r.time.slice(0, 10), [...(byDay.get(r.time.slice(0, 10)) ?? []), r]);
      const mean = (xs: number[]) => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(3) : 0);
      return {
        source: "Open-Meteo Forecast API",
        site: { latitude: data.latitude, longitude: data.longitude, elevationM: data.elevation, timezone: data.timezone },
        assumptions: "solarCF = GHI/1000 x 0.80 performance ratio; windCF from a generic turbine curve (cut-in 3, rated 12, cut-out 25 m/s) applied to 100 m wind. Indicative only, not a plant-specific model.",
        daily: [...byDay].map(([day, rs]) => ({ day, hours: rs.length, meanSolarCF: mean(rs.map((r) => r.solarCF)), meanWindCF: mean(rs.map((r) => r.windCF)), peakGhiWm2: Math.max(...rs.map((r) => r.ghiWm2)), peakWind100mMs: Math.max(...rs.map((r) => r.wind100mMs)) })),
        hourly: rows,
      };
    }),
);
