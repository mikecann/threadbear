// A clip's controls, in a bar under it and never over the picture (Mike,
// 2 Jan 2027: the player's own controls covered what the clip was showing).
// For a review's clips, beside the thread in the app (review-pane-host.tsx)
// and on the website (review-shot.tsx); the app's file pane has the same bar,
// drawn by AppKit (TBFilmBar in desktop/gpui/native/media_views.m).
import { useEffect, useState } from 'react';
import './video-bar.css';

const SPEEDS = [0.5, 1, 1.25, 1.5, 2];

/** Safari's own full screen, the only one an iPhone has. */
type SafariVideo = HTMLVideoElement & { webkitSupportsFullscreen?: boolean; webkitEnterFullscreen?: () => void };

function formatClock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const tail = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${tail}` : `${Math.floor(s / 60)}:${tail}`;
}

const readVideo = (v: HTMLVideoElement | null) => ({
  playing: !!v && !v.paused,
  time: v?.currentTime ?? 0,
  duration: v && Number.isFinite(v.duration) ? v.duration : 0,
  silent: !!v && (v.muted || v.volume === 0),
  volume: v ? (v.muted ? 0 : v.volume) : 1,
  speed: v?.playbackRate ?? 1,
  captions: !!v && v.textTracks.length > 0,
  captionsOn: !!v && [...v.textTracks].some((t) => t.mode === 'showing'),
  canFill: !!v && (document.fullscreenEnabled || !!(v as SafariVideo).webkitSupportsFullscreen),
});

const EVENTS = ['play', 'pause', 'timeupdate', 'seeking', 'seeked', 'durationchange', 'loadedmetadata', 'volumechange', 'ratechange'];

/** `video` is null until the clip is first played; the bar holds its place, so nothing below moves as it starts. */
export function VideoBar({ video, label, onToggle }: { video: HTMLVideoElement | null; label: string; onToggle: () => void }) {
  const [now, setNow] = useState(() => readVideo(video));
  useEffect(() => {
    const read = () => setNow(readVideo(video));
    read();
    if (!video) return undefined;
    // Full screen has no bar under it, so the browser's own controls show there.
    const filled = () => {
      video.toggleAttribute('controls', document.fullscreenElement === video);
    };
    for (const name of EVENTS) video.addEventListener(name, read);
    for (const name of ['change', 'addtrack', 'removetrack']) video.textTracks.addEventListener(name, read);
    document.addEventListener('fullscreenchange', filled);
    return () => {
      for (const name of EVENTS) video.removeEventListener(name, read);
      for (const name of ['change', 'addtrack', 'removetrack']) video.textTracks.removeEventListener(name, read);
      document.removeEventListener('fullscreenchange', filled);
    };
  }, [video]);
  // Smoother than timeupdate's four a second, and only while it plays.
  const { playing } = now;
  useEffect(() => {
    if (!video || !playing) return undefined;
    let frame = requestAnimationFrame(function tick() {
      setNow((n) => ({ ...n, time: video.currentTime }));
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [video, playing]);

  const change = (how: (v: HTMLVideoElement) => void) => () => {
    if (video) how(video);
  };
  const mute = change((v) => {
    const silent = v.muted || v.volume === 0;
    v.muted = !silent;
    if (silent && v.volume === 0) v.volume = 1;
  });
  const toggleCaptions = change((v) => {
    const tracks = [...v.textTracks];
    const on = tracks.some((t) => t.mode === 'showing');
    tracks.forEach((t, i) => {
      t.mode = !on && i === 0 ? 'showing' : 'disabled';
    });
  });
  const fill = change((v) => {
    if (document.fullscreenEnabled) v.requestFullscreen().catch(() => undefined);
    else (v as SafariVideo).webkitEnterFullscreen?.();
  });
  const playName = now.playing ? 'Pause' : 'Play';
  const muteName = now.silent ? 'Unmute' : 'Mute';
  return (
    // A control that was clicked lets go of the keys, so Space plays and pauses.
    <div
      className="vb"
      role="group"
      aria-label={`Controls for ${label}`}
      onPointerUp={(e) => {
        if (e.target instanceof HTMLInputElement) e.target.blur();
      }}
    >
      <button onClick={onToggle} aria-label={`${playName} ${label}`} title={`${playName} (Space)`}>
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d={now.playing ? 'M6 4h4.5v16H6zM13.5 4H18v16h-4.5z' : 'M7 4l13 8-13 8z'} />
        </svg>
      </button>
      <span className="vb-time">{formatClock(now.time)}</span>
      <input
        className="vb-track"
        type="range"
        min={0}
        max={now.duration || 1}
        step="any"
        value={Math.min(now.time, now.duration || 1)}
        disabled={!now.duration}
        style={{ ['--done' as string]: `${now.duration ? (now.time / now.duration) * 100 : 0}%` }}
        onChange={(e) => {
          const to = Number(e.target.value);
          change((v) => {
            v.currentTime = to;
          })();
        }}
        aria-label={`Where ${label} is up to`}
        aria-valuetext={formatClock(now.time)}
        title="Drag to move through it"
      />
      <span className="vb-time vb-length">{now.duration ? formatClock(now.duration) : ''}</span>
      <button onClick={mute} disabled={!video} aria-label={muteName} title={muteName}>
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="M3 9h4l6-5v16l-6-5H3z" />
          <path className="vb-line" d={now.silent ? 'M16.5 9.5l5 5M21.5 9.5l-5 5' : 'M16 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13'} />
        </svg>
      </button>
      <input
        className="vb-track vb-volume"
        type="range"
        min={0}
        max={1}
        step="any"
        value={now.volume}
        disabled={!video}
        style={{ ['--done' as string]: `${now.volume * 100}%` }}
        onChange={(e) => {
          const to = Number(e.target.value);
          change((v) => {
            v.volume = to;
            v.muted = to === 0;
          })();
        }}
        aria-label="Volume"
        title="Volume"
      />
      {now.captions ? (
        <button className={now.captionsOn ? 'vb-on' : undefined} onClick={toggleCaptions} aria-pressed={now.captionsOn} aria-label="Captions" title={now.captionsOn ? 'Turn captions off' : 'Turn captions on'}>
          CC
        </button>
      ) : null}
      <select
        value={now.speed}
        disabled={!video}
        onChange={(e) => {
          const to = Number(e.target.value);
          change((v) => {
            v.playbackRate = to;
          })();
          e.target.blur();
        }}
        aria-label="Speed"
        title="Speed"
      >
        {SPEEDS.map((s) => (
          <option key={s} value={s}>
            {s}×
          </option>
        ))}
      </select>
      {now.canFill ? (
        <button onClick={fill} aria-label="Full screen" title="Full screen">
          <svg viewBox="0 0 24 24" aria-hidden>
            <path className="vb-line" d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />
          </svg>
        </button>
      ) : null}
    </div>
  );
}
