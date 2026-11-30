(() => {
  "use strict";

  // The demo resolves this opaque upstream-style file ID to the bundled WAV.
  const demo = {
    protocol: "ZerolanProtocol",
    version: "1.1",
    message: "",
    action: "play_speech",
    code: 0,
    data: {
      bot_id: "luis",
      bot_display_name: "蓝鲸",
      file_id: "77e8bc6f-8d69-47b2-be85-57389438353d",
      transcript: "你好呀，我是蓝鲸。今天也很高兴见到你。",
      audio_type: "wav",
      channels: 1,
      sample_rate: 44100,
      duration: 132959 / 44100
    }
  };

  function receive(raw) {
    let frame = raw;
    if (typeof raw === "string") {
      try {
        frame = JSON.parse(raw);
      } catch {
        return false;
      }
    }

    if (!frame || frame.protocol !== "ZerolanProtocol" || frame.version !== "1.1" ||
        frame.action !== "play_speech" || frame.code !== 0 || typeof frame.message !== "string") {
      return false;
    }

    const speech = frame.data;
    if (!speech || typeof speech.transcript !== "string" ||
        typeof speech.bot_id !== "string" || typeof speech.bot_display_name !== "string" ||
        typeof speech.file_id !== "string" || typeof speech.audio_type !== "string" ||
        !Number.isInteger(speech.channels) || speech.channels <= 0 ||
        !Number.isInteger(speech.sample_rate) || speech.sample_rate <= 0 ||
        !Number.isFinite(speech.duration) || speech.duration <= 0) {
      return false;
    }

    const durationMs = Math.round(speech.duration * 1000);
    if (!Number.isSafeInteger(durationMs) || durationMs < 1) return false;
    window.dispatchEvent(new CustomEvent("zerolan:speech", {
      detail: {
        text: speech.transcript,
        durationMs,
        fileId: speech.file_id,
        localAudio: speech.file_id === demo.data.file_id ? "assets/greeting.wav" : null
      }
    }));
    return true;
  }

  window.ZerolanSpeech = Object.freeze({ receive, replay: () => receive(demo) });
})();
