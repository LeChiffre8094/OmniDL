import React, { useEffect, useRef, useState } from 'react';
import { Copy, RefreshCw, X } from 'lucide-react';
import { formatBytes, formatElapsed, TaskItem } from '../types';

interface Props {
  task: TaskItem;
  onClose: () => void;
}

export const TaskInfoModal: React.FC<Props> = ({ task, onClose }) => {
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);

  const headerLines = [
    task.title,
    '',
    `app: OmniDL v0.19`,
    `uid: ${task.id}`,
    `site / album / code: ${task.siteName || '-'} / ${task.albumName || '-'} / ${task.linkCode || '-'}`,
    `input: ${task.url}`,
    `engine: ${task.engine === 'aria2' ? 'libtorrent' : task.engine}`,
    task.proxyOverride ? `proxyOverride: ${task.proxyOverride}` : '',
    `status: ${task.status}`,
    `dir: ${task.outputDir}`,
    task.archivePath ? `archive: ${task.archivePath}` : '',
    `files: ${task.completedFiles} / ${task.totalFiles || task.completedFiles}`,
    `size: ${formatBytes(task.downloadedBytes)}${task.totalBytes ? ` / ${formatBytes(task.totalBytes)}` : ''}`,
    `elapsed: ${formatElapsed(task.elapsedMs)}`,
    `group: ${task.group || '默认'}`,
    `color: ${task.colorTag || 'none'}`,
    `pinned / locked: ${task.pinned} / ${task.locked}`,
    task.note ? `note: ${task.note}` : '',
    task.commandPreview ? `command: ${task.commandPreview}` : '',
    '',
    `[File Names (${task.fileNames.length})]`,
    ...(task.fileNames.length > 0 ? task.fileNames.slice(0, 200) : ['(暂无已落盘文件)']),
    '',
    `[Live Logs (${task.logs.length})]`,
    ...task.logs
  ].filter((v) => v !== undefined);

  const fullText = headerLines.join('\n');

  useEffect(() => {
    if (autoScroll && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [fullText, autoScroll]);

  const handleCopy = async () => {
    await window.omnidl.copyText(fullText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card info-modal" onClick={(e) => e.stopPropagation()}>
        <div className="info-header">
          <span>任务信息 — {task.title}</span>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="info-log-box selectable" ref={logRef}>
          {fullText}
        </div>

        <div className="info-footer">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              className={`switch ${autoScroll ? 'on' : ''}`}
              onClick={() => setAutoScroll((v) => !v)}
            />
            <span>自动刷新和滚动</span>
          </div>

          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn" onClick={handleCopy}>
              <Copy size={14} /> {copied ? '已复制' : '复制全部日志'}
            </button>
            <button
              className="btn"
              onClick={() => {
                if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
              }}
            >
              <RefreshCw size={14} /> 滚动到底部
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
