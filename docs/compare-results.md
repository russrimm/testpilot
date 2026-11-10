# Platform comparison results

Generated 2026-11-10T20:09:54.275Z by `npm run compare`: each agent was asked its fixed question 3 times, every deployment at the same moment, and each answer was checked against the public source (USGS, CISA KEV, NWS) by `server/compare.ts`. The checks are heuristic; read the per-run notes in `compare-results.json`.

Cost basis: **measured** = reported by the service; **calculated** = reported tokens x published price; **estimated** = rate card applied to something the service does not report; **unknown** = no usage reported. Only the Copilot SDK figure is the service's own measurement.

### seismicity-monitor

| Platform | Accuracy over 3 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 7.3 s | 1 | $0.0277 (measured) | $27.70 |
| Standard Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 8.6 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 12.3 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 20.1 s | 4 | $0.0203 (calculated) | $20.30 |

### zero-day-triage

| Platform | Accuracy over 3 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 6.8 s | 1 | $0.0277 (measured) | $27.70 |
| Standard Harness Agent | 1 correct, 0 partial, 2 wrong, 0 declined | 6.7 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 29.6 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 9.3 s | 1 | $0.0069 (calculated) | $6.90 |

### field-weather-advisor

| Platform | Accuracy over 3 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 6.1 s | 2 | $0.0137 (measured) | $13.70 |
| Standard Harness Agent | 2 correct, 0 partial, 1 wrong, 0 declined | 3.1 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 2 correct, 0 partial, 1 wrong, 0 declined | 36.4 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 2 correct, 1 partial, 0 wrong, 0 declined | 11.3 s | 4 | $0.0102 (calculated) | $10.20 |
