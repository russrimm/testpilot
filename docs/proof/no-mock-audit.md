# No-mock-data audit

Generated 2026-11-09T04:11:36.661Z by `npm run audit`. Overall: **PASS**

## Static scan
- Source files scanned: 19 (`server/`, `web/src/`)
- Mock/fake/placeholder markers found: 0 (plus 2 expected mentions: the "nothing is simulated" banner and the chat input's HTML placeholder attribute)
- Mock-data libraries in dependencies: none
- Bundled data files under `server/`: none

## Runtime: every tool made real outbound requests (13 requests)
| Tool | Requests | Hosts | Result |
|---|---|---|---|
| `geocode_location` | 1 | geocoding-api.open-meteo.com | ok: Open-Meteo Geocoding API |
| `get_renewable_forecast` | 1 | api.open-meteo.com | ok: Open-Meteo Forecast API |
| `get_latest_prices` | 1 | mis.nyiso.com | ok: NYISO public real-time zonal LBMP (mis.nyiso.com) |
| `get_price_history` | 1 | mis.nyiso.com | ok: NYISO public real-time zonal LBMP (mis.nyiso.com) |
| `get_zonal_load` | 1 | mis.nyiso.com | ok: NYISO public real-time integrated load (mis.nyiso.com) |
| `get_active_alerts` | 1 | api.weather.gov | ok: NOAA National Weather Service (api.weather.gov) |
| `get_hourly_forecast` | 2 | api.weather.gov | ok: NOAA National Weather Service (api.weather.gov) |
| `get_recent_earthquakes` | 1 | earthquake.usgs.gov | ok: USGS Earthquake Catalog (earthquake.usgs.gov FDSN) |
| `list_issues` | 1 | api.github.com | ok: GitHub REST API |
| `get_issue` | 2 | api.github.com | ok: GitHub REST API |
| `search_issues` | 1 | api.github.com | ok: GitHub Search API |

Hosts contacted: api.github.com, api.open-meteo.com, api.weather.gov, earthquake.usgs.gov, geocoding-api.open-meteo.com, mis.nyiso.com

## Independent agreement checks
- PASS: USGS event count equals the tool's total (tool=158 usgs=158)
- PASS: NYISO price interval is recent and not in the future (interval=11/08/2026 23:10:00 age=2 min)
- PASS: NYISO N.Y.C. price equals the raw CSV row (tool=32.15 csv=32.15)
- PASS: GitHub newest open issue equals the tool's newest (tool=#2911 github=#2911)
- PASS: NWS location equals the tool's location (tool=Midland, TX nws=Midland)
