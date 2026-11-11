# Platform comparison results

Generated 2026-11-11T22:14:24.897Z by `npm run compare`: each agent was asked its fixed question 2 times, every deployment at the same moment, and each answer was checked against the public source (USGS, CISA KEV, NWS) by `server/compare.ts`. The checks are heuristic; read the per-run notes in `compare-results.json`.

Cost basis: **measured** = reported by the service; **calculated** = reported tokens x published price; **estimated** = rate card applied to something the service does not report; **unknown** = no usage reported. Only the Copilot SDK figure is the service's own measurement.

### seismicity-monitor

| Platform | Accuracy over 2 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 8.4 s | 1 | $0.0326 (measured) | $32.60 |
| Standard Harness Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 9.7 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 14.0 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 1 correct, 0 partial, 1 wrong, 0 declined | 17.3 s | 1 | $0.0118 (calculated) | $11.80 |

### zero-day-triage

| Platform | Accuracy over 2 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 7.5 s | 1 | $0.0338 (measured) | $33.80 |
| Standard Harness Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 6.9 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 17.1 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 8.9 s | 1 | $0.0084 (calculated) | $8.40 |

### field-weather-advisor

| Platform | Accuracy over 2 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 6.5 s | 2 | $0.0193 (measured) | $19.30 |
| Standard Harness Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 8.0 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 15.0 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 2 correct, 0 partial, 0 wrong, 0 declined | 17.2 s | 4 | $0.0129 (calculated) | $12.90 |
