import { getJson, safely } from "../http.js";
import { tool } from "../types.js";

/** Rough bounding boxes for US oil & gas basins (lat/lon), used as search presets. */
const REGIONS: Record<string, { label: string; minLat: number; maxLat: number; minLon: number; maxLon: number }> = {
  permian: { label: "Permian Basin (West Texas / SE New Mexico)", minLat: 30.5, maxLat: 33.5, minLon: -105, maxLon: -100 },
  oklahoma: { label: "Oklahoma", minLat: 33.6, maxLat: 37, minLon: -103, maxLon: -94.4 },
  eagle_ford: { label: "Eagle Ford (South Texas)", minLat: 28, maxLat: 30.2, minLon: -100.2, maxLon: -96.8 },
  bakken: { label: "Bakken (Williston Basin)", minLat: 46, maxLat: 49, minLon: -105, maxLon: -101 },
};

interface Quake { time: string; magnitude: number; place: string; depthKm: number; latitude: number; longitude: number; url: string }

export const earthquakesTool = tool<{ region?: string; latitude?: number; longitude?: number; radiusKm?: number; days?: number; minMagnitude?: number }>(
  "get_recent_earthquakes",
  `Recent earthquakes from the USGS catalog for an oil & gas basin preset (${Object.keys(REGIONS).join(", ")}) or a point + radius. Returns events plus summary statistics (counts by magnitude band and by week, largest event).`,
  {
    region: { type: "string", description: "Basin preset", enum: Object.keys(REGIONS) },
    latitude: { type: "number", description: "Center latitude (when no region)" },
    longitude: { type: "number", description: "Center longitude (when no region)" },
    radiusKm: { type: "number", description: "Search radius in km for point searches (default 100, max 500)" },
    days: { type: "number", description: "Look-back window in days (1-365, default 30)" },
    minMagnitude: { type: "number", description: "Minimum magnitude (default 2.0)" },
  },
  [],
  (a) =>
    safely(async () => {
      const days = Math.min(365, Math.max(1, Math.round(a.days ?? 30)));
      const minMag = a.minMagnitude ?? 2;
      const start = new Date(Date.now() - days * 86_400_000).toISOString();
      const params = new URLSearchParams({ format: "geojson", starttime: start, minmagnitude: String(minMag), orderby: "time", limit: "500" });
      let area: string;
      const preset = a.region ? REGIONS[a.region] : undefined;
      if (a.region && !preset) return { error: `Unknown region '${a.region}'. Use one of: ${Object.keys(REGIONS).join(", ")}, or give latitude/longitude.` };
      if (preset) {
        params.set("minlatitude", String(preset.minLat)); params.set("maxlatitude", String(preset.maxLat));
        params.set("minlongitude", String(preset.minLon)); params.set("maxlongitude", String(preset.maxLon));
        area = preset.label;
      } else if (a.latitude !== undefined && a.longitude !== undefined) {
        const r = Math.min(500, Math.max(1, a.radiusKm ?? 100));
        params.set("latitude", String(a.latitude)); params.set("longitude", String(a.longitude)); params.set("maxradiuskm", String(r));
        area = `${r} km around ${a.latitude}, ${a.longitude}`;
      } else {
        return { error: "Provide either a region preset or latitude and longitude." };
      }
      const data = await getJson<any>(`https://earthquake.usgs.gov/fdsnws/event/1/query?${params}`);
      const events: Quake[] = data.features.map((f: any) => ({
        time: new Date(f.properties.time).toISOString(),
        magnitude: f.properties.mag,
        place: f.properties.place,
        depthKm: f.geometry.coordinates[2],
        latitude: f.geometry.coordinates[1],
        longitude: f.geometry.coordinates[0],
        url: f.properties.url,
      }));
      const band = (lo: number, hi: number) => events.filter((e) => e.magnitude >= lo && e.magnitude < hi).length;
      const perWeek = new Map<string, number>();
      for (const e of events) {
        const weeksAgo = Math.floor((Date.now() - Date.parse(e.time)) / (7 * 86_400_000));
        perWeek.set(`week -${weeksAgo}`, (perWeek.get(`week -${weeksAgo}`) ?? 0) + 1);
      }
      const largest = events.reduce<Quake | undefined>((m, e) => (!m || e.magnitude > m.magnitude ? e : m), undefined);
      return {
        source: "USGS Earthquake Catalog (earthquake.usgs.gov FDSN)",
        area,
        window: { from: start, to: new Date().toISOString(), days },
        minMagnitude: minMag,
        totalEvents: events.length,
        truncated: events.length >= 500,
        largest,
        countsByMagnitude: { "2-3": band(2, 3), "3-4": band(3, 4), "4-5": band(4, 5), "5+": band(5, 99) },
        countsByWeek: Object.fromEntries(perWeek),
        events: events.slice(0, 40),
      };
    }),
);
