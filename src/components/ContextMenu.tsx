import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Edit3,
  ExternalLink,
  Eye,
  FolderInput,
  FolderOpen,
  Globe,
  Info,
  Lock,
  MessageSquare,
  Pin,
  RotateCcw,
  Trash2,
  Wifi,
  X
} from 'lucide-react';
import { ColorTag, TaskItem } from '../types';
import { COLOR_TAG_HEX } from './TaskCard';

const PALETTE: ColorTag[] = ['red', 'orange', 'yellow', 'green', 'cyan', 'purple', 'gray'];

interface Props {
  x: number;
  y: number;
  task: TaskItem;
  selectedCount: number;
  groups: string[];
  onClose: () => void;
  onAction: (action: string, payload?: any) => void;
}

export const ContextMenu: React.FC<Props> = ({
  x,
  y,
  task,
  selectedCount,
  groups,
  onClose,
  onAction
}) => {
  const countSuffix = selectedCount > 1 ? ` (${selectedCount})` : '';
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: Math.max(8, Math.min(x, window.innerWidth - 260)),
    top: Math.max(8, Math.min(y, window.innerHeight - 540))
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    let nextLeft = x;
    let nextTop = y;

    if (nextLeft + rect.width + pad > window.innerWidth) {
      nextLeft = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (nextTop + rect.height + pad > window.innerHeight) {
      // Flip upward if there is room, otherwise clamp neatly inside viewport
      nextTop = Math.max(pad, window.innerHeight - rect.height - pad);
    }

    setPos({ left: Math.max(pad, nextLeft), top: Math.max(pad, nextTop) });
  }, [x, y]);

  const trigger = (action: string, payload?: any) => {
    onAction(action, payload);
    onClose();
  };

  return (
    <div
      ref={menuRef}
      className="context-menu"
      style={{ left: pos.left, top: pos.top }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="context-quickbar">
        <button className="icon-btn" title="预览 (V)" onClick={() => trigger('preview')}>
          <Eye size={16} />
        </button>
        <button className="icon-btn" title="打开文件夹" onClick={() => trigger('open-folder')}>
          <FolderOpen size={16} />
        </button>
        <button className="icon-btn" title={`删除文件${countSuffix}`} onClick={() => trigger('delete-files')}>
          <Trash2 size={16} />
        </button>
        <button className="icon-btn" title={`仅移出列表${countSuffix}`} onClick={() => trigger('remove-only')}>
          <X size={16} />
        </button>
      </div>

      <button className="menu-item" onClick={() => trigger('preview')}>
        <span className="menu-item-left"><Eye size={14} /> 预览 (P)</span>
        <span className="menu-shortcut">V</span>
      </button>
      <button className="menu-item" onClick={() => trigger('open-browser')}>
        <span className="menu-item-left"><ExternalLink size={14} /> 在浏览器中查看 (B)</span>
        <span className="menu-shortcut">Shift+Enter</span>
      </button>

      <div className="menu-sep" />

      <button className="menu-item" onClick={() => trigger('copy-url')}>
        <span className="menu-item-left"><Copy size={14} /> 复制链接地址{countSuffix} (C)</span>
        <span className="menu-shortcut">Ctrl+C</span>
      </button>

      <div className="menu-sep" />

      <button className="menu-item" onClick={() => trigger('restart')}>
        <span className="menu-item-left"><RotateCcw size={14} /> 重新开始{countSuffix} (S)</span>
      </button>
      <button className="menu-item" onClick={() => trigger('retry-proxy')}>
        <span className="menu-item-left"><Globe size={14} /> 使用代理重试{countSuffix}</span>
      </button>
      <button className="menu-item" onClick={() => trigger('retry-direct')}>
        <span className="menu-item-left"><Wifi size={14} /> 使用直连重试{countSuffix}</span>
      </button>
      <button className="menu-item" onClick={() => trigger('restart-unfinished')}>
        <span className="menu-item-left"><RotateCcw size={14} /> 重新开始所有未完成的任务</span>
      </button>
      <button className="menu-item" onClick={() => trigger('delete-files')}>
        <span className="menu-item-left"><Trash2 size={14} /> 删除任务及本地文件{countSuffix}</span>
        <span className="menu-shortcut">Del</span>
      </button>
      <button className="menu-item" onClick={() => trigger('remove-only')}>
        <span className="menu-item-left"><X size={14} /> 仅从列表移出{countSuffix}</span>
      </button>
      <button className="menu-item" onClick={() => trigger('clear-completed')}>
        <span className="menu-item-left"><X size={14} /> 删除所有已完成的任务</span>
      </button>

      <div className="menu-sep" />

      <button className="menu-item" onClick={() => trigger('mark-done')}>
        <span className="menu-item-left"><Check size={14} /> 标记为已完成 (D)</span>
      </button>
      <button className="menu-item" onClick={() => trigger('toggle-lock')}>
        <span className="menu-item-left">
          <Lock size={14} /> {task.locked ? '取消锁定 (L)' : '锁定 (L)'}
        </span>
        <span className="menu-shortcut">Ctrl+Q</span>
      </button>
      <button className="menu-item" onClick={() => trigger('toggle-pin')}>
        <span className="menu-item-left">
          <Pin size={14} /> {task.pinned ? '取消固定' : '固定'}
        </span>
        <span className="menu-shortcut">Ctrl+P</span>
      </button>

      <div className="menu-sep" />

      <div className="color-palette-row">
        {PALETTE.map((c) => (
          <button
            key={c}
            className={`palette-dot ${task.colorTag === c ? 'active' : ''}`}
            style={{ backgroundColor: COLOR_TAG_HEX[c] }}
            title={`标签: ${c}`}
            onClick={() => trigger('set-color', task.colorTag === c ? '' : c)}
          />
        ))}
      </div>

      <div className="menu-sep" />

      <button className="menu-item" onClick={() => trigger('edit-title')}>
        <span className="menu-item-left"><Edit3 size={14} /> 编辑任务...</span>
        <span className="menu-shortcut">F2</span>
      </button>
      <button className="menu-item" onClick={() => trigger('edit-note')}>
        <span className="menu-item-left"><MessageSquare size={14} /> 编辑注释...</span>
        <span className="menu-shortcut">C</span>
      </button>
      <button className="menu-item" onClick={() => trigger('move-group', groups)}>
        <span className="menu-item-left"><FolderInput size={14} /> 移动到组...</span>
      </button>

      <div className="menu-sep" />

      <button className="menu-item" onClick={() => trigger('info')}>
        <span className="menu-item-left"><Info size={14} /> 信息 (I)...</span>
        <span className="menu-shortcut">A</span>
      </button>
    </div>
  );
};
