import { getJson, safely } from "../http.js";
import { tool } from "../types.js";

const NWS = "https://api.weather.gov";
// NWS asks callers to identify themselves; there is no API key.
const nwsHeaders = { Accept: "application/geo+json" };

const trim = (s: string | null | undefined, n: number) => (s && s.length > n ? `${s.slice(0, n)}…` : s ?? "");

export const activeAlertsTool = tool<{ latitude: number; longitude: number }>(
  "get_active_alerts",
  "Active National Weather Service watches/warnings/advisories (lightning, high wind, flood, heat, winter weather, etc.) at a US location.",
  { latitude: { type: "number", description: "Site latitude (US only)" }, longitude: { type: "number", description: "Site longitude (US only)" } },
  ["latitude", "longitude"],
  ({ latitude, longitude }) =>
    safely(async () => {
      const data = await getJson<any>(`${NWS}/alerts/active?point=${latitude.toFixed(4)},${longitude.toFixed(4)}`, { headers: nwsHeaders });
      return {
        source: "NOAA National Weather Service (api.weather.gov)",
        asOf: data.updated,
        count: data.features.length,
        alerts: data.features.map((f: any) => ({
          event: f.properties.event,
          severity: f.properties.severity,
          urgency: f.properties.urgency,
          headline: f.properties.headline,
          area: f.properties.areaDesc,
          effective: f.properties.effective,
          expires: f.properties.expires,
          instruction: trim(f.properties.instruction, 400),
          description: trim(f.properties.description, 600),
        })),
      };
    }),
);

export const hourlyForecastTool = tool<{ latitude: number; longitude: number; hours?: number }>(
  "get_hourly_forecast",
  "Hourly NWS forecast for a US location: temperature, wind speed/gusts, precipitation chance and short forecast text (mentions of thunderstorms indicate lightning risk).",
  {
    latitude: { type: "number", description: "Site latitude (US only)" },
    longitude: { type: "number", description: "Site longitude (US only)" },
    hours: { type: "number", description: "Number of hours (1-48, default 24)" },
  },
  ["latitude", "longitude"],
  ({ latitude, longitude, hours }) =>
    safely(async () => {
      const point = await getJson<any>(`${NWS}/points/${latitude.toFixed(4)},${longitude.toFixed(4)}`, { headers: nwsHeaders });
      const forecast = await getJson<any>(point.properties.forecastHourly, { headers: nwsHeaders });
      const n = Math.min(48, Math.max(1, Math.round(hours ?? 24)));
      return {
        source: "NOAA National Weather Service (api.weather.gov)",
        location: `${point.properties.relativeLocation?.properties?.city ?? ""}, ${point.properties.relativeLocation?.properties?.state ?? ""}`,
        updated: forecast.properties.updateTime,
        periods: forecast.properties.periods.slice(0, n).map((p: any) => ({
          start: p.startTime,
          temperature: `${p.temperature} ${p.temperatureUnit}`,
          wind: `${p.windSpeed} ${p.windDirection}`,
          precipChancePct: p.probabilityOfPrecipitation?.value,
          humidityPct: p.relativeHumidity?.value,
          summary: p.shortForecast,
        })),
      };
    }),
);
