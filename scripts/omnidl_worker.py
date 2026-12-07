import concurrent.futures
import io
import json
import os
import queue
import re
import socket
import sys
import threading
import time
import urllib.request

# Force UTF-8 across stdout/stderr on Windows so Chinese/CJK titles never garble
for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

os.environ["PYTHONUTF8"] = "1"
os.environ["PYTHONIOENCODING"] = "utf-8"

# Pre-import heavy modules while idle in the warm pool (eliminates 2-3s cold start!)
HAS_GALLERY_DL = False
HAS_YT_DLP = False

try:
    import gallery_dl  # noqa: F401
    import gallery_dl.downloader.http  # noqa: F401
    import gallery_dl.output  # noqa: F401
    HAS_GALLERY_DL = True
except Exception:
    pass

try:
    import yt_dlp  # noqa: F401
    HAS_YT_DLP = True
except Exception:
    pass

sys.stdout.write(
    f"OMNIDL_WORKER_READY|{json.dumps({'gallery_dl': HAS_GALLERY_DL, 'yt_dlp': HAS_YT_DLP})}\n"
)
sys.stdout.flush()

# Block waiting for one JSON job command from OmniDL main process
raw_line = sys.stdin.readline()
if not raw_line:
    sys.exit(0)

# Replace stdin with a fresh empty stream so gallery-dl / yt-dlp never fail calling stdin.reconfigure()
sys.stdin = io.StringIO("")

job = json.loads(raw_line.strip())
engine = job.get("engine", "")
args = job.get("args", [])
env_patch = job.get("env", {})
max_threads = int(job.get("threads", 4) or 4)
max_threads = max(1, min(16, max_threads))

for k, v in env_patch.items():
    if v is None:
        os.environ.pop(k, None)
    else:
        os.environ[k] = str(v)


def _install_doh_fallback() -> None:
    """In direct mode, fall back to AliDNS / Cloudflare DoH if system getaddrinfo fails (Errno 11001)."""
    if os.environ.get("NO_PROXY") != "*":
        return

    orig_getaddrinfo = socket.getaddrinfo
    doh_cache: dict[str, str] = {}
    doh_lock = threading.Lock()

    def _query_doh_ip(hostname: str) -> str | None:
        endpoints = [
            f"https://223.5.5.5/resolve?name={hostname}&type=A",
            f"https://1.1.1.1/dns-query?name={hostname}&type=A",
        ]
        for ep in endpoints:
            try:
                req = urllib.request.Request(
                    ep,
                    headers={"Accept": "application/dns-json", "User-Agent": "OmniDL/0.08"},
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                    for ans in data.get("Answer") or []:
                        if ans.get("type") == 1 and ans.get("data"):
                            return str(ans["data"])
            except Exception:
                continue
        return None

    def patched_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
        try:
            return orig_getaddrinfo(host, port, family, type, proto, flags)
        except socket.gaierror:
            if not isinstance(host, str) or re.match(r"^\d+\.\d+\.\d+\.\d+$", host) or ":" in host:
                raise
            with doh_lock:
                cached = doh_cache.get(host)
            if not cached:
                cached = _query_doh_ip(host)
                if cached:
                    with doh_lock:
                        doh_cache[host] = cached
            if cached:
                return orig_getaddrinfo(cached, port, family, type, proto, flags)
            raise

    socket.getaddrinfo = patched_getaddrinfo


def _format_mb(num_bytes: float) -> str:
    return f"{num_bytes / (1024 * 1024):.2f}MB"


def _is_one_time_token_url(url: str) -> bool:
    low = url.lower()
    return (
        "download_token=" in low
        or "cyberfile." in low
        or "one_time" in low
        or "onetime" in low
    )


def _install_multithread_http_hook(threads: int) -> None:
    """Hook gallery-dl's HttpDownloader to use IDM-style multi-thread HTTP Range
    downloading for large files (>= 4 MB) while protecting single-use token URLs
    and emitting real-time diagnostic logs & smoothed speeds."""
    if threads <= 1:
        return

    http_cls = gallery_dl.downloader.http.HttpDownloader
    orig_download = http_cls.download
    min_size_bytes = 4 * 1024 * 1024  # 4 MB threshold

    def multithread_download(self, url, pathfmt):
        if not isinstance(url, str) or not url.startswith(("http://", "https://")):
            return orig_download(self, url, pathfmt)

        # Protect single-use download tokens (e.g., CyberFile download_token=...) from being consumed by probe!
        if _is_one_time_token_url(url):
            sys.stdout.write("[OmniDL-HTTP] 检测到一次性直链令牌，直接单流下载\n")
            sys.stdout.flush()
            return orig_download(self, url, pathfmt)

        # If target file already exists and is non-empty, let gallery-dl skip cleanly
        realpath = getattr(pathfmt, "realpath", "")
        if realpath and os.path.exists(realpath) and os.path.getsize(realpath) > 0:
            return orig_download(self, url, pathfmt)

        kwdict = getattr(pathfmt, "kwdict", {}) or {}
        req_headers = {}
        extra_hdrs = kwdict.get("_http_headers")
        if isinstance(extra_hdrs, dict):
            req_headers.update(extra_hdrs)

        proxies = getattr(self, "proxies", None) or getattr(self.session, "proxies", None)

        # 1. Probe Range support & exact Content-Length with a 1-byte Range request
        probe_headers = dict(req_headers)
        probe_headers["Range"] = "bytes=0-0"
        total_size = 0
        final_url = url
        try:
            probe_resp = self.session.get(
                url,
                headers=probe_headers,
                proxies=proxies,
                stream=True,
                timeout=12,
                allow_redirects=True,
            )
        except Exception as exc:
            sys.stdout.write(f"[OmniDL-HTTP] 探测失败({exc.__class__.__name__})，回退原生单流\n")
            sys.stdout.flush()
            return orig_download(self, url, pathfmt)

        try:
            # If server ignored Range and started sending 200 OK full body, stream it directly
            # instead of closing & re-requesting (protects any unknown single-use token host!)
            if probe_resp.status_code == 200:
                try:
                    pathfmt.build_path()
                    realpath = pathfmt.realpath
                    parent_dir = os.path.dirname(realpath)
                    if parent_dir:
                        os.makedirs(parent_dir, exist_ok=True)
                    tot_200 = int(probe_resp.headers.get("Content-Length", "0") or 0)
                    part_200 = realpath + ".omnidl.part"
                    sys.stdout.write(
                        f"[OmniDL-HTTP] 服务器返回 200 单流直下: {os.path.basename(realpath)}\n"
                    )
                    sys.stdout.flush()
                    dl_bytes = 0
                    last_t = time.monotonic()
                    last_b = 0
                    with open(part_200, "wb") as f200:
                        for chunk in probe_resp.iter_content(chunk_size=131072):
                            if not chunk:
                                continue
                            f200.write(chunk)
                            dl_bytes += len(chunk)
                            now = time.monotonic()
                            if now - last_t >= 0.5:
                                spd = max(0.0, (dl_bytes - last_b) / max(0.1, now - last_t))
                                if tot_200 > 0:
                                    sys.stdout.write(
                                        f"{_format_mb(dl_bytes)} / {_format_mb(tot_200)} ({_format_mb(spd)}/s)\n"
                                    )
                                    sys.stdout.flush()
                                last_t = now
                                last_b = dl_bytes
                    os.replace(part_200, realpath)
                    sys.stdout.write(f"{realpath}\n")
                    sys.stdout.flush()
                    return True
                except Exception:
                    return orig_download(self, url, pathfmt)

            if probe_resp.status_code != 206:
                sys.stdout.write(
                    f"[OmniDL-HTTP] 探测状态 HTTP {probe_resp.status_code}，回退原生单流\n"
                )
                sys.stdout.flush()
                return orig_download(self, url, pathfmt)

            content_range = probe_resp.headers.get("Content-Range", "")
            m = re.search(r"/(\d+)$", content_range)
            if not m:
                return orig_download(self, url, pathfmt)
            total_size = int(m.group(1))
            final_url = probe_resp.url or url
        finally:
            try:
                probe_resp.close()
            except Exception:
                pass

        if total_size < min_size_bytes:
            return orig_download(self, url, pathfmt)

        try:
            pathfmt.build_path()
            realpath = pathfmt.realpath
        except Exception:
            if not realpath:
                return orig_download(self, url, pathfmt)

        if os.path.exists(realpath) and os.path.getsize(realpath) == total_size:
            sys.stdout.write(f"# {realpath}\n")
            sys.stdout.flush()
            return True

        parent_dir = os.path.dirname(realpath)
        if parent_dir:
            os.makedirs(parent_dir, exist_ok=True)

        part_path = realpath + ".omnidl.part"
        worker_count = min(threads, max(2, total_size // (2 * 1024 * 1024)))
        chunk_size = max(2 * 1024 * 1024, min(8 * 1024 * 1024, total_size // (worker_count * 3)))

        work_q: "queue.Queue[tuple[int, int, int]]" = queue.Queue()
        pos = 0
        while pos < total_size:
            end = min(total_size - 1, pos + chunk_size - 1)
            work_q.put((pos, end, 0))
            pos = end + 1

        try:
            with open(part_path, "wb") as f:
                f.truncate(total_size)
        except Exception:
            return orig_download(self, url, pathfmt)

        write_lock = threading.Lock()
        state_lock = threading.Lock()
        abort_event = threading.Event()
        stats = {"downloaded": 0, "failed": False, "active_workers": worker_count}

        sys.stdout.write(
            f"[OmniDL-MT] {os.path.basename(realpath)} ({_format_mb(total_size)}) -> {worker_count} 线程并发拉取\n"
        )
        sys.stdout.flush()

        fh = open(part_path, "r+b")

        def progress_reporter():
            last_bytes = 0
            last_t = time.monotonic()
            speed_window: list[float] = []
            while not abort_event.wait(0.5):
                now = time.monotonic()
                dt = max(0.1, now - last_t)
                cur = stats["downloaded"]
                inst_speed = max(0.0, (cur - last_bytes) / dt)
                speed_window.append(inst_speed)
                if len(speed_window) > 4:
                    speed_window.pop(0)
                smooth_speed = sum(speed_window) / len(speed_window)
                sys.stdout.write(
                    f"{_format_mb(cur)} / {_format_mb(total_size)} ({_format_mb(smooth_speed)}/s)\n"
                )
                sys.stdout.flush()
                last_bytes = cur
                last_t = now

        reporter_thread = threading.Thread(target=progress_reporter, daemon=True)
        reporter_thread.start()

        def worker_loop():
            while not abort_event.is_set():
                try:
                    start, end, attempt = work_q.get_nowait()
                except queue.Empty:
                    return

                cur = start
                try:
                    h = dict(req_headers)
                    h["Range"] = f"bytes={cur}-{end}"
                    with self.session.get(
                        final_url,
                        headers=h,
                        proxies=proxies,
                        stream=True,
                        timeout=25,
                        allow_redirects=True,
                    ) as resp:
                        if resp.status_code in (429, 503):
                            work_q.put((cur, end, attempt + 1))
                            with state_lock:
                                if stats["active_workers"] > 1:
                                    stats["active_workers"] -= 1
                                    return
                            time.sleep(1.5)
                            continue

                        if resp.status_code not in (200, 206):
                            raise RuntimeError(f"HTTP {resp.status_code}")

                        for data in resp.iter_content(chunk_size=131072):
                            if abort_event.is_set():
                                return
                            if not data:
                                continue
                            remaining = end - cur + 1
                            if len(data) > remaining:
                                data = data[:remaining]
                            with write_lock:
                                fh.seek(cur)
                                fh.write(data)
                            cur += len(data)
                            with state_lock:
                                stats["downloaded"] += len(data)
                            if cur > end:
                                break

                        if cur <= end:
                            raise RuntimeError("Incomplete range chunk")
                except Exception:
                    if cur <= end and attempt < 4:
                        work_q.put((cur, end, attempt + 1))
                        time.sleep(0.6)
                    else:
                        with state_lock:
                            stats["failed"] = True
                        abort_event.set()
                        return
                finally:
                    work_q.task_done()

        try:
            with concurrent.futures.ThreadPoolExecutor(max_workers=worker_count) as ex:
                futs = [ex.submit(worker_loop) for _ in range(worker_count)]
                for fut in futs:
                    fut.result()
        finally:
            abort_event.set()
            reporter_thread.join(timeout=1.0)
            try:
                fh.flush()
                fh.close()
            except Exception:
                pass

        if not stats["failed"] and stats["downloaded"] >= total_size:
            try:
                os.replace(part_path, realpath)
                sys.stdout.write(f"{realpath}\n")
                sys.stdout.flush()
                return True
            except Exception:
                pass

        try:
            if os.path.exists(part_path):
                os.remove(part_path)
        except Exception:
            pass
        return orig_download(self, url, pathfmt)

    http_cls.download = multithread_download


_install_doh_fallback()

def _run_pixeldrain_zip(args_list: list[str]) -> int:
    """High-speed streaming ZIP download + auto-extract for Pixeldrain /l/ albums (bypasses per-file hotlinking)."""
    import zipfile
    import requests

    if len(args_list) < 3:
        sys.stderr.write("[OmniDL-PDZIP] 参数不足\n")
        return 42

    zip_url = args_list[0]
    referer_url = args_list[1]
    output_dir = args_list[2]
    expected_total = int(args_list[3]) if len(args_list) > 3 and str(args_list[3]).isdigit() else 0
    proxy_url = args_list[4] if len(args_list) > 4 else ""

    os.makedirs(output_dir, exist_ok=True)
    zip_part = os.path.join(output_dir, ".omnidl-list.zip.part")

    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Referer": referer_url,
        "Accept": "*/*",
    }
    proxies = {"http": proxy_url, "https": proxy_url} if proxy_url else None

    try:
        sess = requests.Session()
        if os.environ.get("NO_PROXY") == "*" and not proxy_url:
            sess.trust_env = False
        resp = sess.get(zip_url, headers=headers, proxies=proxies, stream=True, timeout=20, allow_redirects=True)
        ctype = (resp.headers.get("Content-Type") or "").lower()
        if resp.status_code != 200 or ("json" in ctype) or ("text/html" in ctype):
            sys.stderr.write(f"[OmniDL-PDZIP] 整包接口返回 HTTP {resp.status_code} ({ctype})\n")
            sys.stderr.flush()
            resp.close()
            return 42

        hdr_len = int(resp.headers.get("Content-Length") or 0)
        tot_bytes = hdr_len if hdr_len > 0 else expected_total
        dl_bytes = 0
        last_t = time.monotonic()
        last_b = 0
        speed_hist: list[float] = []

        with open(zip_part, "wb") as fz:
            for chunk in resp.iter_content(chunk_size=262144):
                if not chunk:
                    continue
                fz.write(chunk)
                dl_bytes += len(chunk)
                now = time.monotonic()
                if now - last_t >= 0.4:
                    inst = max(0.0, (dl_bytes - last_b) / max(0.1, now - last_t))
                    speed_hist.append(inst)
                    if len(speed_hist) > 4:
                        speed_hist.pop(0)
                    avg_spd = int(sum(speed_hist) / len(speed_hist))
                    sys.stdout.write(f"OMNIDL_PDZIP|{dl_bytes}|{tot_bytes}|{avg_spd}\n")
                    sys.stdout.flush()
                    last_t = now
                    last_b = dl_bytes

        resp.close()
        sys.stdout.write(f"OMNIDL_PDZIP|{dl_bytes}|{max(tot_bytes, dl_bytes)}|0\n")
        sys.stdout.write("OMNIDL_PDZIP_EXTRACTING\n")
        sys.stdout.flush()

        extracted = 0
        out_abs = os.path.abspath(output_dir)
        with zipfile.ZipFile(zip_part, "r") as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                # Normalize & prevent ZipSlip path traversal
                rel_name = info.filename.replace("\\", "/").lstrip("/")
                parts = [p for p in rel_name.split("/") if p and p not in (".", "..")]
                if not parts:
                    continue
                dest = os.path.abspath(os.path.join(out_abs, *parts))
                if not (dest == out_abs or dest.startswith(out_abs + os.sep)):
                    continue
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with zf.open(info, "r") as src, open(dest, "wb") as dst:
                    while True:
                        buf = src.read(262144)
                        if not buf:
                            break
                        dst.write(buf)
                extracted += 1

        try:
            os.remove(zip_part)
        except Exception:
            pass

        sys.stdout.write(f"OMNIDL_PDZIP_DONE|{extracted}\n")
        sys.stdout.flush()
        return 0 if extracted > 0 else 42
    except Exception as exc:
        sys.stderr.write(f"[OmniDL-PDZIP] 整包拉取异常: {exc}\n")
        sys.stderr.flush()
        try:
            if os.path.exists(zip_part):
                os.remove(zip_part)
        except Exception:
            pass
        return 42


if engine == "pixeldrain-zip":
    _install_doh_fallback()
    sys.exit(_run_pixeldrain_zip(args))

if engine == "gallery-dl":
    try:
        gallery_dl.output.configure_standard_streams = lambda: None
    except Exception:
        pass
    _install_multithread_http_hook(max_threads)
    sys.argv = ["gallery-dl", *args]
    try:
        rc = gallery_dl.main()
        sys.exit(int(rc) if isinstance(rc, int) else 0)
    except SystemExit as e:
        sys.exit(e.code if isinstance(e.code, int) else 0)
elif engine == "yt-dlp":
    sys.argv = ["yt-dlp", *args]
    try:
        yt_dlp.main(args)
        sys.exit(0)
    except SystemExit as e:
        sys.exit(e.code if isinstance(e.code, int) else 0)
else:
    sys.stderr.write(f"Unknown engine: {engine}\n")
    sys.exit(2)
