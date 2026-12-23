import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Maximize, Minimize, Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { formatMediaTime } from '../../lib/format.ts'

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]

function shouldIgnoreShortcut(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest('input, select, textarea, a'))
}

export function VideoPlayer({ url, name, mime }: { url: string; name: string; mime: string }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [muted, setMuted] = useState(false)
  const [volume, setVolume] = useState(1)
  const [rate, setRate] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)
  const [failed, setFailed] = useState(false)
  const [started, setStarted] = useState(false)

  useEffect(() => {
    function onFullscreenChange() {
      setFullscreen(document.fullscreenElement === containerRef.current)
    }
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])

  function togglePlay() {
    const video = videoRef.current
    if (!video || failed) return
    if (video.paused) {
      void video.play().catch(() => setFailed(true))
    } else {
      video.pause()
    }
  }

  function seekTo(seconds: number) {
    const video = videoRef.current
    if (!video || !Number.isFinite(seconds)) return
    const next = Math.min(Math.max(0, seconds), duration || 0)
    video.currentTime = next
    setCurrentTime(next)
  }

  function changeVolume(next: number) {
    const video = videoRef.current
    if (!video) return
    const normalized = Math.min(1, Math.max(0, next))
    video.volume = normalized
    video.muted = normalized === 0
    setVolume(normalized)
    setMuted(normalized === 0)
  }

  function toggleMute() {
    const video = videoRef.current
    if (!video) return
    const next = !video.muted
    video.muted = next
    setMuted(next)
    if (!next && video.volume === 0) {
      video.volume = 0.5
      setVolume(0.5)
    }
  }

  function changeRate(next: number) {
    const video = videoRef.current
    if (!video) return
    video.playbackRate = next
    setRate(next)
  }

  function toggleFullscreen() {
    const container = containerRef.current
    if (!container) return
    if (document.fullscreenElement === container) {
      void document.exitFullscreen().catch(() => undefined)
    } else {
      void container.requestFullscreen?.().catch(() => undefined)
    }
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (shouldIgnoreShortcut(event.target)) return
    if (event.key === ' ' || event.key === 'k' || event.key === 'K') {
      event.preventDefault()
      togglePlay()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      seekTo(currentTime - 5)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      seekTo(currentTime + 5)
    } else if (event.key === 'm' || event.key === 'M') {
      event.preventDefault()
      toggleMute()
    } else if (event.key === 'f' || event.key === 'F') {
      event.preventDefault()
      toggleFullscreen()
    }
  }

  return (
    <div
      ref={containerRef}
      className={`pv-player pv-video-player ${fullscreen ? 'is-fullscreen' : ''}`}
      tabIndex={0}
      aria-label={`Video player for ${name}`}
      onKeyDown={handleKeyDown}
    >
      <div className="pv-video-stage">
        <video
          ref={videoRef}
          src={url}
          playsInline
          preload="metadata"
          onClick={togglePlay}
          onPlay={() => { setPlaying(true); setStarted(true) }}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onDurationChange={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
          onLoadedMetadata={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
          onVolumeChange={(event) => {
            setMuted(event.currentTarget.muted)
            setVolume(event.currentTarget.volume)
          }}
          onError={() => setFailed(true)}
        />
        {!started && !failed && (
          <button type="button" className="pv-video-big-play" onClick={togglePlay} aria-label={`Play ${name}`}>
            <Play size={30} fill="currentColor" />
          </button>
        )}
        {failed && (
          <div className="pv-inline-error pv-media-error" role="alert">
            <strong>This video could not be played</strong>
            <span>The container or codec may not be supported by this browser. Download the file to play it in a media app.</span>
          </div>
        )}
      </div>
      <div className="pv-controls">
        <button type="button" className="pv-control-button" onClick={togglePlay} disabled={failed} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
        </button>
        <span className="pv-time" aria-live="off">{formatMediaTime(currentTime)} / {formatMediaTime(duration)}</span>
        <input
          className="pv-seek"
          type="range"
          min={0}
          max={duration > 0 ? duration : 1}
          step={0.1}
          value={Math.min(currentTime, duration || 1)}
          disabled={failed || duration <= 0}
          onChange={(event) => seekTo(Number(event.target.value))}
          aria-label="Seek video"
          style={{ ['--pv-progress' as string]: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%` }}
        />
        <button type="button" className="pv-control-button" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'}>
          {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </button>
        <input
          className="pv-volume"
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          onChange={(event) => changeVolume(Number(event.target.value))}
          aria-label="Video volume"
        />
        <select className="pv-rate" value={rate} onChange={(event) => changeRate(Number(event.target.value))} aria-label="Playback speed">
          {RATES.map((value) => <option key={value} value={value}>{value}×</option>)}
        </select>
        <button type="button" className="pv-control-button" onClick={toggleFullscreen} aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}>
          {fullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
        </button>
      </div>
      <p className="pv-hint">Space play/pause · ←/→ seek 5s · M mute · F fullscreen</p>
      <span className="sr-only">{mime}</span>
    </div>
  )
}

export function AudioPlayer({ url, name, mime }: { url: string; name: string; mime: string }) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [duration, setDuration] = useState(0)
  const [currentTime, setCurrentTime] = useState(0)
  const [muted, setMuted] = useState(false)
  const [volume, setVolume] = useState(1)
  const [rate, setRate] = useState(1)
  const [failed, setFailed] = useState(false)

  function togglePlay() {
    const audio = audioRef.current
    if (!audio || failed) return
    if (audio.paused) void audio.play().catch(() => setFailed(true))
    else audio.pause()
  }

  function seekTo(seconds: number) {
    const audio = audioRef.current
    if (!audio) return
    const next = Math.min(Math.max(0, seconds), duration || 0)
    audio.currentTime = next
    setCurrentTime(next)
  }

  function changeVolume(next: number) {
    const audio = audioRef.current
    if (!audio) return
    const normalized = Math.min(1, Math.max(0, next))
    audio.volume = normalized
    audio.muted = normalized === 0
    setVolume(normalized)
    setMuted(normalized === 0)
  }

  function toggleMute() {
    const audio = audioRef.current
    if (!audio) return
    const next = !audio.muted
    audio.muted = next
    setMuted(next)
    if (!next && audio.volume === 0) {
      audio.volume = 0.5
      setVolume(0.5)
    }
  }

  function changeRate(next: number) {
    const audio = audioRef.current
    if (!audio) return
    audio.playbackRate = next
    setRate(next)
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (shouldIgnoreShortcut(event.target)) return
    if (event.key === ' ' || event.key === 'k' || event.key === 'K') {
      event.preventDefault()
      togglePlay()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      seekTo(currentTime - 5)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      seekTo(currentTime + 5)
    } else if (event.key === 'm' || event.key === 'M') {
      event.preventDefault()
      toggleMute()
    }
  }

  return (
    <div className="pv-player pv-audio-player" tabIndex={0} aria-label={`Audio player for ${name}`} onKeyDown={handleKeyDown}>
      <audio
        ref={audioRef}
        src={url}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onDurationChange={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
        onLoadedMetadata={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
        onVolumeChange={(event) => {
          setMuted(event.currentTarget.muted)
          setVolume(event.currentTarget.volume)
        }}
        onError={() => setFailed(true)}
      />
      <div className="pv-audio-art" aria-hidden="true" data-playing={playing}>
        <span /><span /><span /><span /><span />
      </div>
      <div className="pv-audio-body">
        <strong className="pv-audio-name">{name}</strong>
        <span className="pv-audio-meta">{mime} · {formatMediaTime(duration)}</span>
        {failed ? (
          <div className="pv-inline-error" role="alert">
            <strong>This audio could not be played</strong>
            <span>The codec may not be supported by this browser. Download the file to play it in a media app.</span>
          </div>
        ) : (
          <>
            <div className="pv-audio-seek-row">
              <span className="pv-time">{formatMediaTime(currentTime)}</span>
              <input
                className="pv-seek"
                type="range"
                min={0}
                max={duration > 0 ? duration : 1}
                step={0.1}
                value={Math.min(currentTime, duration || 1)}
                disabled={duration <= 0}
                onChange={(event) => seekTo(Number(event.target.value))}
                aria-label="Seek audio"
                style={{ ['--pv-progress' as string]: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%` }}
              />
              <span className="pv-time">{formatMediaTime(duration)}</span>
            </div>
            <div className="pv-controls pv-audio-controls">
              <button type="button" className="pv-audio-play" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
                {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
              </button>
              <button type="button" className="pv-control-button" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'}>
                {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
              </button>
              <input
                className="pv-volume"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(event) => changeVolume(Number(event.target.value))}
                aria-label="Audio volume"
              />
              <select className="pv-rate" value={rate} onChange={(event) => changeRate(Number(event.target.value))} aria-label="Playback speed">
                {RATES.map((value) => <option key={value} value={value}>{value}×</option>)}
              </select>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
