import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0, stopped: 0 };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData() {
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createBufferSource() {
    return {
      buffer: null,
      onended: null as (() => void) | null,
      connect() {},
      start() {
        audio.started += 1;
      },
      stop() {
        audio.stopped += 1;
      },
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio(["staplebops-01", "staplebops-02", "nope-03"]);
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  audio.stopped = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ arrayBuffer: async () => new ArrayBuffer(0) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("preloads configured sounds on unlock and reuses them for playback", async () => {
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    unlockNotificationAudio(["staplebops-01", "staplebops-02", "nope-03"]);
    await playNotificationSound("staplebops-01", () => true);
    await playNotificationSound("staplebops-02", () => true);
    await playNotificationSound("none", () => true);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(audio.started).toBe(2);
  });

  it("stops an active preview when another chime is previewed", async () => {
    const { previewNotificationSound } = await import("./threadNotifications");
    await previewNotificationSound("staplebops-01");
    await previewNotificationSound("bip-bop-01");
    expect(audio.started).toBe(2);
    expect(audio.stopped).toBe(1);
  });

  it("decodes Vite-inlined data URLs locally without calling fetch", async () => {
    const { decodeNotificationSoundDataUrl } = await import("./threadNotifications");
    const bytes = new Uint8Array(decodeNotificationSoundDataUrl("data:audio/mpeg;base64,SUQzAw=="));
    expect(Array.from(bytes)).toEqual([0x49, 0x44, 0x33, 0x03]);
    expect(fetch).not.toHaveBeenCalled();
  });
});
