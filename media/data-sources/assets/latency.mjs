// Sanitized GET /api/metrics?window=1h response from the existing local server.
// Only these final values are telemetry. Intermediate values are choreography.
export const snapshot = {
  capturedAt: "2026-11-14T04:47:27.626Z",
  endpoint: "http://127.0.0.1:3001/api/metrics?window=1h",
  sources: [
    { id: "github", label: "GitHub API", ms: 107, checkedAt: 1794631613890 },
    { id: "nws", label: "NOAA Weather Service", ms: 325, checkedAt: 1794631614110 },
    { id: "usgs", label: "USGS Earthquakes", ms: 445, checkedAt: 1794631614229 },
    { id: "nyiso", label: "NYISO market files", ms: 511, checkedAt: 1794631614296 },
    { id: "openmeteo", label: "Open-Meteo", ms: 311, checkedAt: 1794631614097 },
    { id: "msrc", label: "Microsoft MSRC", ms: 684, checkedAt: 1794631614531 },
    { id: "kev", label: "CISA KEV catalog", ms: 255, checkedAt: 1794631614041 },
    { id: "epss", label: "FIRST.org EPSS", ms: 136, checkedAt: 1794631613923 },
    { id: "copilot", label: "Copilot SDK", ms: null, checkedAt: 1794631614532 },
  ],
};

export const FPS = 30;
export const DURATION = 10;
export const FINAL_FRAME = DURATION - 1 / FPS;
export const BAR_X = 254;
export const BAR_WIDTH = 270;
export const rankedSources = [...snapshot.sources].sort((a, b) =>
  a.ms === null ? 1 : b.ms === null ? -1 : b.ms - a.ms);

const smooth = (p) => p * p * (3 - 2 * p);
const times = [0, 1.5, 2.5, 3.5, 4.8, 6, 8];
const normal = [0, 0.16, 0.30, 0.50, 0.64, 0.78, 1];
const leader = [0, 0.22, 0.36, 0.42, 0.50, 0.78, 1];
const challenger = [0, 0.22, 0.36, 0.68, 0.78, 0.90, 1];

export function frameAt(time) {
  const t = Math.max(0, Math.min(DURATION, time));
  const interpolate = (values) => {
    if (t >= 8) return 1;
    const i = times.findIndex((end) => end > t) - 1;
    const p = smooth((t - times[i]) / (times[i + 1] - times[i]));
    return values[i] + (values[i + 1] - values[i]) * p;
  };
  // Only the decorative leader cap moves during the settled-data hold.
  const pulse = t <= 8.6 || t >= FINAL_FRAME ? 0
    : t <= 9 ? smooth((t - 8.6) / 0.4)
      : 1 - smooth((t - 9) / (FINAL_FRAME - 9));
  return {
    pulsePx: 16 * pulse,
    flare: pulse,
    rows: rankedSources.map((source, i) => {
      const value = source.ms === null ? null
        : source.ms * interpolate(i === 0 ? leader : i === 1 ? challenger : normal);
      return {
        ...source,
        value,
        label: value === null ? "Not measured" : `${Math.round(value)} ms`,
        width: value === null ? null : value / rankedSources[0].ms * BAR_WIDTH,
      };
    }),
  };
}
