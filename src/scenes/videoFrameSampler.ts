/**
 * Deterministic video frame sampler shared by live preview playback and offline export.
 * Browser-safe and headless-Node safe (never touches `document` or throws without DOM video).
 */

export interface DeterministicVideoSampleResult {
  sought: boolean;
  targetTimeSec: number;
  fallbackToPoster: boolean;
  ready: boolean;
}

export function seekVideoDeterministically(
  video: HTMLVideoElement | null | undefined,
  localTimeSec: number,
  options: { syncCurrentTime?: boolean; durationSec?: number } = {}
): DeterministicVideoSampleResult {
  if (!video) {
    return {
      sought: false,
      targetTimeSec: 0,
      fallbackToPoster: true,
      ready: false,
    };
  }

  const safeLocalTime = Math.max(0, Number.isFinite(localTimeSec) ? localTimeSec : 0);
  const rawDur =
    typeof video.duration === "number" &&
    Number.isFinite(video.duration) &&
    video.duration > 0
      ? video.duration
      : options.durationSec;
  const hasDuration =
    typeof rawDur === "number" && Number.isFinite(rawDur) && rawDur > 0;
  const targetTimeSec = hasDuration
    ? ((safeLocalTime % rawDur) + rawDur) % rawDur
    : safeLocalTime;

  const ready =
    (typeof video.readyState === "number" && video.readyState >= 2) ||
    (typeof video.videoWidth === "number" && video.videoWidth > 0);

  let sought = false;
  if (
    options.syncCurrentTime !== false &&
    hasDuration &&
    Math.abs((video.currentTime || 0) - targetTimeSec) > 0.02
  ) {
    try {
      video.currentTime = targetTimeSec;
      sought = true;
    } catch {
      sought = false;
    }
  }

  return {
    sought,
    targetTimeSec,
    fallbackToPoster: !ready,
    ready,
  };
}

export async function waitAndSeekVideoForExport(
  video: HTMLVideoElement | null | undefined,
  localTimeSec: number,
  options: { durationSec?: number } = {}
): Promise<DeterministicVideoSampleResult> {
  if (!video) {
    return { sought: false, targetTimeSec: 0, fallbackToPoster: true, ready: false };
  }
  const rawDur =
    typeof video.duration === "number" &&
    Number.isFinite(video.duration) &&
    video.duration > 0
      ? video.duration
      : options.durationSec;
  const hasDuration =
    typeof rawDur === "number" && Number.isFinite(rawDur) && rawDur > 0;
  const safeLocalTime = Math.max(0, Number.isFinite(localTimeSec) ? localTimeSec : 0);
  const targetTimeSec = hasDuration
    ? ((safeLocalTime % rawDur) + rawDur) % rawDur
    : safeLocalTime;

  const ready =
    (typeof video.readyState === "number" && video.readyState >= 2) ||
    (typeof video.videoWidth === "number" && video.videoWidth > 0);

  if (!hasDuration || Math.abs((video.currentTime || 0) - targetTimeSec) <= 0.015) {
    return {
      sought: false,
      targetTimeSec,
      fallbackToPoster: !ready,
      ready,
    };
  }

  await new Promise<void>((resolve) => {
    let finished = false;
    const done = () => {
      if (!finished) {
        finished = true;
        if (typeof video.removeEventListener === "function") {
          video.removeEventListener("seeked", done);
        }
        resolve();
      }
    };
    if (typeof video.addEventListener === "function") {
      video.addEventListener("seeked", done, { once: true });
    }
    try {
      video.currentTime = targetTimeSec;
    } catch {
      done();
      return;
    }
    setTimeout(done, 120);
  });

  const postReady =
    (typeof video.readyState === "number" && video.readyState >= 2) ||
    (typeof video.videoWidth === "number" && video.videoWidth > 0);

  return {
    sought: true,
    targetTimeSec,
    fallbackToPoster: !postReady,
    ready: postReady,
  };
}
