import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  Volume2,
  VolumeX,
  X
} from 'lucide-react';
import { PreviewMediaFile } from '../types';

interface Props {
  title: string;
  dir: string;
  files: PreviewMediaFile[];
  onClose: () => void;
}

function formatMediaTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export const MediaPreviewModal: React.FC<Props> = ({ title, files, onClose }) => {
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);

  // Video state — strictly muted by default for privacy
  const videoRef = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  const [volume, setVolume] = useState(0.5);
  const [playing, setPlaying] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [videoError, setVideoError] = useState(false);

  // Image state — purely offline zoom & pan
  const [zoom, setZoom] = useState(1);
  const [fitMode, setFitMode] = useState(true);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0
  });
  const preloadCacheRef = useRef<HTMLImageElement[]>([]);

  const current = files[index];

  // Cleanly release video HTTP stream & file handles on close/unmount
  const releaseVideoElement = () => {
    const v = videoRef.current;
    if (v) {
      try {
        v.pause();
        v.removeAttribute('src');
        v.load();
      } catch {
        // ignore
      }
    }
  };

  const handleClose = () => {
    releaseVideoElement();
    preloadCacheRef.current = [];
    window.omnidl.releasePreview().catch(() => {});
    onClose();
  };

  useEffect(() => {
    return () => {
      releaseVideoElement();
      preloadCacheRef.current = [];
      window.omnidl.releasePreview().catch(() => {});
    };
  }, []);

  useEffect(() => {
    setZoom(1);
    setFitMode(true);
    setPan({ x: 0, y: 0 });
    setCurrentTime(0);
    setDuration(0);
    setPlaying(true);
    setVideoError(false);
  }, [index, current?.streamUrl]);

  // Preload ONLY prev 1 + next 1 image asynchronously to keep RAM ~300MB while making switching snappy
  useEffect(() => {
    preloadCacheRef.current = [];
    if (files.length <= 1) return;
    const neighborIndices = [
      (index + 1) % files.length,
      (index - 1 + files.length) % files.length
    ];
    const imgs: HTMLImageElement[] = [];
    for (const ni of neighborIndices) {
      const f = files[ni];
      if (f && f.kind === 'image') {
        const img = new Image();
        img.decoding = 'async';
        img.src = f.streamUrl;
        if (typeof img.decode === 'function') {
          img.decode().catch(() => {});
        }
        imgs.push(img);
      }
    }
    preloadCacheRef.current = imgs;
  }, [index, files]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = muted;
      videoRef.current.volume = volume;
      videoRef.current.playbackRate = playbackRate;
    }
  }, [muted, volume, playbackRate, index]);

  const goPrev = () => {
    if (files.length <= 1) return;
    setIndex((i) => (i - 1 + files.length) % files.length);
  };

  const goNext = () => {
    if (files.length <= 1) return;
    setIndex((i) => (i + 1) % files.length);
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      setPlaying(true);
    } else {
      v.pause();
      setPlaying(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleClose();
        return;
      }
      if (!current) return;
      if (current.kind === 'video') {
        if (e.key === ' ') {
          e.preventDefault();
          togglePlay();
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (videoRef.current) {
            videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 5);
          }
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          if (videoRef.current) {
            videoRef.current.currentTime = Math.min(
              videoRef.current.duration || 0,
              videoRef.current.currentTime + 5
            );
          }
        } else if (e.key.toLowerCase() === 'm') {
          setMuted((m) => !m);
        }
      } else {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          goPrev();
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          goNext();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [current, files.length]);

  return (
    <div
      className={`modal-card media-preview-modal ${expanded ? 'expanded' : 'compact'}`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top Bar */}
      <div className="media-preview-header">
        <div className="media-preview-title-wrap">
          <span className="media-privacy-badge">
            {current?.kind === 'video' ? (muted ? '静音' : '有声') : '离线看图'}
          </span>
          <span className="media-preview-filename" title={current?.name || title}>
            {current ? current.name : title}
          </span>
          {files.length > 1 && (
            <span className="media-preview-counter">
              {index + 1}/{files.length}
            </span>
          )}
        </div>

        <div className="media-preview-actions">
          {files.length > 1 && (
            <>
              <button className="icon-btn" onClick={goPrev} title="上一个 (←)">
                <ChevronLeft size={15} />
              </button>
              <button className="icon-btn" onClick={goNext} title="下一个 (→)">
                <ChevronRight size={15} />
              </button>
            </>
          )}
          <button
            className="btn"
            style={{ height: 26, padding: '0 8px', fontSize: 12 }}
            onClick={() => setExpanded((v) => !v)}
            title={expanded ? '还原左下角小窗' : '在软件界面内放大预览'}
          >
            {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            {expanded ? '窗口' : '最大化'}
          </button>
          <button className="icon-btn" onClick={handleClose} title="关闭 (Esc)">
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Main Viewport */}
      <div className="media-preview-stage">
        {!current ? (
          <div className="media-preview-empty">
            <span>当前目录暂无已落盘的图片或视频文件</span>
          </div>
        ) : current.kind === 'video' ? (
          <div className="media-video-wrap">
            {videoError ? (
              <div className="media-preview-empty">
                <span>该视频编码暂不支持内置播放器解码</span>
              </div>
            ) : (
              <>
                <video
                  ref={videoRef}
                  key={current.streamUrl}
                  src={current.streamUrl}
                  className="media-video-el"
                  autoPlay
                  muted={muted}
                  playsInline
                  onClick={togglePlay}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    v.muted = muted;
                    v.volume = volume;
                    v.playbackRate = playbackRate;
                    setDuration(v.duration || 0);
                  }}
                  onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime || 0)}
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onError={() => setVideoError(true)}
                />
                <div className="media-video-controls">
                  <button className="icon-btn" onClick={togglePlay} title="播放/暂停 (Space)">
                    {playing ? <Pause size={15} /> : <Play size={15} />}
                  </button>

                  <span className="media-time">
                    {formatMediaTime(currentTime)}/{formatMediaTime(duration)}
                  </span>

                  <input
                    type="range"
                    className="media-seek-bar"
                    min={0}
                    max={duration > 0 ? duration : 100}
                    step={0.1}
                    value={Math.min(currentTime, duration || 0)}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setCurrentTime(val);
                      if (videoRef.current) videoRef.current.currentTime = val;
                    }}
                  />

                  <button
                    className={`btn ${muted ? 'btn-muted-warn' : ''}`}
                    style={{ height: 26, padding: '0 6px', fontSize: 11.5 }}
                    onClick={() => setMuted((m) => !m)}
                    title="切换静音 (M)"
                  >
                    {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                    {expanded && (muted ? '已静音' : '有声')}
                  </button>

                  {expanded && (
                    <input
                      type="range"
                      className="media-vol-bar"
                      min={0}
                      max={1}
                      step={0.05}
                      value={muted ? 0 : volume}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setVolume(v);
                        if (v > 0 && muted) setMuted(false);
                        if (v === 0) setMuted(true);
                      }}
                    />
                  )}

                  <select
                    className="pref-select"
                    style={{ height: 26, fontSize: 11.5, padding: '0 4px' }}
                    value={playbackRate}
                    onChange={(e) => setPlaybackRate(Number(e.target.value))}
                    title="播放倍速"
                  >
                    <option value={1}>1x</option>
                    <option value={1.25}>1.25x</option>
                    <option value={1.5}>1.5x</option>
                    <option value={2}>2x</option>
                  </select>
                </div>
              </>
            )}
          </div>
        ) : (
          <div
            className="media-image-wrap"
            onWheel={(e) => {
              e.preventDefault();
              const delta = e.deltaY < 0 ? 0.15 : -0.15;
              setFitMode(false);
              setZoom((z) => Math.min(5, Math.max(0.25, Number((z + delta).toFixed(2)))));
            }}
            onMouseDown={(e) => {
              if (e.button !== 0 || fitMode) return;
              dragRef.current = {
                active: true,
                startX: e.clientX,
                startY: e.clientY,
                origX: pan.x,
                origY: pan.y
              };
            }}
            onMouseMove={(e) => {
              if (!dragRef.current.active) return;
              setPan({
                x: dragRef.current.origX + (e.clientX - dragRef.current.startX),
                y: dragRef.current.origY + (e.clientY - dragRef.current.startY)
              });
            }}
            onMouseUp={() => {
              dragRef.current.active = false;
            }}
            onMouseLeave={() => {
              dragRef.current.active = false;
            }}
            onDoubleClick={() => {
              setFitMode((f) => !f);
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
          >
            <img
              src={current.streamUrl}
              alt={current.name}
              decoding="async"
              draggable={false}
              className={`media-image-el ${fitMode ? 'fit' : 'free'}`}
              style={
                fitMode
                  ? undefined
                  : { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }
              }
            />

            <div className="media-image-toolbar">
              <span>{fitMode ? '适应' : `${Math.round(zoom * 100)}%`}</span>
              <button
                className="icon-btn"
                title={fitMode ? '1:1 原图' : '适应窗口'}
                onClick={() => {
                  setFitMode((f) => !f);
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
              >
                {fitMode ? <Maximize2 size={13} /> : <Minimize2 size={13} />}
              </button>
              <button
                className="icon-btn"
                title="重置视图"
                onClick={() => {
                  setFitMode(true);
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                }}
              >
                <RotateCcw size={13} />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Lightweight Quick-Jump Slider for Multi-File Albums (zero bulk image DOM nodes!) */}
      {files.length > 1 && (
        <div className="media-nav-bar">
          <button className="icon-btn" onClick={goPrev} title="上一张 (←)">
            <ChevronLeft size={15} />
          </button>
          <input
            type="range"
            className="media-seek-bar"
            min={0}
            max={files.length - 1}
            step={1}
            value={index}
            onChange={(e) => setIndex(Number(e.target.value))}
          />
          <span className="media-time">
            {index + 1} / {files.length}
          </span>
          <button className="icon-btn" onClick={goNext} title="下一张 (→)">
            <ChevronRight size={15} />
          </button>
        </div>
      )}
    </div>
  );
};
