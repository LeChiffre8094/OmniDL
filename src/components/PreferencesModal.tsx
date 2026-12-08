import React, { useRef, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  FolderOpen,
  Globe,
  Palette,
  Plus,
  Puzzle,
  RefreshCw,
  Settings,
  Sliders,
  Trash2,
  Wifi,
  X,
  XCircle
} from 'lucide-react';
import {
  AppConfig,
  ArchiveFormat,
  CompressionRule,
  CustomRouteRule,
  EngineStatus,
  EngineType,
  ProxyPolicy
} from '../types';

type TabId =
  | 'general'
  | 'network'
  | 'appearance'
  | 'compression'
  | 'engines'
  | 'advanced'
  | 'youtube'
  | 'pixiv'
  | 'instagram'
  | 'twitter';

interface Props {
  config: AppConfig;
  engines: EngineStatus[];
  onChange: (partial: Partial<AppConfig>) => void;
  onRefreshEngines: () => Promise<void>;
  onClose: () => void;
}

const NAV_MAIN: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
  { id: 'general', label: '一般', icon: <Settings size={16} /> },
  { id: 'network', label: '网络', icon: <Wifi size={16} /> },
  { id: 'appearance', label: '外观', icon: <Palette size={16} /> },
  { id: 'compression', label: '压缩', icon: <Archive size={16} /> },
  { id: 'engines', label: '引擎与插件', icon: <Puzzle size={16} /> },
  { id: 'advanced', label: '高级', icon: <Sliders size={16} /> }
];

const NAV_SITES: Array<{ id: TabId; label: string; badge: string; color: string }> = [
  { id: 'youtube', label: 'YouTube', badge: 'YT', color: '#e53935' },
  { id: 'pixiv', label: 'Pixiv', badge: 'P', color: '#0096fa' },
  { id: 'instagram', label: 'Instagram', badge: 'IG', color: '#e1306c' },
  { id: 'twitter', label: 'Twitter / X', badge: 'X', color: '#111827' }
];

const DEFAULT_BUILTIN_ROUTES: CustomRouteRule[] = [
  {
    id: 'route-bunkr',
    name: 'Bunkr 网盘整文件夹',
    domainPattern: 'bunkr.,bunkrr.,bunkr-albums.,balbums.',
    engine: 'gallery-dl',
    proxyPolicy: 'global',
    extraArgs: '-o extractor.bunkr.tlds=true -o domain=bunkr.cr',
    enabled: true
  },
  {
    id: 'route-filester',
    name: 'Filester 网盘',
    domainPattern: 'filester.',
    engine: 'gallery-dl',
    proxyPolicy: 'global',
    extraArgs: '',
    enabled: true
  },
  {
    id: 'route-gofile',
    name: 'GoFile 网盘整文件夹',
    domainPattern: 'gofile.io',
    engine: 'gallery-dl',
    proxyPolicy: 'global',
    extraArgs: '-o extractor.gofile.recursive=true',
    enabled: true
  },
  {
    id: 'route-pixeldrain',
    name: 'Pixeldrain 网盘',
    domainPattern: 'pixeldrain.,pixeldra.in',
    engine: 'gallery-dl',
    proxyPolicy: 'global',
    extraArgs: '',
    enabled: true
  },
  {
    id: 'route-cyberdrop',
    name: 'Cyberdrop 网盘',
    domainPattern: 'cyberdrop.',
    engine: 'gallery-dl',
    proxyPolicy: 'global',
    extraArgs: '',
    enabled: true
  },
  {
    id: 'route-cyberfile',
    name: 'CyberFile 网盘',
    domainPattern: 'cyberfile.',
    engine: 'gallery-dl',
    proxyPolicy: 'global',
    extraArgs: '',
    enabled: true
  },
  {
    id: 'route-goonbox',
    name: 'GoonBox / JPG5 图床',
    domainPattern: 'goonbox.,jpg5.,jpg6.,jpg7.,host.church,jpeg.pet,cuckcapital.cr',
    engine: 'gallery-dl',
    proxyPolicy: 'global',
    extraArgs: '',
    enabled: true
  },
  {
    id: 'route-saint',
    name: 'TurboVid / Saint 视频',
    domainPattern: 'turbo.cr,turbovid.cr,saint2.,saint.',
    engine: 'gallery-dl',
    proxyPolicy: 'global',
    extraArgs: '',
    enabled: true
  },
  {
    id: 'route-buzzheavier',
    name: 'BuzzHeavier / FileDitch',
    domainPattern: 'buzzheavier.,bzzhr.,fuckingfast.,fileditch,theditch.st',
    engine: 'gallery-dl',
    proxyPolicy: 'global',
    extraArgs: '',
    enabled: true
  },
  {
    id: 'route-youtube',
    name: 'YouTube 视频',
    domainPattern: 'youtube.com,youtu.be',
    engine: 'yt-dlp',
    proxyPolicy: 'global',
    extraArgs: '',
    enabled: true
  }
];

const BUILTIN_ROUTE_IDS = new Set(DEFAULT_BUILTIN_ROUTES.map((r) => r.id));

export const PreferencesModal: React.FC<Props> = ({
  config,
  engines,
  onChange,
  onRefreshEngines,
  onClose
}) => {
  const [tab, setTab] = useState<TabId>('general');
  const [search, setSearch] = useState('');
  const [publicIp, setPublicIp] = useState('点击右侧刷新检测');
  const [checkingIp, setCheckingIp] = useState(false);
  const [cookiesText, setCookiesText] = useState<string | null>(null);
  const [loginSiteUrl, setLoginSiteUrl] = useState('https://www.pixiv.net/');
  const [xAuthToken, setXAuthToken] = useState('');
  const [xCt0, setXCt0] = useState('');
  const [cookieStatusMsg, setCookieStatusMsg] = useState('');
  const [newCompTarget, setNewCompTarget] = useState('');
  const routesEndRef = useRef<HTMLDivElement>(null);

  const updateSection = <K extends keyof AppConfig>(section: K, patch: Partial<AppConfig[K]>) => {
    onChange({
      [section]: {
        ...(config[section] as any),
        ...patch
      }
    } as Partial<AppConfig>);
  };

  const handleCheckIp = async () => {
    setCheckingIp(true);
    const ip = await window.omnidl.checkPublicIp();
    setPublicIp(ip);
    setCheckingIp(false);
  };

  const handleViewCookies = async () => {
    const content = await window.omnidl.getCookies();
    setCookiesText(content);
  };

  const handleSaveCookies = async () => {
    if (cookiesText !== null) {
      await window.omnidl.saveCookies(cookiesText);
      setCookiesText(null);
    }
  };

  const handleAddCompressionRule = () => {
    const target = newCompTarget.trim();
    if (!target) return;
    const next: CompressionRule[] = [
      ...config.compression.rules,
      { id: `comp-${Date.now()}`, target, format: 'zip', deleteAfter: false }
    ];
    updateSection('compression', { rules: next });
    setNewCompTarget('');
  };

  const handleAddCustomRoute = () => {
    const next: CustomRouteRule[] = [
      ...config.engines.customRoutes,
      {
        id: `route-${Date.now()}`,
        name: '自定义网盘/站点规则',
        domainPattern: 'example.com',
        engine: 'gallery-dl',
        proxyPolicy: 'global',
        extraArgs: '',
        enabled: true
      }
    ];
    updateSection('engines', { customRoutes: next });
    setTimeout(() => routesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 50);
  };

  const handleResetDefaultRoutes = () => {
    if (!window.confirm('确定将内置 10 项网盘路由恢复为默认参数吗？（你自行新增的路由会保留）')) {
      return;
    }
    const customOnly = config.engines.customRoutes.filter((r) => !BUILTIN_ROUTE_IDS.has(r.id));
    updateSection('engines', {
      customRoutes: [...DEFAULT_BUILTIN_ROUTES.map((r) => ({ ...r })), ...customOnly]
    });
  };

  const globalProxyTag =
    config.network.proxyMode === 'direct'
      ? '直连'
      : config.network.proxyMode === 'custom'
      ? '自定义'
      : '系统';

  const tabTitle =
    NAV_MAIN.find((n) => n.id === tab)?.label ||
    NAV_SITES.find((n) => n.id === tab)?.label ||
    '首选项';

  const matchesSearch = (keywords: string) =>
    !search.trim() || keywords.toLowerCase().includes(search.trim().toLowerCase());

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card pref-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pref-sidebar">
          {NAV_MAIN.map((item) => (
            <button
              key={item.id}
              className={`pref-nav-btn ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
          <div className="menu-sep" />
          {NAV_SITES.map((item) => (
            <button
              key={item.id}
              className={`pref-nav-btn ${tab === item.id ? 'active' : ''}`}
              onClick={() => setTab(item.id)}
            >
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 5,
                  background: item.color,
                  color: '#fff',
                  fontSize: 10,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                {item.badge}
              </span>
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        <div className="pref-main">
          <div className="pref-header">
            <span style={{ fontWeight: 600, fontSize: 15 }}>{tabTitle}</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                className="pref-search"
                placeholder="筛选当前页设置..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button
                className="icon-btn"
                style={{ color: '#fff' }}
                onClick={onClose}
                title="关闭"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          <div className="pref-content">
            {tab === 'general' && (
              <>
                {matchesSearch('语言 language') && (
                  <div className="pref-group">
                    <div className="pref-group-title">语言</div>
                    <select
                      className="pref-select"
                      value={config.general.language}
                      onChange={(e) =>
                        updateSection('general', { language: e.target.value as 'zh-CN' | 'en-US' })
                      }
                    >
                      <option value="zh-CN">简体中文 (Chinese Simplified)</option>
                      <option value="en-US">English</option>
                    </select>
                  </div>
                )}

                {matchesSearch('保存文件夹 目录 下载路径 saveDir') && (
                  <div className="pref-group">
                    <div className="pref-group-title">保存文件夹</div>
                    <div className="pref-row">
                      <input
                        className="pref-input"
                        style={{ flex: 1 }}
                        value={config.general.saveDir}
                        onChange={(e) => updateSection('general', { saveDir: e.target.value })}
                      />
                      <button
                        className="btn"
                        onClick={async () => {
                          const picked = await window.omnidl.selectFolder(config.general.saveDir);
                          if (picked) updateSection('general', { saveDir: picked });
                        }}
                      >
                        <FolderOpen size={14} /> 选择
                      </button>
                    </div>
                    <div className="pref-row">
                      <span>按引擎自动分目录（gallery-dl / yt-dlp / http）</span>
                      <button
                        className={`switch ${config.general.separateByEngine ? 'on' : ''}`}
                        onClick={() =>
                          updateSection('general', {
                            separateByEngine: !config.general.separateByEngine
                          })
                        }
                      />
                    </div>
                  </div>
                )}

                {matchesSearch('文件夹名格式 命名 播放列表') && (
                  <div className="pref-group">
                    <div className="pref-group-title">播放列表与目录整理</div>
                    <div className="pref-row">
                      <span>播放列表全部下载到一个文件夹</span>
                      <button
                        className={`switch ${config.general.playlistSingleFolder ? 'on' : ''}`}
                        onClick={() =>
                          updateSection('general', {
                            playlistSingleFolder: !config.general.playlistSingleFolder
                          })
                        }
                      />
                    </div>
                    <div className="pref-row">
                      <span>自动统计播放列表与网盘目录文件数</span>
                      <button
                        className={`switch ${config.general.countPlaylistFiles ? 'on' : ''}`}
                        onClick={() =>
                          updateSection('general', {
                            countPlaylistFiles: !config.general.countPlaylistFiles
                          })
                        }
                      />
                    </div>
                  </div>
                )}
              </>
            )}

            {tab === 'network' && (
              <>
                {matchesSearch('cookies 导入 导出') && (
                  <div className="pref-group">
                    <div className="pref-group-title">Cookies（Netscape cookies.txt，自动透传给 gallery-dl / yt-dlp）</div>
                    <div className="pref-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <select
                        className="pref-select"
                        style={{ minWidth: 160 }}
                        value={loginSiteUrl}
                        onChange={(e) => setLoginSiteUrl(e.target.value)}
                      >
                        <option value="https://x.com/i/flow/login">X / Twitter 登录</option>
                        <option value="https://www.pixiv.net/">Pixiv 登录</option>
                        <option value="https://www.instagram.com/accounts/login/">Instagram 登录</option>
                        <option value="https://simpcity.su/">SimpCity 登录</option>
                      </select>
                      <button
                        className="btn btn-primary"
                        onClick={async () => {
                          setCookieStatusMsg('请在弹出窗口完成登录，关闭窗口后将自动提取...');
                          const res = await window.omnidl.openLoginCookies(loginSiteUrl);
                          setCookieStatusMsg(res.message);
                        }}
                      >
                        内置窗口登录提取
                      </button>
                      <button className="btn" onClick={handleViewCookies}>查看 / 编辑</button>
                      <button
                        className="btn"
                        onClick={async () => {
                          const ok = await window.omnidl.importCookiesFile();
                          if (ok) setCookieStatusMsg('已导入外部 cookies.txt');
                        }}
                      >
                        导入 cookies.txt...
                      </button>
                      <button
                        className="btn"
                        onClick={async () => {
                          await window.omnidl.exportCookiesFile();
                        }}
                      >
                        导出...
                      </button>
                      <button
                        className="btn"
                        onClick={async () => {
                          await window.omnidl.clearCookies();
                          setCookiesText(null);
                          setCookieStatusMsg('已清空 Cookies');
                        }}
                      >
                        重置
                      </button>
                    </div>
                    <div
                      className="pref-row"
                      style={{
                        flexWrap: 'wrap',
                        gap: 8,
                        paddingTop: 6,
                        borderTop: '1px dashed var(--border)'
                      }}
                    >
                      <input
                        className="pref-input"
                        style={{ flex: 1, minWidth: 160 }}
                        placeholder="X / 推特快捷填入: auth_token（从 Chrome F12 复制）"
                        value={xAuthToken}
                        onChange={(e) => setXAuthToken(e.target.value)}
                      />
                      <input
                        className="pref-input"
                        style={{ flex: 1, minWidth: 140 }}
                        placeholder="ct0（可选）"
                        value={xCt0}
                        onChange={(e) => setXCt0(e.target.value)}
                      />
                      <button
                        className="btn btn-primary"
                        onClick={async () => {
                          const res = await window.omnidl.saveXCookies(xAuthToken, xCt0);
                          setCookieStatusMsg(res.message);
                          if (res.ok) {
                            setXAuthToken('');
                            setXCt0('');
                          }
                        }}
                      >
                        写入 X Cookies
                      </button>
                    </div>
                    {cookieStatusMsg && (
                      <div style={{ fontSize: 12, color: 'var(--accent)' }}>{cookieStatusMsg}</div>
                    )}
                    <div className="pref-row" style={{ marginTop: 4 }}>
                      <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                        自动附带读取本机 Firefox Cookies（仅 Firefox 有效，Chrome 请用上方内置登录）
                      </span>
                      <button
                        className={`switch ${config.network.cookiesFromFirefox ? 'on' : ''}`}
                        onClick={() =>
                          updateSection('network', {
                            cookiesFromFirefox: !config.network.cookiesFromFirefox
                          })
                        }
                      />
                    </div>
                    {cookiesText !== null && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <textarea
                          className="pref-input selectable"
                          style={{ height: 120, padding: 8, fontFamily: 'monospace' }}
                          value={cookiesText}
                          onChange={(e) => setCookiesText(e.target.value)}
                          placeholder="# Netscape HTTP Cookie File"
                        />
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button className="btn btn-primary" onClick={handleSaveCookies}>保存 Cookies</button>
                          <button className="btn" onClick={() => setCookiesText(null)}>取消</button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {matchesSearch('同时下载 最大任务数 线程数 并发') && (
                  <div className="pref-group">
                    <div className="pref-row">
                      <span className="pref-group-title">同时下载的最大任务数</span>
                      <strong>{config.network.maxConcurrentTasks} 任务</strong>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={16}
                      value={config.network.maxConcurrentTasks}
                      onChange={(e) =>
                        updateSection('network', { maxConcurrentTasks: Number(e.target.value) })
                      }
                    />
                    <div className="pref-row" style={{ marginTop: 6 }}>
                      <span className="pref-group-title">单文件多线程分片数（IDM 式加速，Bunkr 等网盘建议 4~6 线程）</span>
                      <strong>{config.network.maxThreadsPerTask} 线程</strong>
                    </div>
                    <input
                      type="range"
                      min={1}
                      max={24}
                      value={config.network.maxThreadsPerTask}
                      onChange={(e) =>
                        updateSection('network', { maxThreadsPerTask: Number(e.target.value) })
                      }
                    />
                    <div className="pref-row" style={{ marginTop: 10 }}>
                      <span className="pref-group-title">
                        P2P 磁盘写入缓存（BT / 磁力 / ED2K，大缓存减少高网速磁盘卡顿）
                      </span>
                      <select
                        className="pref-select"
                        value={config.network.p2pCacheMB || 512}
                        onChange={(e) =>
                          updateSection('network', { p2pCacheMB: Number(e.target.value) })
                        }
                      >
                        <option value={128}>128 MB（省内存）</option>
                        <option value={256}>256 MB</option>
                        <option value={512}>512 MB（推荐）</option>
                        <option value={1024}>1 GB（高速拉满）</option>
                      </select>
                    </div>
                  </div>
                )}

                {matchesSearch('代理 proxy 端口 主机 7897') && (
                  <div className="pref-group">
                    <div className="pref-row">
                      <span className="pref-group-title">代理模式</span>
                      <select
                        className="pref-select"
                        value={config.network.proxyMode || (config.network.proxyEnabled ? 'custom' : 'system')}
                        onChange={(e) => {
                          const mode = e.target.value as 'system' | 'direct' | 'custom';
                          updateSection('network', {
                            proxyMode: mode,
                            proxyEnabled: mode === 'custom'
                          });
                        }}
                      >
                        <option value="system">跟随系统代理（默认）</option>
                        <option value="direct">强制直连（不走任何代理）</option>
                        <option value="custom">自定义代理</option>
                      </select>
                    </div>
                    {config.network.proxyMode === 'direct' && (
                      <div className="pref-row" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        <span>若 Clash 开启了 TUN 虚拟网卡模式，需关闭 TUN 或在 Clash 规则添加直连。</span>
                        <button
                          className="btn"
                          onClick={() =>
                            window.omnidl.copyText(
                              '- PROCESS-NAME,omnidl-bt.exe,DIRECT\n- PROCESS-NAME,aria2c.exe,DIRECT\n- PROCESS-NAME,amuled.exe,DIRECT'
                            )
                          }
                        >
                          复制 Clash 直连规则
                        </button>
                      </div>
                    )}
                    {(config.network.proxyMode === 'custom' || (!config.network.proxyMode && config.network.proxyEnabled)) && (
                      <>
                        <div className="pref-row">
                          <select
                            className="pref-select"
                            value={config.network.proxyProtocol}
                            onChange={(e) =>
                              updateSection('network', {
                                proxyProtocol: e.target.value as 'http' | 'socks5'
                              })
                            }
                          >
                            <option value="http">HTTP</option>
                            <option value="socks5">SOCKS5</option>
                          </select>
                          <input
                            className="pref-input"
                            style={{ flex: 1 }}
                            placeholder="主机，如 127.0.0.1"
                            value={config.network.proxyHost}
                            onChange={(e) =>
                              updateSection('network', { proxyHost: e.target.value })
                            }
                          />
                          <input
                            className="pref-input"
                            type="number"
                            style={{ width: 96 }}
                            placeholder="端口"
                            value={config.network.proxyPort}
                            onChange={(e) =>
                              updateSection('network', { proxyPort: Number(e.target.value) })
                            }
                          />
                        </div>
                        <div className="pref-row">
                          <input
                            className="pref-input"
                            style={{ flex: 1 }}
                            placeholder="账号（可选）"
                            value={config.network.proxyUser}
                            onChange={(e) =>
                              updateSection('network', { proxyUser: e.target.value })
                            }
                          />
                          <input
                            className="pref-input"
                            type="password"
                            style={{ flex: 1 }}
                            placeholder="密码（可选）"
                            value={config.network.proxyPass}
                            onChange={(e) =>
                              updateSection('network', { proxyPass: e.target.value })
                            }
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}

                {matchesSearch('限速 上传 下载 公共 IP') && (
                  <div className="pref-group">
                    <div className="pref-row">
                      <span>下载限速（KB/s，0 为不限）</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <button
                          className={`switch ${config.network.speedLimitEnabled ? 'on' : ''}`}
                          onClick={() =>
                            updateSection('network', {
                              speedLimitEnabled: !config.network.speedLimitEnabled
                            })
                          }
                        />
                        <input
                          className="pref-input"
                          type="number"
                          min={0}
                          style={{ width: 100 }}
                          disabled={!config.network.speedLimitEnabled}
                          value={config.network.speedLimitKBps}
                          onChange={(e) =>
                            updateSection('network', { speedLimitKBps: Number(e.target.value) })
                          }
                        />
                      </div>
                    </div>
                    <div className="pref-row">
                      <span>上传限速（P2P，KB/s，0 为不限，关闭则智能限流防占满上行）</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <button
                          className={`switch ${config.network.uploadSpeedLimitEnabled ? 'on' : ''}`}
                          onClick={() =>
                            updateSection('network', {
                              uploadSpeedLimitEnabled: !config.network.uploadSpeedLimitEnabled
                            })
                          }
                        />
                        <input
                          className="pref-input"
                          type="number"
                          min={0}
                          style={{ width: 100 }}
                          disabled={!config.network.uploadSpeedLimitEnabled}
                          value={config.network.uploadSpeedLimitKBps ?? 1024}
                          onChange={(e) =>
                            updateSection('network', {
                              uploadSpeedLimitKBps: Math.max(0, Number(e.target.value))
                            })
                          }
                        />
                      </div>
                    </div>
                    <div className="pref-row">
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Globe size={15} /> 公共 IP：{publicIp}
                      </span>
                      <button className="btn" onClick={handleCheckIp} disabled={checkingIp}>
                        <RefreshCw size={14} /> {checkingIp ? '检测中...' : '刷新'}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {tab === 'appearance' && (
              <>
                <div className="pref-group">
                  <div className="pref-group-title">主题与配色</div>
                  <div className="pref-row">
                    <span>预设主题</span>
                    <select
                      className="pref-select"
                      value={config.appearance.themePreset}
                      onChange={(e) =>
                        updateSection('appearance', {
                          themePreset: e.target.value as 'emerald' | 'ocean' | 'violet'
                        })
                      }
                    >
                      <option value="emerald">翡翠绿（默认）</option>
                      <option value="ocean">海洋蓝</option>
                      <option value="violet">极光紫</option>
                    </select>
                  </div>
                  <div className="pref-row">
                    <span>自定义主题色</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button
                        className={`switch ${config.appearance.customAccentEnabled ? 'on' : ''}`}
                        onClick={() =>
                          updateSection('appearance', {
                            customAccentEnabled: !config.appearance.customAccentEnabled
                          })
                        }
                      />
                      <input
                        type="color"
                        value={config.appearance.customAccentColor}
                        disabled={!config.appearance.customAccentEnabled}
                        onChange={(e) =>
                          updateSection('appearance', { customAccentColor: e.target.value })
                        }
                      />
                    </div>
                  </div>
                  <div className="pref-row">
                    <span>深色模式</span>
                    <button
                      className={`switch ${config.appearance.darkMode ? 'on' : ''}`}
                      onClick={() =>
                        updateSection('appearance', {
                          darkMode: !config.appearance.darkMode,
                          followSystemTheme: false
                        })
                      }
                    />
                  </div>
                  <div className="pref-row">
                    <span>跟随系统深浅色</span>
                    <button
                      className={`switch ${config.appearance.followSystemTheme ? 'on' : ''}`}
                      onClick={() =>
                        updateSection('appearance', {
                          followSystemTheme: !config.appearance.followSystemTheme
                        })
                      }
                    />
                  </div>
                </div>

                <div className="pref-group">
                  <div className="pref-row">
                    <span>界面缩放 ({config.appearance.uiScale}%)</span>
                    <input
                      type="range"
                      min={85}
                      max={135}
                      step={5}
                      value={config.appearance.uiScale}
                      onChange={(e) =>
                        updateSection('appearance', { uiScale: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div className="pref-row">
                    <span>窗口透明度 ({config.appearance.opacity}%)</span>
                    <input
                      type="range"
                      min={50}
                      max={100}
                      value={config.appearance.opacity}
                      onChange={(e) =>
                        updateSection('appearance', { opacity: Number(e.target.value) })
                      }
                    />
                  </div>
                  <div className="pref-row">
                    <span>自定义背景图片</span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        className="btn"
                        onClick={async () => {
                          const f = await window.omnidl.selectFile([
                            { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }
                          ]);
                          if (f) updateSection('appearance', { backgroundImage: f });
                        }}
                      >
                        选择图片...
                      </button>
                      {config.appearance.backgroundImage && (
                        <button
                          className="btn"
                          onClick={() => updateSection('appearance', { backgroundImage: '' })}
                        >
                          清除
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </>
            )}

            {tab === 'compression' && (
              <>
                <div className="pref-group">
                  <div className="pref-group-title">默认下载后压缩策略</div>
                  <div className="pref-row">
                    <select
                      className="pref-select"
                      value={config.compression.defaultFormat}
                      onChange={(e) =>
                        updateSection('compression', {
                          defaultFormat: e.target.value as ArchiveFormat
                        })
                      }
                    >
                      <option value="none">不压缩打包</option>
                      <option value="zip">打包为 ZIP</option>
                      <option value="cbz">打包为 CBZ</option>
                    </select>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span>压缩后删除原文件夹</span>
                      <button
                        className={`switch ${config.compression.defaultDeleteAfter ? 'on' : ''}`}
                        onClick={() =>
                          updateSection('compression', {
                            defaultDeleteAfter: !config.compression.defaultDeleteAfter
                          })
                        }
                      />
                    </div>
                  </div>
                </div>

                <div className="pref-group">
                  <div className="pref-group-title">按引擎或域名自定义压缩规则</div>
                  {config.compression.rules.map((rule) => (
                    <div className="pref-row" key={rule.id}>
                      <span style={{ minWidth: 120, fontWeight: 500 }}>{rule.target}</span>
                      <select
                        className="pref-select"
                        value={rule.format}
                        onChange={(e) => {
                          const next = config.compression.rules.map((r) =>
                            r.id === rule.id ? { ...r, format: e.target.value as ArchiveFormat } : r
                          );
                          updateSection('compression', { rules: next });
                        }}
                      >
                        <option value="none">不压缩打包</option>
                        <option value="zip">ZIP</option>
                        <option value="cbz">CBZ</option>
                      </select>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>删原文件</span>
                        <button
                          className={`switch ${rule.deleteAfter ? 'on' : ''}`}
                          onClick={() => {
                            const next = config.compression.rules.map((r) =>
                              r.id === rule.id ? { ...r, deleteAfter: !r.deleteAfter } : r
                            );
                            updateSection('compression', { rules: next });
                          }}
                        />
                      </div>
                      <button
                        className="icon-btn"
                        onClick={() =>
                          updateSection('compression', {
                            rules: config.compression.rules.filter((r) => r.id !== rule.id)
                          })
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}

                  <div className="pref-row" style={{ marginTop: 6 }}>
                    <input
                      className="pref-input"
                      style={{ flex: 1 }}
                      placeholder="输入域名或引擎名，如 pixeldrain.com"
                      value={newCompTarget}
                      onChange={(e) => setNewCompTarget(e.target.value)}
                    />
                    <button className="btn btn-primary" onClick={handleAddCompressionRule}>
                      <Plus size={14} /> 添加规则
                    </button>
                  </div>
                </div>
              </>
            )}

            {tab === 'engines' && (
              <>
                <div className="pref-group">
                  <div className="pref-row">
                    <span className="pref-group-title">内置 / 外部核心下载引擎状态</span>
                    <button className="btn" onClick={onRefreshEngines}>
                      <RefreshCw size={14} /> 重新检测
                    </button>
                  </div>
                  {engines.map((eng) => {
                    const key: 'galleryDlPath' | 'ytDlpPath' | 'ffmpegPath' | 'aria2cPath' | 'amulePath' =
                      eng.name === 'gallery-dl'
                        ? 'galleryDlPath'
                        : eng.name === 'yt-dlp'
                        ? 'ytDlpPath'
                        : eng.name === 'aria2c'
                        ? 'aria2cPath'
                        : eng.name === 'amule'
                        ? 'amulePath'
                        : 'ffmpegPath';
                    return (
                      <div
                        key={eng.name}
                        style={{
                          padding: '10px 12px',
                          borderRadius: 8,
                          border: '1px solid var(--border)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6
                        }}
                      >
                        <div className="pref-row">
                          <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                            {eng.available ? (
                              <CheckCircle2 size={16} color="var(--accent)" />
                            ) : (
                              <XCircle size={16} color="var(--danger)" />
                            )}
                            {eng.name}
                            <span className="engine-pill">{eng.source}</span>
                          </span>
                          <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{eng.version}</span>
                        </div>
                        <div className="pref-row">
                          <input
                            className="pref-input"
                            style={{ flex: 1, fontSize: 12 }}
                            placeholder="留空自动使用便携目录 bin/ 或系统 PATH"
                            value={config.engines[key] || eng.resolvedPath}
                            onChange={(e) => updateSection('engines', { [key]: e.target.value })}
                          />
                          <button
                            className="btn"
                            onClick={async () => {
                              const picked = await window.omnidl.selectFile([
                                { name: 'Executable', extensions: ['exe', '*'] }
                              ]);
                              if (picked) updateSection('engines', { [key]: picked });
                            }}
                          >
                            指定路径
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="pref-group">
                  <div className="pref-row">
                    <span className="pref-group-title">自定义域名路由与 CLI 插件参数</span>
                    <button className="btn" onClick={handleResetDefaultRoutes}>
                      <RefreshCw size={14} /> 恢复默认参数
                    </button>
                  </div>
                  {config.engines.customRoutes.map((route) => {
                    const isBuiltin = BUILTIN_ROUTE_IDS.has(route.id);
                    return (
                      <div key={route.id} className="route-rule-card">
                        <div className="route-rule-row">
                          <input
                            className="pref-input route-name-input"
                            value={route.name}
                            readOnly={isBuiltin}
                            title={isBuiltin ? '内置固定规则名称' : '规则名称'}
                            onChange={(e) =>
                              updateSection('engines', {
                                customRoutes: config.engines.customRoutes.map((r) =>
                                  r.id === route.id ? { ...r, name: e.target.value } : r
                                )
                              })
                            }
                          />
                          <input
                            className="pref-input route-domain-input"
                            placeholder="域名关键字（逗号分隔）"
                            value={route.domainPattern}
                            onChange={(e) =>
                              updateSection('engines', {
                                customRoutes: config.engines.customRoutes.map((r) =>
                                  r.id === route.id ? { ...r, domainPattern: e.target.value } : r
                                )
                              })
                            }
                          />
                          <select
                            className="pref-select route-engine-select"
                            value={route.engine}
                            onChange={(e) =>
                              updateSection('engines', {
                                customRoutes: config.engines.customRoutes.map((r) =>
                                  r.id === route.id
                                    ? { ...r, engine: e.target.value as EngineType }
                                    : r
                                )
                              })
                            }
                          >
                            <option value="gallery-dl">gallery-dl</option>
                            <option value="yt-dlp">yt-dlp</option>
                            <option value="http">HTTP 直连</option>
                          </select>
                          <select
                            className="pref-select route-proxy-select"
                            title="该网盘规则的网络分流策略（默认跟随「网络」页设置）"
                            value={route.proxyPolicy || 'global'}
                            onChange={(e) =>
                              updateSection('engines', {
                                customRoutes: config.engines.customRoutes.map((r) =>
                                  r.id === route.id
                                    ? { ...r, proxyPolicy: e.target.value as ProxyPolicy }
                                    : r
                                )
                              })
                            }
                          >
                            <option value="global">跟随网络设置 ({globalProxyTag})</option>
                            <option value="direct">强制直连</option>
                            <option value="proxy">强制走代理</option>
                          </select>
                          {!isBuiltin && (
                            <button
                              className="icon-btn"
                              style={{ flexShrink: 0 }}
                              title="删除自定义规则"
                              onClick={() =>
                                updateSection('engines', {
                                  customRoutes: config.engines.customRoutes.filter(
                                    (r) => r.id !== route.id
                                  )
                                })
                              }
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                        <input
                          className="pref-input"
                          style={{ width: '100%', minWidth: 0 }}
                          placeholder="附加命令行参数（可选，例如 --sleep-request 1）"
                          value={route.extraArgs}
                          onChange={(e) =>
                            updateSection('engines', {
                              customRoutes: config.engines.customRoutes.map((r) =>
                                r.id === route.id ? { ...r, extraArgs: e.target.value } : r
                              )
                            })
                          }
                        />
                      </div>
                    );
                  })}
                  <div ref={routesEndRef} style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 4 }}>
                    <button className="btn btn-primary" onClick={handleAddCustomRoute}>
                      <Plus size={14} /> 新增路由
                    </button>
                  </div>
                </div>
              </>
            )}

            {tab === 'advanced' && (
              <>
                <div className="pref-group">
                  <div className="pref-group-title">系统托盘与通知</div>
                  {[
                    ['minimizeToTray', '点击最小化时最小化到托盘'],
                    ['closeToTray', '点击关闭时最小化到系统托盘'],
                    ['notifyTaskDone', '单个任务完成时显示系统通知'],
                    ['notifyAllDone', '所有任务完成时显示系统通知']
                  ].map(([k, label]) => (
                    <div className="pref-row" key={k}>
                      <span>{label}</span>
                      <button
                        className={`switch ${(config.advanced as any)[k] ? 'on' : ''}`}
                        onClick={() =>
                          updateSection('advanced', { [k]: !(config.advanced as any)[k] } as any)
                        }
                      />
                    </div>
                  ))}
                </div>

                <div className="pref-group">
                  <div className="pref-group-title">系统集成与效率</div>
                  {[
                    ['autoStartUnfinished', '启动后自动继续未完成任务'],
                    ['launchAtStartup', '随 Windows 启动运行'],
                    ['preventSleep', '在下载完成前阻止系统休眠'],
                    ['rememberWindowBounds', '记住窗口位置与大小'],
                    ['showMemoryUsage', '在底部状态栏显示内存占用'],
                    ['bossKeyEnabled', '启用老板键（Ctrl+Shift+H 隐藏/显示）']
                  ].map(([k, label]) => (
                    <div className="pref-row" key={k}>
                      <span>{label}</span>
                      <button
                        className={`switch ${(config.advanced as any)[k] ? 'on' : ''}`}
                        onClick={() =>
                          updateSection('advanced', { [k]: !(config.advanced as any)[k] } as any)
                        }
                      />
                    </div>
                  ))}
                  <div className="pref-row">
                    <span>排除文件扩展名（逗号分隔，如 txt,nfo）</span>
                    <input
                      className="pref-input"
                      style={{ width: 200 }}
                      value={config.advanced.excludeExtensions}
                      onChange={(e) =>
                        updateSection('advanced', { excludeExtensions: e.target.value })
                      }
                    />
                  </div>
                  <div className="pref-row">
                    <span>本地 HTTP API（POST 127.0.0.1:{config.advanced.httpApiPort}/api/add）</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button
                        className={`switch ${config.advanced.httpApiEnabled ? 'on' : ''}`}
                        onClick={() =>
                          updateSection('advanced', {
                            httpApiEnabled: !config.advanced.httpApiEnabled
                          })
                        }
                      />
                      <input
                        className="pref-input"
                        type="number"
                        style={{ width: 88 }}
                        value={config.advanced.httpApiPort}
                        onChange={(e) =>
                          updateSection('advanced', { httpApiPort: Number(e.target.value) })
                        }
                      />
                    </div>
                  </div>
                </div>
              </>
            )}

            {tab === 'youtube' && (
              <div className="pref-group">
                <div className="pref-group-title">YouTube / yt-dlp 下载参数</div>
                <div className="pref-row">
                  <span>封装格式</span>
                  <select
                    className="pref-select"
                    value={config.sites.youtube.format}
                    onChange={(e) =>
                      updateSection('sites', {
                        youtube: { ...config.sites.youtube, format: e.target.value as any }
                      })
                    }
                  >
                    <option value="mp4">MP4（视频）</option>
                    <option value="mkv">MKV（视频）</option>
                    <option value="webm">WebM（视频）</option>
                    <option value="mp3">MP3（仅音频）</option>
                    <option value="m4a">M4A（仅音频）</option>
                  </select>
                </div>
                <div className="pref-row">
                  <span>最高分辨率</span>
                  <select
                    className="pref-select"
                    value={config.sites.youtube.resolution}
                    onChange={(e) =>
                      updateSection('sites', {
                        youtube: { ...config.sites.youtube, resolution: e.target.value as any }
                      })
                    }
                  >
                    <option value="best">原画最高</option>
                    <option value="2160">4K (2160p)</option>
                    <option value="1440">2K (1440p)</option>
                    <option value="1080">1080p</option>
                    <option value="720">720p</option>
                    <option value="480">480p</option>
                  </select>
                </div>
                <div className="pref-row">
                  <span>文件名模板</span>
                  <input
                    className="pref-input"
                    style={{ width: 320 }}
                    value={config.sites.youtube.filenameTemplate}
                    onChange={(e) =>
                      updateSection('sites', {
                        youtube: { ...config.sites.youtube, filenameTemplate: e.target.value }
                      })
                    }
                  />
                </div>
                {[
                  ['downloadSubtitles', '下载字幕'],
                  ['downloadThumbnail', '保存视频缩略图'],
                  ['addChapters', '写入章节标记（如果有）'],
                  ['setModifiedToUploadDate', '将文件修改日期更改为上传日期']
                ].map(([k, label]) => (
                  <div className="pref-row" key={k}>
                    <span>{label}</span>
                    <button
                      className={`switch ${(config.sites.youtube as any)[k] ? 'on' : ''}`}
                      onClick={() =>
                        updateSection('sites', {
                          youtube: {
                            ...config.sites.youtube,
                            [k]: !(config.sites.youtube as any)[k]
                          }
                        })
                      }
                    />
                  </div>
                ))}
              </div>
            )}

            {tab === 'pixiv' && (
              <div className="pref-group">
                <div className="pref-group-title">Pixiv（透传给 gallery-dl）</div>
                <div className="pref-row">
                  <span>文件名格式</span>
                  <input
                    className="pref-input"
                    style={{ width: 300 }}
                    value={config.sites.pixiv.filenameTemplate}
                    onChange={(e) =>
                      updateSection('sites', {
                        pixiv: { ...config.sites.pixiv, filenameTemplate: e.target.value }
                      })
                    }
                  />
                </div>
              </div>
            )}

            {tab === 'instagram' && (
              <div className="pref-group">
                <div className="pref-group-title">Instagram（透传给 gallery-dl）</div>
                <div className="pref-row">
                  <span>文件名格式</span>
                  <input
                    className="pref-input"
                    style={{ width: 300 }}
                    value={config.sites.instagram.filenameTemplate}
                    onChange={(e) =>
                      updateSection('sites', {
                        instagram: { ...config.sites.instagram, filenameTemplate: e.target.value }
                      })
                    }
                  />
                </div>
                <div className="pref-row">
                  <span>包括故事（Stories）</span>
                  <button
                    className={`switch ${config.sites.instagram.includeStories ? 'on' : ''}`}
                    onClick={() =>
                      updateSection('sites', {
                        instagram: {
                          ...config.sites.instagram,
                          includeStories: !config.sites.instagram.includeStories
                        }
                      })
                    }
                  />
                </div>
              </div>
            )}

            {tab === 'twitter' && (
              <div className="pref-group">
                <div className="pref-group-title">Twitter / X（透传给 gallery-dl）</div>
                <div className="pref-row">
                  <span>文件名格式</span>
                  <input
                    className="pref-input"
                    style={{ width: 300 }}
                    value={config.sites.twitter.filenameTemplate}
                    onChange={(e) =>
                      updateSection('sites', {
                        twitter: { ...config.sites.twitter, filenameTemplate: e.target.value }
                      })
                    }
                  />
                </div>
                <div className="pref-row">
                  <span>包含转发推文（Retweets）</span>
                  <button
                    className={`switch ${config.sites.twitter.includeRetweets ? 'on' : ''}`}
                    onClick={() =>
                      updateSection('sites', {
                        twitter: {
                          ...config.sites.twitter,
                          includeRetweets: !config.sites.twitter.includeRetweets
                        }
                      })
                    }
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
