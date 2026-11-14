import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { frameAt } from "../media/data-sources/assets/latency.mjs";

const video = fileURLToPath(new URL("../web/public/media/data-sources-latency.mp4", import.meta.url));
const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", video], { encoding: "utf8" }));
assert.equal(probe.streams.length, 1, "no audio or extra streams");
const stream = probe.streams[0];
assert.equal(stream.codec_type, "video");
assert.equal(stream.width, 688);
assert.equal(stream.height, 496);
assert.equal(stream.r_frame_rate, "30/1");
assert.equal(Number(stream.nb_read_frames), 300);
assert.equal(Number(probe.format.duration), 10);

const width = 688, height = 496, frameSize = width * height * 3;
const decoder = spawn("ffmpeg", ["-v", "error", "-i", video, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
let pending = Buffer.alloc(0), index = 0, crossings = 0, previousOrder = 0;
let pulseEpisodes = 0, wasFlaring = false;
const pixel = (frame, x, y) => frame.subarray((y * width + x) * 3, (y * width + x) * 3 + 3);
const barEnd = (frame, y) => {
  let x = 254;
  for (; x < 560; x++) {
    const [r, g, b] = pixel(frame, x, y);
    if (!(r > 95 && g > 100 && b > 80)) break;
  }
  return x;
};
decoder.stdout.on("data", (chunk) => {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= frameSize) {
    const frame = pending.subarray(0, frameSize);
    const time = index / 30;
    if (index > 5 && index < 240) {
      const order = Math.sign(barEnd(frame, 115) - barEnd(frame, 151));
      if (previousOrder && order && order !== previousOrder) crossings++;
      if (order) previousOrder = order;
    }
    // Isolate the warm white flare, not the amber line/cap or the parked label.
    let minFlareX = Infinity, maxFlareX = -Infinity;
    for (let y = 103; y <= 127; y++) {
      if (y >= 108 && y <= 122) continue;
      for (let x = 515; x <= 553; x++) {
        const [r, g, b] = pixel(frame, x, y);
        if (r > 200 && g > 180 && b > 145) {
          minFlareX = Math.min(minFlareX, x);
          maxFlareX = Math.max(maxFlareX, x);
        }
      }
    }
    const flaring = Number.isFinite(minFlareX);
    if (flaring && !wasFlaring) pulseEpisodes++;
    wasFlaring = flaring;
    if (index === 270) assert.ok(Math.abs((minFlareX + maxFlareX) / 2 - 540) <= 1, `peak cap/flare center is +16px from 524 (bounds ${minFlareX}..${maxFlareX})`);
    if (index === 240 || index === 299) {
      assert.equal(barEnd(frame, 115), 526, `leader cap at rest on frame ${index}`);
      assert.equal(flaring, false);
    }
    // The other seven measured lines remain settled throughout the final hold.
    if (index >= 240) {
      const model = frameAt(time);
      for (let row = 1; row < 8; row++) {
        assert.ok(Math.abs(barEnd(frame, 115 + row * 36) - (254 + model.rows[row].width + 2)) <= 2);
      }
    }
    index++;
    pending = pending.subarray(frameSize);
  }
});
let diagnostics = "";
decoder.stderr.on("data", (chunk) => { diagnostics += chunk; });
await new Promise((resolve, reject) => {
  decoder.on("error", reject);
  decoder.on("close", (code) => code === 0 ? resolve() : reject(new Error(diagnostics)));
});
assert.equal(index, 300);
assert.equal(crossings, 2, "decoded video contains two overtakes");
assert.equal(pulseEpisodes, 1, "decoded video contains exactly one flare");
console.log("Video verified: 688x496, 10s, 300 frames, 30 fps, no audio; two overtakes; one +16px pulse; final-frame rest.");
