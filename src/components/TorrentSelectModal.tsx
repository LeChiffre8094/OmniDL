import React, { useMemo, useState } from 'react';
import { CheckSquare, Download, Film, Filter, Square, X } from 'lucide-react';
import { formatBytes, TorrentSelectionPrompt } from '../types';

interface Props {
  prompt: TorrentSelectionPrompt;
  onConfirm: (indices: number[]) => void;
  onCancel: () => void;
}

const VIDEO_EXT_RE = /\.(mp4|mkv|avi|mov|wmv|flv|ts|m2ts|webm|m4v|mpg|mpeg|rmvb)$/i;
const SPAM_EXT_RE = /\.(nfo|txt|url|html?|mht|lnk|exe|bat|cmd|scr|apk|chm)$/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|gif|bmp|webp)$/i;

function isLikelySpamFile(relPath: string, length: number): boolean {
  if (SPAM_EXT_RE.test(relPath)) return true;
  if (IMAGE_EXT_RE.test(relPath) && length < 2 * 1024 * 1024) return true;
  if (length < 512 * 1024 && !VIDEO_EXT_RE.test(relPath)) return true;
  return false;
}

export const TorrentSelectModal: React.FC<Props> = ({ prompt, onConfirm, onCancel }) => {
  const [selected, setSelected] = useState<Set<number>>(() => {
    const clean = prompt.files
      .filter((f) => !isLikelySpamFile(f.relPath, f.length))
      .map((f) => f.index);
    return new Set(clean.length > 0 ? clean : prompt.files.map((f) => f.index));
  });

  const sortedFiles = useMemo(
    () => [...prompt.files].sort((a, b) => b.length - a.length),
    [prompt.files]
  );

  const selectedBytes = useMemo(
    () => prompt.files.reduce((acc, f) => (selected.has(f.index) ? acc + f.length : acc), 0),
    [prompt.files, selected]
  );

  const toggleIndex = (idx: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const selectAll = () => setSelected(new Set(prompt.files.map((f) => f.index)));
  const selectNone = () => setSelected(new Set());
  const selectVideosOnly = () => {
    const vids = prompt.files.filter((f) => VIDEO_EXT_RE.test(f.relPath)).map((f) => f.index);
    setSelected(new Set(vids));
  };
  const filterSpam = () => {
    const clean = prompt.files
      .filter((f) => !isLikelySpamFile(f.relPath, f.length))
      .map((f) => f.index);
    setSelected(new Set(clean));
  };

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal-card torrent-select-modal" onClick={(e) => e.stopPropagation()}>
        <div className="info-header">
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            选择要下载的 BT 文件 — {prompt.title}
          </span>
          <button className="icon-btn" onClick={onCancel} title="取消">
            <X size={16} />
          </button>
        </div>

        <div className="torrent-select-toolbar">
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className="btn" onClick={selectAll}>
              <CheckSquare size={13} /> 全选
            </button>
            <button className="btn" onClick={selectNone}>
              <Square size={13} /> 全不选
            </button>
            <button className="btn" onClick={selectVideosOnly}>
              <Film size={13} /> 仅选视频
            </button>
            <button className="btn" onClick={filterSpam}>
              <Filter size={13} /> 过滤广告小文件
            </button>
          </div>
          <span style={{ fontSize: 12.5, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
            已选 <strong>{selected.size}</strong> / {prompt.files.length} 个 · 共{' '}
            <strong>{formatBytes(selectedBytes)}</strong>
          </span>
        </div>

        <div className="torrent-file-list">
          {sortedFiles.map((f) => {
            const checked = selected.has(f.index);
            return (
              <label
                key={f.index}
                className={`torrent-file-row ${checked ? 'checked' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleIndex(f.index)}
                />
                <span className="torrent-file-name" title={f.relPath}>
                  {f.relPath}
                </span>
                <span className="torrent-file-size">{formatBytes(f.length)}</span>
              </label>
            );
          })}
        </div>

        <div className="info-footer">
          <button className="btn" onClick={onCancel}>
            取消并移除任务
          </button>
          <button
            className="btn btn-primary"
            disabled={selected.size === 0}
            onClick={() => onConfirm(Array.from(selected).sort((a, b) => a - b))}
          >
            <Download size={14} /> 确认开始下载（{selected.size} 个）
          </button>
        </div>
      </div>
    </div>
  );
};
