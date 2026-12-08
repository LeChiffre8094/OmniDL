import json
import os
import signal
import sys
import time
import warnings

warnings.filterwarnings("ignore", category=DeprecationWarning)

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

try:
    import libtorrent as lt
except Exception as exc:
    sys.stderr.write(f"[OmniDL-BT] libtorrent 不可用: {exc}\n")
    sys.stderr.flush()
    sys.exit(88)


STOP_REQUESTED = False


def _handle_stop(signum, frame):
    global STOP_REQUESTED
    STOP_REQUESTED = True


signal.signal(signal.SIGINT, _handle_stop)
signal.signal(signal.SIGTERM, _handle_stop)


def _create_session(
    dht_state_path: str,
    speed_limit_kbps: int = 0,
    cache_mb: int = 512,
    upload_limit_kbps: int = -1,
    metadata_only: bool = False,
) -> "lt.session":
    safe_cache_mb = max(64, min(2048, int(cache_mb or 512)))
    # -1 = smart default 1024 KB/s; 0 = unlimited; >0 = user-specified KB/s
    if upload_limit_kbps == 0:
        ul_bytes = 0
    elif upload_limit_kbps > 0:
        ul_bytes = int(upload_limit_kbps * 1024)
    else:
        ul_bytes = 1024 * 1024
    settings = {
        "user_agent": "qBittorrent/4.6.5",
        "peer_fingerprint": "-qB4650-",
        # Dynamic free port per process so concurrent BT tasks never collide on port 51413 or hijack UPnP
        "listen_interfaces": "0.0.0.0:0,[::]:0",
        "enable_dht": True,
        "enable_lsd": True,
        "enable_upnp": not metadata_only,
        "enable_natpmp": not metadata_only,
        "enable_incoming_utp": True,
        "enable_outgoing_utp": True,
        "enable_incoming_tcp": True,
        "enable_outgoing_tcp": True,
        "announce_to_all_trackers": True,
        "announce_to_all_tiers": True,
        # Lightweight settings during metadata fetch so new magnets don't choke NAT for active downloads
        "connections_limit": 120 if metadata_only else 500,
        "connection_speed": 40 if metadata_only else 100,
        "active_downloads": 12,
        "active_limit": 24,
        "max_out_request_queue": 500 if metadata_only else 3000,
        "max_allowed_in_request_queue": 500 if metadata_only else 3000,
        "request_queue_time": 3,
        "mixed_mode_algorithm": 0,  # prefer_tcp: avoid uTP jitter throttling TCP peers
        "allow_multiple_connections_per_ip": True,
        "dht_upload_rate_limit": 8000 if metadata_only else 20000,
        # Disk write RAM cache & socket buffers (256MB / 512MB / 1GB user-selectable)
        "max_queued_disk_bytes": (32 if metadata_only else safe_cache_mb) * 1024 * 1024,
        "recv_socket_buffer_size": (1 if metadata_only else 4) * 1024 * 1024,
        "send_socket_buffer_size": (1 if metadata_only else 2) * 1024 * 1024,
        "send_buffer_watermark": 4 * 1024 * 1024,
        "send_buffer_low_watermark": 1024 * 1024,
        "send_buffer_watermark_factor": 150,
        "aio_threads": 4 if metadata_only else 16,
        "upload_rate_limit": ul_bytes,
        "download_rate_limit": int(speed_limit_kbps * 1024) if speed_limit_kbps > 0 else 0,
        "dht_bootstrap_nodes": (
            "router.bittorrent.com:6881,"
            "router.utorrent.com:6881,"
            "dht.transmissionbt.com:6881,"
            "dht.aelitis.com:6881,"
            "dht.libtorrent.org:25401"
        ),
    }

    ses = lt.session(settings)
    # Enable BitTorrent Protocol Encryption (PE + RC4) to bypass ISP plaintext BT QoS throttling
    enc_enabled = getattr(getattr(lt, "enc_policy", None), "enabled", 1)
    enc_both = getattr(getattr(lt, "enc_level", None), "both", 3)
    for opt_k, opt_v in (
        ("out_enc_policy", enc_enabled),
        ("in_enc_policy", enc_enabled),
        ("allowed_enc_level", enc_both),
        ("prefer_rc4", True),
        ("hashing_threads", 4),
        ("cache_size", (safe_cache_mb * 1024) // 16),
    ):
        try:
            ses.apply_settings({opt_k: opt_v})
        except Exception:
            pass

    if dht_state_path and os.path.exists(dht_state_path):
        try:
            with open(dht_state_path, "rb") as f:
                raw = f.read()
            if raw:
                ses.load_state(lt.bdecode(raw))
        except Exception:
            pass

    return ses


def _save_dht_state(ses: "lt.session", dht_state_path: str) -> None:
    if not dht_state_path:
        return
    try:
        os.makedirs(os.path.dirname(dht_state_path), exist_ok=True)
        state = ses.save_state()
        with open(dht_state_path, "wb") as f:
            f.write(lt.bencode(state))
    except Exception:
        pass


def _run_metadata(cfg: dict) -> int:
    magnet = cfg["magnet"]
    output_dir = cfg["outputDir"]
    dht_state = cfg.get("dhtStatePath", "")
    trackers = cfg.get("trackers") or []
    timeout_sec = int(cfg.get("timeoutSec", 90) or 90)

    os.makedirs(output_dir, exist_ok=True)
    ses = _create_session(dht_state, 0, metadata_only=True)

    params = lt.parse_magnet_uri(magnet)
    params.save_path = output_dir
    params.flags |= lt.torrent_flags.upload_mode
    existing_tr = list(params.trackers)
    for tr in trackers:
        if tr and tr not in existing_tr:
            existing_tr.append(tr)
    params.trackers = existing_tr

    handle = ses.add_torrent(params)
    start = time.monotonic()
    last_log = 0.0

    while not handle.status().has_metadata and not STOP_REQUESTED:
        if time.monotonic() - start > timeout_sec:
            sys.stderr.write("[OmniDL-BT] 拉取磁力元数据超时\n")
            sys.stderr.flush()
            _save_dht_state(ses, dht_state)
            return 2
        now = time.monotonic()
        if now - last_log >= 0.8:
            st = handle.status()
            sys.stdout.write(f"OMNIDL_BT_META_PEERS|{st.num_peers}\n")
            sys.stdout.flush()
            last_log = now
        time.sleep(0.25)

    if STOP_REQUESTED:
        _save_dht_state(ses, dht_state)
        return 1

    ti = handle.torrent_file()
    info_hash = str(ti.info_hash())
    torrent_path = os.path.join(output_dir, f"{info_hash}.torrent")
    ct = lt.create_torrent(ti)
    with open(torrent_path, "wb") as f:
        f.write(lt.bencode(ct.generate()))

    _save_dht_state(ses, dht_state)
    sys.stdout.write(f"OMNIDL_BT_META_OK|{torrent_path}\n")
    sys.stdout.flush()
    return 0


def _run_download(cfg: dict) -> int:
    torrent_path = cfg["torrentPath"]
    output_dir = cfg["outputDir"]
    dht_state = cfg.get("dhtStatePath", "")
    trackers = cfg.get("trackers") or []
    selected_indices = cfg.get("selectedIndices") or []
    rename_map = cfg.get("renameMap") or {}
    flatten_root = bool(cfg.get("flattenRoot", False))
    speed_limit_kbps = int(cfg.get("speedLimitKBps", 0) or 0)
    upload_limit_kbps = int(cfg.get("uploadLimitKBps", -1) if cfg.get("uploadLimitKBps") is not None else -1)
    cache_mb = int(cfg.get("cacheMB", 512) or 512)

    os.makedirs(output_dir, exist_ok=True)
    ses = _create_session(dht_state, speed_limit_kbps, cache_mb, upload_limit_kbps)

    ti = lt.torrent_info(torrent_path)

    # If user customized the folder name, strip the original explicit inner root folder from paths
    if flatten_root and ti.num_files() > 0:
        fs_obj = ti.files()
        for idx0 in range(ti.num_files()):
            key = str(idx0 + 1)
            if key in rename_map:
                continue
            orig_rel = fs_obj.file_path(idx0).replace("\\", "/")
            parts = [p for p in orig_rel.split("/") if p]
            if len(parts) > 1:
                try:
                    ti.rename_file(idx0, "/".join(parts[1:]))
                except Exception:
                    pass

    # Apply Windows MAX_PATH safe renames before adding torrent (keys are 1-based string indices)
    for k, new_rel in rename_map.items():
        try:
            idx0 = int(k) - 1
            if 0 <= idx0 < ti.num_files():
                ti.rename_file(idx0, str(new_rel))
        except Exception:
            pass

    params = lt.add_torrent_params()
    params.ti = ti
    params.save_path = output_dir

    # Properly reassign params.trackers (Boost.Python returns a copy on read!)
    merged_tr: list[str] = []
    seen_tr: set[str] = set()
    try:
        for t in ti.trackers():
            u = getattr(t, "url", "")
            if u and u not in seen_tr:
                merged_tr.append(u)
                seen_tr.add(u)
    except Exception:
        pass
    for tr in trackers:
        if tr and tr not in seen_tr:
            merged_tr.append(tr)
            seen_tr.add(tr)
    params.trackers = merged_tr

    handle = ses.add_torrent(params)

    # Also explicitly register trackers on handle and force immediate announce + DHT announce
    for tr in merged_tr:
        try:
            handle.add_tracker({"url": tr, "tier": 0})
        except Exception:
            pass
    try:
        handle.force_reannounce()
        handle.force_dht_announce()
    except Exception:
        pass

    # Apply selective file priorities (1-based indices from UI)
    if selected_indices:
        sel_set = {int(i) - 1 for i in selected_indices}
        priorities = [4 if i in sel_set else 0 for i in range(ti.num_files())]
        handle.prioritize_files(priorities)

    handle.set_max_connections(400)
    handle.set_max_uploads(32)

    sys.stdout.write(f"[OmniDL-BT] 已挂载 {len(merged_tr)} 个 Tracker，磁盘写入缓存 {cache_mb} MB，已开启 PE/RC4 加密，正在高速连接做种节点...\n")
    sys.stdout.write(f"OMNIDL_BT_STARTED|{ti.name()}|{ti.num_files()}\n")
    sys.stdout.flush()

    last_diag = time.monotonic() - 10.0
    while not STOP_REQUESTED:
        st = handle.status()
        wanted = st.total_wanted or ti.total_size()
        done = st.total_wanted_done
        pct = min(99, int((done / wanted) * 100)) if wanted > 0 else 0
        speed = int(st.download_rate)
        peers = int(st.num_peers)
        seeds = int(st.num_seeds)

        sys.stdout.write(f"OMNIDL_BT_PROG|{done}|{wanted}|{pct}|{speed}|{peers}|{seeds}\n")
        now_t = time.monotonic()
        if now_t - last_diag >= 15.0:
            last_diag = now_t
            try:
                tr_list = handle.trackers()
                working_tr = sum(
                    1
                    for t in tr_list
                    if any(getattr(ep, "last_error", None) and ep.last_error.value() == 0 for ep in getattr(t, "endpoints", []))
                    or getattr(t, "verified", False)
                )
            except Exception:
                working_tr = 0
            try:
                dht_nodes = int(ses.status().dht_nodes)
            except Exception:
                dht_nodes = 0
            list_peers = int(getattr(st, "list_peers", 0) or 0)
            list_seeds = int(getattr(st, "list_seeds", 0) or 0)
            sys.stdout.write(
                f"[OmniDL-BT 诊断] 已连节点: {peers} (做种: {seeds}) | 候选池: {list_peers} (做种池: {list_seeds}) | 可用 Tracker: {working_tr}/{len(merged_tr)} | DHT 节点: {dht_nodes}\n"
            )
        sys.stdout.flush()

        if st.is_seeding or (wanted > 0 and done >= wanted and st.state in (4, 5)):
            sys.stdout.write(f"OMNIDL_BT_PROG|{wanted}|{wanted}|100|0|{peers}|{seeds}\n")
            sys.stdout.write("OMNIDL_BT_DONE\n")
            sys.stdout.flush()
            break

        if st.errc and st.errc.value() != 0:
            sys.stderr.write(f"[OmniDL-BT] 内核错误: {st.errc.message()}\n")
            sys.stderr.flush()
            _save_dht_state(ses, dht_state)
            return 3

        time.sleep(0.5)

    _save_dht_state(ses, dht_state)
    return 0 if not STOP_REQUESTED else 1


def main() -> int:
    if len(sys.argv) < 3:
        sys.stderr.write("Usage: omnidl_bt.py <metadata|download> <json_config>\n")
        return 1
    mode = sys.argv[1]
    cfg = json.loads(sys.argv[2])
    if mode == "metadata":
        return _run_metadata(cfg)
    if mode == "download":
        return _run_download(cfg)
    sys.stderr.write(f"Unknown mode: {mode}\n")
    return 1


if __name__ == "__main__":
    sys.exit(main())
