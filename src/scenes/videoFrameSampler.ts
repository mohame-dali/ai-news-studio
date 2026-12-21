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
  options: { durationSec?: number; abortSignal?: AbortSignal } = {}
): Promise<DeterministicVideoSampleResult> {
  if (!video || options.abortSignal?.aborted) {
    return { sought: false, targetTimeSec: 0, fallbackToPoster: true, ready: false };
  }
  const hasError = Boolean(video.error);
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
    !hasError &&
    ((typeof video.readyState === "number" && video.readyState >= 2) ||
      (typeof video.videoWidth === "number" && video.videoWidth > 0));

  const metadataLoaded =
    !hasError &&
    (typeof video.readyState !== "number" || video.readyState >= 1);

  if (
    !hasDuration ||
    !metadataLoaded ||
    Math.abs((video.currentTime || 0) - targetTimeSec) <= 0.015
  ) {
    return {
      sought: false,
      targetTimeSec,
      fallbackToPoster: !ready,
      ready,
    };
  }

  await new Promise<void>((resolve) => {
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = () => done();
    const done = () => {
      if (!finished) {
        finished = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (typeof video.removeEventListener === "function") {
          video.removeEventListener("seeked", done);
        }
        options.abortSignal?.removeEventListener("abort", onAbort);
        resolve();
      }
    };
    if (options.abortSignal) {
      options.abortSignal.addEventListener("abort", onAbort, { once: true });
    }
    if (typeof video.addEventListener === "function") {
      video.addEventListener("seeked", done, { once: true });
    }
    try {
      video.currentTime = targetTimeSec;
    } catch {
      done();
      return;
    }
    // If setting currentTime updated synchronously without starting an async seek, finish immediately
    if (
      Math.abs((video.currentTime || 0) - targetTimeSec) <= 0.015 &&
      !video.seeking
    ) {
      done();
      return;
    }
    timer = setTimeout(done, 120);
  });

  const postReady =
    !video.error &&
    ((typeof video.readyState === "number" && video.readyState >= 2) ||
      (typeof video.videoWidth === "number" && video.videoWidth > 0));

  return {
    sought: true,
    targetTimeSec,
    fallbackToPoster: !postReady,
    ready: postReady,
  };
}
