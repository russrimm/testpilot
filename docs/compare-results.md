# Platform comparison results

Generated 2026-11-10T21:45:32.603Z by `npm run compare`: each agent was asked its fixed question 3 times, every deployment at the same moment, and each answer was checked against the public source (USGS, CISA KEV, NWS) by `server/compare.ts`. The checks are heuristic; read the per-run notes in `compare-results.json`.

Cost basis: **measured** = reported by the service; **calculated** = reported tokens x published price; **estimated** = rate card applied to something the service does not report; **unknown** = no usage reported. Only the Copilot SDK figure is the service's own measurement.

### seismicity-monitor

| Platform | Accuracy over 3 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 7.5 s | 1 | $0.0273 (measured) | $27.30 |
| Standard Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 8.1 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 11.8 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 17.5 s | 4 | $0.0137 (calculated) | $13.70 |

### zero-day-triage

| Platform | Accuracy over 3 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 6.6 s | 1 | $0.0269 (measured) | $26.90 |
| Standard Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 5.7 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 14.8 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 10.6 s | 1 | $0.0044 (calculated) | $4.40 |

### field-weather-advisor

| Platform | Accuracy over 3 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 6.2 s | 2 | $0.0136 (measured) | $13.60 |
| Standard Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 7.5 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 11.4 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 13.7 s | 5 | $0.0115 (calculated) | $11.50 |
