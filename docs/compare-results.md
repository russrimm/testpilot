# Platform comparison results

Generated 2026-11-10T17:58:01.572Z by `npm run compare`: each agent was asked its fixed question 3 times, every deployment at the same moment, and each answer was checked against the public source (USGS, CISA KEV, NWS) by `server/compare.ts`. The checks are heuristic; read the per-run notes in `compare-results.json`.

Cost basis: **measured** = reported by the service; **calculated** = reported tokens x published price; **estimated** = rate card applied to something the service does not report; **unknown** = no usage reported. Only the Copilot SDK figure is the service's own measurement.

### seismicity-monitor

| Platform | Accuracy over 3 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 7.4 s | 1 | $0.0278 (measured) | $27.80 |
| Standard Harness Agent | 0 correct, 0 partial, 3 wrong, 0 declined | 4.1 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 0 correct, 0 partial, 0 wrong, 3 declined | 48.2 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 15.8 s | 3 | $0.0128 (calculated) | $12.80 |

### zero-day-triage

| Platform | Accuracy over 3 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 6.4 s | 1 | $0.0241 (measured) | $24.10 |
| Standard Harness Agent | 1 correct, 0 partial, 2 wrong, 0 declined | 6.9 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 31.9 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 8.6 s | 1 | $0.0045 (calculated) | $4.50 |

### field-weather-advisor

| Platform | Accuracy over 3 runs | Median time | Median steps | Median cost per turn | Per 1,000 turns |
|---|---|---|---|---|---|
| Copilot SDK Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 6.6 s | 2 | $0.0136 (measured) | $13.60 |
| Standard Harness Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 3.5 s | 0 | $0.0200 (estimated) | $20.00 |
| Microsoft Copilot Harness Agent | 2 correct, 0 partial, 1 wrong, 0 declined | 40.0 s | 0 | unknown (unknown) | unknown |
| Microsoft Foundry Agent | 3 correct, 0 partial, 0 wrong, 0 declined | 11.6 s | 3 | $0.0131 (calculated) | $13.10 |
