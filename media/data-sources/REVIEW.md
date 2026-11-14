# Data Sources latency animation

## Design and provenance

One hand-authored SVG scene, 688 x 496, 30 fps, 300 frames, exactly 10 seconds, no audio.
The existing Data Sources panel measured 720 px wide (about 686 px content) at a
1500 x 1000 viewport. Dark slate `#171d25`, readable neutral labels, and one amber
highest-latency line use the portal's established palette. Inter is an intentional
neutral export face close to the portal's system UI font, not a new portal type system.
The style-hook "side-tab" finding is a false positive: the short right border is
the requested line end cap, not an accent border on a card. No rule suppressions were added.

The only measured values are the endpoints in `assets/latency.mjs`, captured from
the existing local `/api/metrics?window=1h` response on **2026-11-14 at
04:47:27.626 UTC**. The module preserves each probe's own measurement time.
The SDK row has no measured latency and has no line or numeric zero.
No chats, comparisons, model changes, deployments, or billable cloud calls were made.

Intermediate growth and the two overtakes are choreography, explicitly labeled
"Illustrative motion, not history" in the video and the integrated panel. This is
not a time-series graph. A historical race or invented telemetry was deliberately
not built. Fixed row order keeps all source names readable while line ends overtake.
Amber means highest latency / slowest, not best.

## Timing and checks

- Every measured line starts at zero and grows monotonically.
- Exactly two pair crossings occur, both between MSRC and NYISO, during 3.0-3.5 s
  and 5-6 s; no other pair crosses.
- All final values, bar lengths, label positions, and ordering settle at 8 s.
  The last 60 frames retain those exact values.
- Only the leading cap and decorative extension/flare pulse: start 8.6 s, peak
  9 s at exactly +16 px, return to zero at frame 299 (9.966666667 s). No repeat.
- `hyperframes check --json`: no errors or warnings; browser/runtime, layout,
  contrast, motion assertions and craft checks ran. Audio inspection reports no stream.
- `source-latency-test.mjs`: all 300 model frames, monotonic counts, exact endpoints,
  every pair's crossings, full settled hold, one pulse and final rest.
- `source-latency-video-test.mjs`: ffprobe dimensions/duration/frame count and one
  video-only stream; all 300 decoded RGB frames checked for crossings, held line
  endpoints, one flare, peak center and final cap rest. H.264 pixel measurements
  use 1-2 px tolerance; the authored and seeked DOM cap amplitude is exactly 16 px.
- `source-latency-browser-test.mjs`: real desktop (1500 px) and narrow (375 px)
  page, native video playback, no initial video request, no looping, end focus,
  real 5-second polling and time-window controls, live nine-row/six-column table,
  fixed snapshot values through polls, reduced motion at mount and during playback,
  explicit loading-error fallback, and compiled HyperFrames seek/reseek geometry.
- Repository lint, typecheck, production build, existing 17 monitoring tests,
  focused animation tests, and `git diff --check` pass.

## Visual review and limitations

Opened the editable preview before rendering. Inspected full-size snapshots, beat
and phone sheets, the pulse strip, exact crossover/hold/peak/final frames and decoded
MP4 frames. The opening names the sources with zero values; the middle gives NYISO
temporary horizontal leadership; the ending restores MSRC as highest latency with
one bright cap. A first render exposed a flare/label collision; label clearance was
increased from 30 to 36 px before the final render.

The weakest presentation is the fixed video at phone scale: 360 px-wide downscaling
makes its data text too small. The portal therefore defaults to a responsive HTML
static list and uses a horizontally scrollable video (minimum width 640 px) only
after an explicit request to play. Screen readers retain the final values during
playback. Native controls may cover the video's footer while visible; the provenance
and caveat remain above the player in its persistent HTML caption.

The video is a dated snapshot, not today's live measurements. The original live
table and historical sparklines remain below it. Browser checks observed one
pre-existing `favicon.ico` 404, excluded by exact URL from feature errors and reported
separately. No audio was listened to: both ffprobe and HyperFrames confirm no audio
stream exists. Decoded text was inspected visually and compared to the compiled
DOM; no OCR claim is made. Rendering used local Chromium screenshot capture with
the Microsoft software GPU, not a cloud renderer. HyperFrames plan usage was unknown
(`unsupported_harness`).

## Reproduce

From the repository root, restore dependencies only if missing, then:

```powershell
node --test scripts\source-latency-test.mjs
node scripts\source-latency-video-test.mjs
npx vite --host 127.0.0.1 --port 5184 --strictPort
# In a second terminal, with the existing backend on 3001:
node scripts\source-latency-browser-test.mjs
```

Editable preview and render:

```powershell
Set-Location media\data-sources
npx hyperframes@0.9.19 check --json
npx hyperframes@0.9.19 snapshot --review
npx hyperframes@0.9.19 preview --background --port 3026
# Open http://127.0.0.1:3026/#project/data-sources to edit.
npx hyperframes@0.9.19 render --quality delivery --fps 30 -o ..\..\web\public\media\data-sources-latency.mp4
```

To include the compiled preview assertions, set
`HYPERFRAMES_PREVIEW_URL=http://127.0.0.1:3026/#project/data-sources` before the
browser test. Keep source and export together when editing; rerender after changing
the snapshot or choreography. Rebuild the frontend to include the new export.
