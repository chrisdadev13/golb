import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  DEFAULT_NOTIFICATION_COMPLETION_SOUND,
  DEFAULT_NOTIFICATION_ERROR_SOUND,
  DEFAULT_NOTIFICATION_INPUT_SOUND,
  type ClientSettings,
  type NotificationSoundId,
} from "@t3tools/contracts/settings";
import { msg, type Msg } from "gt-react";

import completionUrl from "./assets/notification-completion.mp3";
import inputUrl from "./assets/notification-input.mp3";

type NotificationMode = ClientSettings["notificationMode"];
export const NOTIFICATION_MODE_LABELS = {
  off: msg({ context: "notification setting, no notifications or sound" })`Off`,
  notifications: msg("Notifications only"),
  sound: msg("Sound only"),
  "notifications-and-sound": msg("Notifications with sound"),
} satisfies Record<NotificationMode, string | Msg>;

export interface NotificationSoundOption {
  readonly id: NotificationSoundId;
  readonly label: string | Msg;
}

export interface NotificationSoundGroup {
  readonly id: string;
  readonly label: string | Msg;
  readonly options: ReadonlyArray<NotificationSoundOption>;
}

const NONE_SOUND_LABEL = msg({ context: "notification sound setting, muted" })`None`;
const CLASSIC_COMPLETION_SOUND_LABEL = msg("Classic completion");
const CLASSIC_INPUT_SOUND_LABEL = msg("Classic input");

export const NOTIFICATION_SOUND_LABELS = {
  none: NONE_SOUND_LABEL,
  "staplebops-01": "Staplebops 01",
  "staplebops-02": "Staplebops 02",
  "staplebops-03": "Staplebops 03",
  "staplebops-04": "Staplebops 04",
  "staplebops-05": "Staplebops 05",
  "staplebops-06": "Staplebops 06",
  "staplebops-07": "Staplebops 07",
  "bip-bop-01": "Bip-bop 01",
  "bip-bop-02": "Bip-bop 02",
  "bip-bop-03": "Bip-bop 03",
  "bip-bop-04": "Bip-bop 04",
  "bip-bop-05": "Bip-bop 05",
  "bip-bop-06": "Bip-bop 06",
  "bip-bop-07": "Bip-bop 07",
  "bip-bop-08": "Bip-bop 08",
  "bip-bop-09": "Bip-bop 09",
  "bip-bop-10": "Bip-bop 10",
  "alert-01": "Alert 01",
  "alert-02": "Alert 02",
  "alert-03": "Alert 03",
  "alert-04": "Alert 04",
  "alert-05": "Alert 05",
  "alert-06": "Alert 06",
  "alert-07": "Alert 07",
  "alert-08": "Alert 08",
  "alert-09": "Alert 09",
  "alert-10": "Alert 10",
  "yup-01": "Yup 01",
  "yup-02": "Yup 02",
  "yup-03": "Yup 03",
  "yup-04": "Yup 04",
  "yup-05": "Yup 05",
  "yup-06": "Yup 06",
  "nope-01": "Nope 01",
  "nope-02": "Nope 02",
  "nope-03": "Nope 03",
  "nope-04": "Nope 04",
  "nope-05": "Nope 05",
  "nope-06": "Nope 06",
  "nope-07": "Nope 07",
  "nope-08": "Nope 08",
  "nope-09": "Nope 09",
  "nope-10": "Nope 10",
  "nope-11": "Nope 11",
  "nope-12": "Nope 12",
  "t3-completion": CLASSIC_COMPLETION_SOUND_LABEL,
  "t3-input": CLASSIC_INPUT_SOUND_LABEL,
} satisfies Record<NotificationSoundId, string | Msg>;

function soundOptions(
  ids: ReadonlyArray<NotificationSoundId>,
): ReadonlyArray<NotificationSoundOption> {
  return ids.map((id) => ({ id, label: NOTIFICATION_SOUND_LABELS[id] }));
}

export const NOTIFICATION_SOUND_GROUPS: ReadonlyArray<NotificationSoundGroup> = [
  {
    id: "staplebops",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Proper OpenCode sound pack name.
    label: "Staplebops",
    options: soundOptions([
      "staplebops-01",
      "staplebops-02",
      "staplebops-03",
      "staplebops-04",
      "staplebops-05",
      "staplebops-06",
      "staplebops-07",
    ]),
  },
  {
    id: "bip-bop",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Proper OpenCode sound pack name.
    label: "Bip-bop",
    options: soundOptions([
      "bip-bop-01",
      "bip-bop-02",
      "bip-bop-03",
      "bip-bop-04",
      "bip-bop-05",
      "bip-bop-06",
      "bip-bop-07",
      "bip-bop-08",
      "bip-bop-09",
      "bip-bop-10",
    ]),
  },
  {
    id: "alert",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Proper OpenCode sound pack name.
    label: "Alert",
    options: soundOptions([
      "alert-01",
      "alert-02",
      "alert-03",
      "alert-04",
      "alert-05",
      "alert-06",
      "alert-07",
      "alert-08",
      "alert-09",
      "alert-10",
    ]),
  },
  {
    id: "yup",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Proper OpenCode sound pack name.
    label: "Yup",
    options: soundOptions(["yup-01", "yup-02", "yup-03", "yup-04", "yup-05", "yup-06"]),
  },
  {
    id: "nope",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Proper OpenCode sound pack name.
    label: "Nope",
    options: soundOptions([
      "nope-01",
      "nope-02",
      "nope-03",
      "nope-04",
      "nope-05",
      "nope-06",
      "nope-07",
      "nope-08",
      "nope-09",
      "nope-10",
      "nope-11",
      "nope-12",
    ]),
  },
  {
    id: "classic",
    label: msg({ context: "notification sound group for built-in T3 Code chimes" })`Classic`,
    options: soundOptions(["t3-completion", "t3-input"]),
  },
];

export function hasNotificationSound(mode: NotificationMode) {
  return mode === "sound" || mode === "notifications-and-sound";
}

export function hasDesktopNotifications(mode: NotificationMode) {
  return mode === "notifications" || mode === "notifications-and-sound";
}

const TAG_HASH_OFFSET_BASIS = 0xcbf29ce484222325n;
const TAG_HASH_PRIME = 0x100000001b3n;
const TAG_HASH_MASK = 0xffffffffffffffffn;

/** Windows drops toast notifications with the 73-character environment/thread tag. */
export function threadNotificationTag(environmentId: EnvironmentId, threadId: ThreadId): string {
  const key = `${environmentId}:${threadId}`;
  let hash = TAG_HASH_OFFSET_BASIS;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index));
    hash = (hash * TAG_HASH_PRIME) & TAG_HASH_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

let originalFavicon: HTMLLinkElement | undefined;
let badgeFavicon: HTMLLinkElement | undefined;

export function setNotificationBadge(count: number) {
  const bridge = window.desktopBridge;
  let image: string | null = null;
  if (count > 0 && (!bridge || bridge.getClientPlatform() === "win32")) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "#e5484d";
      context.beginPath();
      context.arc(32, 32, 28, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "white";
      context.font = `600 ${count > 9 ? 30 : 40}px "Segoe UI", sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(count > 9 ? "9+" : String(count), 32, 34);
      image = canvas.toDataURL("image/png");
    }
  }
  if (!bridge) {
    if (image) {
      if (!badgeFavicon) {
        originalFavicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? undefined;
        badgeFavicon = document.createElement("link");
        badgeFavicon.rel = "icon";
        badgeFavicon.type = "image/png";
        badgeFavicon.sizes.value = "64x64";
        originalFavicon?.remove();
        document.head.append(badgeFavicon);
      }
      badgeFavicon.href = image;
    } else if (badgeFavicon) {
      badgeFavicon.remove();
      badgeFavicon = undefined;
      if (originalFavicon) document.head.append(originalFavicon);
      originalFavicon = undefined;
    }
  }
  void bridge?.setNotificationBadge({ count, image }).catch(() => undefined);
}

const openCodeSoundLoaders = import.meta.glob<string>("./assets/notification-sounds/*.mp3", {
  import: "default",
});

type PlayableNotificationSoundId = Exclude<NotificationSoundId, "none">;

const DEFAULT_PRELOAD_SOUNDS: ReadonlyArray<NotificationSoundId> = [
  DEFAULT_NOTIFICATION_COMPLETION_SOUND,
  DEFAULT_NOTIFICATION_INPUT_SOUND,
  DEFAULT_NOTIFICATION_ERROR_SOUND,
];

let audioContext: AudioContext | undefined;
const resolvedUrls = new Map<PlayableNotificationSoundId, Promise<string | undefined>>();
const buffers = new Map<PlayableNotificationSoundId, Promise<AudioBuffer>>();
/** When each sound's current playback ends, on the audio context's clock. */
const playingUntil = new Map<PlayableNotificationSoundId, number>();
let activePreviewSource: AudioBufferSourceNode | undefined;
let previewSequence = 0;

function resolveNotificationSoundUrl(
  soundId: PlayableNotificationSoundId,
): Promise<string | undefined> {
  if (soundId === "t3-completion") return Promise.resolve(completionUrl);
  if (soundId === "t3-input") return Promise.resolve(inputUrl);
  let pending = resolvedUrls.get(soundId);
  if (!pending) {
    const loader = openCodeSoundLoaders[`./assets/notification-sounds/${soundId}.mp3`];
    if (!loader) return Promise.resolve(undefined);
    pending = loader().catch((error: unknown) => {
      resolvedUrls.delete(soundId);
      throw error;
    });
    resolvedUrls.set(soundId, pending);
  }
  return pending;
}

/** Decodes Vite-inlined audio locally; desktop connect-src omits `data:`, so fetch() cannot read it. */
export function decodeNotificationSoundDataUrl(url: string): ArrayBuffer {
  const comma = url.indexOf(",");
  if (comma < 0) throw new Error("Invalid notification sound data URL");
  const header = url.slice("data:".length, comma);
  const payload = url.slice(comma + 1);
  if (/;\s*base64\s*$/i.test(header)) {
    const binary = atob(decodeURIComponent(payload));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes.buffer;
  }
  return new TextEncoder().encode(decodeURIComponent(payload)).buffer;
}

function loadNotificationBuffer(
  context: AudioContext,
  soundId: PlayableNotificationSoundId,
): Promise<AudioBuffer> {
  let buffer = buffers.get(soundId);
  if (!buffer) {
    buffer = resolveNotificationSoundUrl(soundId)
      .then((url) => {
        if (!url) throw new Error(`Unknown notification sound: ${soundId}`);
        if (url.startsWith("data:")) return decodeNotificationSoundDataUrl(url);
        return fetch(url).then((response) => response.arrayBuffer());
      })
      .then((data) => context.decodeAudioData(data))
      .catch((error: unknown) => {
        buffers.delete(soundId);
        throw error;
      });
    buffers.set(soundId, buffer);
  }
  return buffer;
}

/** Preloads decoded buffers for the configured chimes if audio has already been unlocked. */
export function preloadNotificationSounds(soundIds: ReadonlyArray<NotificationSoundId>) {
  if (!audioContext) return;
  const context = audioContext;
  for (const soundId of new Set(soundIds)) {
    if (soundId === "none") continue;
    void loadNotificationBuffer(context, soundId).catch(() => undefined);
  }
}

/** Called from a gesture so browsers allow later background playback. */
export function unlockNotificationAudio(
  soundIds: ReadonlyArray<NotificationSoundId> = DEFAULT_PRELOAD_SOUNDS,
) {
  audioContext ??= new AudioContext();
  void audioContext.resume().catch(() => undefined);
  // Fetch and decode during interaction so the first alert is ready when the thread finishes.
  preloadNotificationSounds(soundIds);
}

export async function playNotificationSound(
  soundId: NotificationSoundId,
  shouldPlay: () => boolean,
) {
  if (soundId === "none") return;
  if (!audioContext || audioContext.state !== "running") return;
  const context = audioContext;
  try {
    const decoded = await loadNotificationBuffer(context, soundId);
    if (!shouldPlay() || context.state !== "running") return;
    // Coalesce same-sound bursts after decode to avoid clipping; distinct chimes keep separate slots.
    if (context.currentTime < (playingUntil.get(soundId) ?? 0)) return;
    const source = context.createBufferSource();
    source.buffer = decoded;
    source.connect(context.destination);
    source.start();
    playingUntil.set(soundId, context.currentTime + decoded.duration);
  } catch {
    // A failed load is retried on the next alert.
  }
}

export function stopNotificationSoundPreview() {
  previewSequence += 1;
  const source = activePreviewSource;
  activePreviewSource = undefined;
  if (!source) return;
  try {
    source.stop();
  } catch {
    // Ignore if playback already finished.
  }
}

export async function previewNotificationSound(soundId: NotificationSoundId) {
  stopNotificationSoundPreview();
  if (soundId === "none") return;
  const sequence = previewSequence;
  audioContext ??= new AudioContext();
  const context = audioContext;
  try {
    await context.resume();
    const decoded = await loadNotificationBuffer(context, soundId);
    if (sequence !== previewSequence || context.state !== "running") return;
    const source = context.createBufferSource();
    source.buffer = decoded;
    source.connect(context.destination);
    activePreviewSource = source;
    source.onended = () => {
      if (activePreviewSource === source) activePreviewSource = undefined;
    };
    source.start();
  } catch {
    // Ignore decode/resume errors during settings preview.
  }
}
