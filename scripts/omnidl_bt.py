import json
import os
import signal
import sys
import time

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


def _create_session(dht_state_path: str, speed_limit_kbps: int = 0) -> "lt.session":
    settings = {
        "user_agent": "qBittorrent/4.6.5",
        "peer_fingerprint": "-qB4650-",
        "listen_interfaces": "0.0.0.0:51413,[::]:51413",
        "enable_dht": True,
        "enable_lsd": True,
        "enable_upnp": True,
        "enable_natpmp": True,
        "enable_incoming_utp": True,
        "enable_outgoing_utp": True,
        "enable_incoming_tcp": True,
        "enable_outgoing_tcp": True,
        "announce_to_all_trackers": True,
        "announce_to_all_tiers": True,
        "connections_limit": 240,
        "active_downloads": 8,
        "active_limit": 16,
        # Cap upload moderately so domestic broadband ACK packets don't choke download speed
        "upload_rate_limit": 256 * 1024,
        "download_rate_limit": int(speed_limit_kbps * 1024) if speed_limit_kbps > 0 else 0,
        "dht_bootstrap_nodes": (
            "router.bittorrent.com:6881,"
            "router.utorrent.com:6881,"
            "dht.transmissionbt.com:6881,"
            "dht.aelitis.com:6881"
        ),
    }

    ses = lt.session(settings)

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
    ses = _create_session(dht_state, 0)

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
    speed_limit_kbps = int(cfg.get("speedLimitKBps", 0) or 0)

    os.makedirs(output_dir, exist_ok=True)
    ses = _create_session(dht_state, speed_limit_kbps)

    ti = lt.torrent_info(torrent_path)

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

    # Add fresh trackers
    existing_tr = {t.url for t in ti.trackers()}
    for tr in trackers:
        if tr and tr not in existing_tr:
            params.trackers.append(tr)
            existing_tr.add(tr)

    handle = ses.add_torrent(params)

    # Apply selective file priorities (1-based indices from UI)
    if selected_indices:
        sel_set = {int(i) - 1 for i in selected_indices}
        priorities = [4 if i in sel_set else 0 for i in range(ti.num_files())]
        handle.prioritize_files(priorities)

    handle.set_max_connections(160)
    handle.set_max_uploads(16)

    sys.stdout.write(f"OMNIDL_BT_STARTED|{ti.name()}|{ti.num_files()}\n")
    sys.stdout.flush()

    while not STOP_REQUESTED:
        st = handle.status()
        wanted = st.total_wanted or ti.total_size()
        done = st.total_wanted_done
        pct = min(99, int((done / wanted) * 100)) if wanted > 0 else 0
        speed = int(st.download_rate)
        peers = int(st.num_peers)
        seeds = int(st.num_seeds)

        sys.stdout.write(f"OMNIDL_BT_PROG|{done}|{wanted}|{pct}|{speed}|{peers}|{seeds}\n")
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
