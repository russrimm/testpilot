# No-mock-data audit

Generated 2026-11-09T05:41:05.458Z by `npm run audit`. Overall: **PASS**

## Static scan
- Source files scanned: 26 (`server/`, `web/src/`)
- Mock/fake/placeholder markers found: 0 (plus 2 expected mentions: the "nothing is simulated" banner and the chat input's HTML placeholder attribute)
- Mock-data libraries in dependencies: none
- Bundled data files under `server/`: none

## Runtime: every tool made real outbound requests (24 requests)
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
| `get_msrc_release` | 2 | api.msrc.microsoft.com | ok: Microsoft Security Response Center CVRF API (api.msrc.microsoft.com/cvrf/v3.0) |
| `get_cisa_kev` | 1 | www.cisa.gov | ok: CISA Known Exploited Vulnerabilities catalog (cisa.gov) |
| `get_epss` | 1 | api.first.org | ok: FIRST.org EPSS API (api.first.org/data/v1/epss) |
| `lookup_cve` | 3 | api.first.org, services.nvd.nist.gov, api.msrc.microsoft.com | ok: NVD API 2.0 + CISA KEV + FIRST.org EPSS + MSRC |
| `prioritize_patches` | 4 | api.first.org | ok: MSRC CVRF + CISA KEV + FIRST.org EPSS |

Hosts contacted: api.first.org, api.github.com, api.msrc.microsoft.com, api.open-meteo.com, api.weather.gov, earthquake.usgs.gov, geocoding-api.open-meteo.com, mis.nyiso.com, services.nvd.nist.gov, www.cisa.gov

## Independent agreement checks
- PASS: USGS event count equals the tool's total (tool=157 usgs=157)
- PASS: NYISO price interval is recent and not in the future (interval=11/09/2026 00:40:00 age=1 min)
- PASS: NYISO N.Y.C. price equals the raw CSV row (tool=27.77 csv=27.77)
- PASS: GitHub newest open issue equals the tool's newest (tool=#2911 github=#2911)
- PASS: NWS location equals the tool's location (tool=Midland, TX nws=Midland)
- PASS: CISA KEV catalog total equals the tool's (tool=1769 (v2026.11.06) cisa=1769 (v2026.11.06))
- PASS: EPSS score equals FIRST.org's (tool=0.99999 first=0.99999)
- PASS: MSRC CVE count equals the raw CVRF document (tool=93 msrc=93 (2026-Nov))
- PASS: NVD CVSS score equals the tool's (tool=10 nvd=10)
