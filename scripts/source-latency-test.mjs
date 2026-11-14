import assert from "node:assert/strict";
import { test } from "node:test";
import { DURATION, FPS, FINAL_FRAME, frameAt, rankedSources, snapshot } from "../media/data-sources/assets/latency.mjs";

test("captured sources retain measured values and explicitly unmeasured latency", () => {
  const rows = frameAt(FINAL_FRAME).rows;
  assert.equal(rows.length, 9);
  for (const source of snapshot.sources) {
    const row = rows.find((value) => value.id === source.id);
    assert.equal(row.value, source.ms);
    assert.equal(row.label, source.ms === null ? "Not measured" : `${source.ms} ms`);
    assert.ok(source.checkedAt <= Date.parse(snapshot.capturedAt));
  }
  assert.equal(rows.find((row) => row.id === "copilot").width, null);
});

test("all measured lines start at zero and count up monotonically to the snapshot", () => {
  const frames = Array.from({ length: DURATION * FPS }, (_, i) => frameAt(i / FPS));
  for (const [i, source] of rankedSources.entries()) {
    if (source.ms === null) continue;
    assert.equal(frames[0].rows[i].value, 0);
    assert.equal(frames[0].rows[i].width, 0);
    for (let f = 1; f < frames.length; f++) {
      assert.ok(frames[f].rows[i].value >= frames[f - 1].rows[i].value);
      assert.ok(frames[f].rows[i].value <= source.ms);
    }
  }
});

test("exactly two mid-animation overtakes occur, with no incidental pair crossings", () => {
  const frames = Array.from({ length: 8 * FPS }, (_, i) => frameAt(i / FPS));
  const crossings = [];
  for (let a = 0; a < 8; a++) {
    for (let b = a + 1; b < 8; b++) {
      let previous = 0;
      for (let f = 1; f < frames.length; f++) {
        const order = Math.sign(frames[f].rows[a].value - frames[f].rows[b].value);
        if (previous && order && order !== previous) crossings.push({ a, b, time: f / FPS });
        if (order) previous = order;
      }
    }
  }
  assert.equal(crossings.length, 2);
  assert.deepEqual(crossings.map(({ a, b }) => [a, b]), [[0, 1], [0, 1]]);
  assert.ok(crossings[0].time > 3 && crossings[0].time < 3.5);
  assert.ok(crossings[1].time > 5 && crossings[1].time < 6);
});

test("last 60 frames hold data, label positions and ranking; one cap pulse peaks at 16px", () => {
  const settled = frameAt(8).rows;
  let episodes = 0;
  let wasPulsing = false;
  let maximum = 0;
  for (let f = 0; f < DURATION * FPS; f++) {
    const frame = frameAt(f / FPS);
    if (f >= 8 * FPS) assert.deepEqual(frame.rows, settled);
    const pulsing = frame.pulsePx > 0;
    if (pulsing && !wasPulsing) episodes++;
    wasPulsing = pulsing;
    maximum = Math.max(maximum, frame.pulsePx);
    assert.equal(frame.flare, frame.pulsePx / 16);
    if (f <= 8.6 * FPS) assert.equal(frame.pulsePx, 0);
  }
  assert.equal(episodes, 1);
  assert.equal(maximum, 16);
  assert.equal(frameAt(9).flare, 1);
  assert.equal(frameAt(FINAL_FRAME).pulsePx, 0);
  assert.equal(frameAt(FINAL_FRAME).flare, 0);
  assert.deepEqual(frameAt(-1), frameAt(0));
  assert.deepEqual(frameAt(11), frameAt(10));
});
