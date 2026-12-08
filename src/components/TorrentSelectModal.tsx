import React, { useMemo, useRef, useState } from 'react';
import { CheckSquare, Clock, Download, Edit3, Film, Filter, FolderOpen, Square, X } from 'lucide-react';
import { formatBytes, TorrentSelectionPrompt } from '../types';

interface Props {
  prompt: TorrentSelectionPrompt;
  onConfirm: (indices: number[], startImmediately: boolean, customFolderName: string) => void;
  onClose: () => void;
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

export const TorrentSelectModal: React.FC<Props> = ({ prompt, onConfirm, onClose }) => {
  const [folderName, setFolderName] = useState(prompt.title || '');
  const [editingFolder, setEditingFolder] = useState(false);
  const folderInputRef = useRef<HTMLInputElement>(null);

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

  const submit = (startImmediately: boolean) => {
    if (selected.size === 0) return;
    onConfirm(
      Array.from(selected).sort((a, b) => a - b),
      startImmediately,
      folderName.trim()
    );
  };

  const isEd2k = prompt.kind === 'ed2k';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card torrent-select-modal" onClick={(e) => e.stopPropagation()}>
        <div className="info-header">
          <span>{isEd2k ? '选择要下载的 ED2K 文件' : '选择要下载的 BT 文件'}</span>
          <button className="icon-btn" onClick={onClose} title="关闭并取消">
            <X size={16} />
          </button>
        </div>

        {/* Dedicated editable download folder name row */}
        <div className="torrent-folder-row">
          <FolderOpen size={15} color="var(--accent)" style={{ flexShrink: 0 }} />
          {editingFolder ? (
            <input
              ref={folderInputRef}
              className="pref-input"
              style={{ flex: 1, height: 30, fontSize: 13 }}
              value={folderName}
              placeholder="输入自定义保存文件夹名"
              onChange={(e) => setFolderName(e.target.value)}
              onBlur={() => setEditingFolder(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Escape') {
                  setEditingFolder(false);
                }
              }}
              autoFocus
            />
          ) : (
            <span
              className="torrent-folder-name"
              title={folderName}
              onDoubleClick={() => setEditingFolder(true)}
            >
              {folderName || '(默认目录)'}
            </span>
          )}
          <button
            className="icon-btn"
            style={{ width: 28, height: 28, flexShrink: 0 }}
            title="修改下载文件夹名"
            onClick={() => {
              setEditingFolder(true);
              setTimeout(() => folderInputRef.current?.select(), 20);
            }}
          >
            <Edit3 size={14} />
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
              <label key={f.index} className={`torrent-file-row ${checked ? 'checked' : ''}`}>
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

        <div className="info-footer" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" disabled={selected.size === 0} onClick={() => submit(false)}>
            <Clock size={14} /> 稍后下载
          </button>
          <button
            className="btn btn-primary"
            disabled={selected.size === 0}
            onClick={() => submit(true)}
          >
            <Download size={14} /> 开始下载（{selected.size} 个）
          </button>
        </div>
      </div>
    </div>
  );
};
