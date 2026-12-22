import React, { FC, useEffect, useRef, useState } from "react";
import { App, Button, Space, Tag, Tooltip } from "antd";
import {
  AudioOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  StopOutlined,
} from "@ant-design/icons";
import type { CustomAudioType } from "@/types";
import {
  deleteAudioBlobRecord,
  getAudioBlobRecord,
  saveAudioBlobRecord,
} from "@/lib/indexedDbStorage";
import { fr } from "@/lib/i18n";

interface Props {
  value?: CustomAudioType;
  onChange?: (value: CustomAudioType | undefined) => void;
  disabled?: boolean;
}

export async function measureAudioBlobDurationSeconds(
  blob: Blob,
  fallbackElapsedSec?: number
): Promise<number> {
  // 1. Primary: Web Audio API exact frame decoding
  if (typeof window !== "undefined") {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (AudioContextClass) {
      let ctx: AudioContext | null = null;
      try {
        ctx = new AudioContextClass();
        const arrayBuf = await blob.slice(0).arrayBuffer();
        const audioBuf = await ctx.decodeAudioData(arrayBuf);
        if (
          audioBuf &&
          typeof audioBuf.duration === "number" &&
          Number.isFinite(audioBuf.duration) &&
          audioBuf.duration > 0
        ) {
          return Number(audioBuf.duration.toFixed(3));
        }
      } catch {
        // Fallback to <audio> element metadata
      } finally {
        await ctx?.close().catch(() => {});
      }
    }

    // 2. Secondary: HTMLAudioElement metadata duration
    if (typeof Audio !== "undefined" && typeof URL.createObjectURL === "function") {
      try {
        const probeUrl = URL.createObjectURL(blob);
        const duration = await new Promise<number | null>((resolve) => {
          const el = new Audio();
          let settled = false;
          const finish = (val: number | null) => {
            if (!settled) {
              settled = true;
              URL.revokeObjectURL(probeUrl);
              resolve(val);
            }
          };
          el.preload = "metadata";
          el.onloadedmetadata = () => {
            if (Number.isFinite(el.duration) && el.duration > 0) {
              finish(Number(el.duration.toFixed(3)));
            } else {
              finish(null);
            }
          };
          el.onerror = () => finish(null);
          el.src = probeUrl;
          window.setTimeout(() => finish(null), 1500);
        });
        if (duration !== null && duration > 0) {
          return duration;
        }
      } catch {
        // Ignore fallback failure
      }
    }
  }

  // 3. Final fallback: stopwatch elapsed recording duration
  const elapsed =
    typeof fallbackElapsedSec === "number" &&
    Number.isFinite(fallbackElapsedSec) &&
    fallbackElapsedSec > 0
      ? fallbackElapsedSec
      : 1.0;
  return Number(Math.max(0.2, elapsed).toFixed(2));
}

export const AudioRecorder: FC<Props> = ({ value, onChange, disabled = false }) => {
  const { message } = App.useApp();
  const [isRecording, setIsRecording] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [hydratedUrl, setHydratedUrl] = useState<string | undefined>(undefined);
  const [hydratedDuration, setHydratedDuration] = useState<number | undefined>(
    undefined
  );

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordStartedAtRef = useRef<number>(0);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const ownedObjectUrlRef = useRef<string | null>(null);

  const revokeOwnedUrl = () => {
    if (ownedObjectUrlRef.current) {
      try {
        URL.revokeObjectURL(ownedObjectUrlRef.current);
      } catch {
        // ignore revoke error
      }
      ownedObjectUrlRef.current = null;
    }
  };

  // Rehydrate fresh Blob object URL from IndexedDB when reloaded across sessions
  useEffect(() => {
    let cancelled = false;

    if (!value?.id) {
      setHydratedUrl(undefined);
      setHydratedDuration(value?.duration ?? value?.length);
      return;
    }

    void getAudioBlobRecord(value.id).then((rec) => {
      if (cancelled) return;
      if (!rec) {
        setHydratedUrl(undefined);
        setHydratedDuration(value.duration ?? value.length);
        return;
      }
      revokeOwnedUrl();
      const freshUrl = URL.createObjectURL(rec.blob);
      ownedObjectUrlRef.current = freshUrl;
      setHydratedUrl(freshUrl);
      setHydratedDuration(
        typeof rec.durationSec === "number" && rec.durationSec > 0
          ? rec.durationSec
          : value.duration ?? value.length
      );
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
        setIsPlaying(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [value?.id]);

  // Cleanup owned object URLs & active audio playback on unmount
  useEffect(() => {
    return () => {
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
      }
      revokeOwnedUrl();
    };
  }, []);

  const effectiveSrc = hydratedUrl || value?.src;
  const displayDuration = hydratedDuration ?? value?.duration ?? value?.length;

  const startRecording = async () => {
    if (disabled) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioChunksRef.current = [];
      recordStartedAtRef.current = performance.now();
      const mediaRecorder = new MediaRecorder(stream);
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = async () => {
        const elapsedSec = (performance.now() - recordStartedAtRef.current) / 1000;
        const mimeType = mediaRecorder.mimeType || "audio/webm";
        const audioBlob = new Blob(audioChunksRef.current, { type: mimeType });
        stream.getTracks().forEach((track) => track.stop());

        const durationSec = await measureAudioBlobDurationSeconds(
          audioBlob,
          elapsedSec
        );
        const newId = `rec-${Date.now().toString(36)}-${Math.random()
          .toString(36)
          .slice(2, 7)}`;

        if (value?.id && value.id !== newId) {
          void deleteAudioBlobRecord(value.id);
        }

        await saveAudioBlobRecord({
          id: newId,
          blob: audioBlob,
          durationSec,
          mimeType: audioBlob.type || mimeType,
        });

        revokeOwnedUrl();
        const audioUrl = URL.createObjectURL(audioBlob);
        ownedObjectUrlRef.current = audioUrl;
        setHydratedUrl(audioUrl);
        setHydratedDuration(durationSec);

        if (audioPlayerRef.current) {
          audioPlayerRef.current.pause();
          audioPlayerRef.current = null;
          setIsPlaying(false);
        }

        onChange?.({
          id: newId,
          src: audioUrl,
          duration: durationSec,
          length: durationSec,
          mimeType: audioBlob.type || mimeType,
        });
        message.success(`${fr.editor.voiceCaptured} (${durationSec.toFixed(1)} s)`);
      };

      mediaRecorder.start();
      setIsRecording(true);
    } catch {
      message.error(fr.editor.micError);
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && isRecording) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
    }
  };

  const togglePlay = () => {
    if (!effectiveSrc) return;
    if (!audioPlayerRef.current || audioPlayerRef.current.src !== effectiveSrc) {
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
      }
      audioPlayerRef.current = new Audio(effectiveSrc);
      audioPlayerRef.current.onended = () => setIsPlaying(false);
    }

    if (isPlaying) {
      audioPlayerRef.current.pause();
      setIsPlaying(false);
    } else {
      audioPlayerRef.current.currentTime = 0;
      audioPlayerRef.current.play().catch(() => {});
      setIsPlaying(true);
    }
  };

  const handleClear = () => {
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current = null;
      setIsPlaying(false);
    }
    revokeOwnedUrl();
    setHydratedUrl(undefined);
    setHydratedDuration(undefined);
    if (value?.id) {
      void deleteAudioBlobRecord(value.id);
    }
    onChange?.(undefined);
  };

  return (
    <div className="flex items-center gap-2 flex-wrap">
      {!isRecording ? (
        <Tooltip title="Enregistrer une narration personnalisée au micro (prioritaire sur Edge-TTS)">
          <Button
            size="small"
            icon={<AudioOutlined />}
            disabled={disabled}
            onClick={() => void startRecording()}
          >
            {fr.editor.recordVoice}
          </Button>
        </Tooltip>
      ) : (
        <Button
          size="small"
          danger
          icon={<StopOutlined />}
          onClick={stopRecording}
          className="animate-pulse"
        >
          {fr.editor.stopRecording}
        </Button>
      )}

      {(effectiveSrc || value?.id) && (
        <Space size="small">
          {typeof displayDuration === "number" && displayDuration > 0 && (
            <Tag color="blue" className="!mr-0 text-[11px] font-mono">
              {displayDuration.toFixed(1)} s
            </Tag>
          )}
          <Button
            size="small"
            disabled={!effectiveSrc}
            icon={isPlaying ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
            onClick={togglePlay}
          >
            {isPlaying ? "Pause" : "Écouter"}
          </Button>
          <Button
            size="small"
            type="text"
            danger
            disabled={disabled}
            onClick={handleClear}
          >
            {fr.editor.clearVoice}
          </Button>
        </Space>
      )}
    </div>
  );
};

export default AudioRecorder;
