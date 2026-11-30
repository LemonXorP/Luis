import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const adapter = readFileSync(new URL("../player/zerolan.js", import.meta.url), "utf8");
const frame = readFileSync(new URL("zerolan-play-speech.json", import.meta.url), "utf8");

function stage() {
  const window = new EventTarget();
  const speeches = [];
  window.addEventListener("zerolan:speech", event => speeches.push(structuredClone(event.detail)));
  runInNewContext(adapter, { window, CustomEvent });
  return { ingress: window.ZerolanSpeech, speeches };
}

test("reads a play_speech frame serialized by the pinned upstream models", () => {
  const { ingress, speeches } = stage();
  assert.equal(ingress.receive(frame), true);
  assert.deepEqual(speeches, [{
    text: "听见海浪了吗？",
    durationMs: 1875,
    fileId: "4d3be758-54a3-4b6f-a9a6-62dbb95912c1",
    localAudio: null
  }]);
});

test("treats an external file ID as opaque, including when it resembles a URL", () => {
  const { ingress, speeches } = stage();
  const data = JSON.parse(frame);
  data.data.file_id = "https://example.invalid/external.wav";
  assert.equal(ingress.receive(data), true);
  assert.equal(speeches[0].localAudio, null);
});

test("the offline rehearsal maps its file ID to the packaged greeting", () => {
  const { ingress, speeches } = stage();
  assert.equal(ingress.replay(), true);
  const speech = speeches[0];
  assert.equal(speech.localAudio, "assets/greeting.wav");
  assert.equal(speech.text, "你好呀，我是蓝鲸。今天也很高兴见到你。");

  const wav = readFileSync(new URL("../player/" + speech.localAudio, import.meta.url));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  let bytesPerSecond, dataBytes;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const tag = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (tag === "fmt ") bytesPerSecond = wav.readUInt32LE(offset + 16);
    if (tag === "data") dataBytes = size;
    offset += 8 + size + (size % 2);
  }
  assert.equal(speech.durationMs, Math.round(1000 * dataBytes / bytesPerSecond));
});

test("unhandled routes, invalid frames and invalid timings leave the stage alone", () => {
  const { ingress, speeches } = stage();
  const valid = JSON.parse(frame);
  for (const invalid of [
    "{", null, { ...valid, protocol: "other" }, { ...valid, version: "1.0" },
    { ...valid, action: "load_live2d_model" }, { ...valid, code: 1 }, { ...valid, data: null },
    { ...valid, data: { ...valid.data, duration: Infinity } },
    { ...valid, data: { ...valid.data, duration: 0 } },
    { ...valid, data: { ...valid.data, transcript: 10 } }
  ]) {
    assert.equal(ingress.receive(invalid), false);
  }
  assert.equal(speeches.length, 0);
  assert.equal(ingress.receive(valid), true);
  assert.equal(speeches.length, 1);
});
