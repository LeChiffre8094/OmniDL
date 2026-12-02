import concurrent.futures
import io
import json
import os
import queue
import re
import sys
import threading
import time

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


def _format_mb(num_bytes: float) -> str:
    return f"{num_bytes / (1024 * 1024):.2f}MB"


def _install_multithread_http_hook(threads: int) -> None:
    """Hook gallery-dl's HttpDownloader to use IDM-style multi-thread HTTP Range
    downloading for large files (>= 4 MB) when the server supports Accept-Ranges,
    preserving 100% of gallery-dl's session cookies, headers, and archive tracking."""
    if threads <= 1:
        return

    http_cls = gallery_dl.downloader.http.HttpDownloader
    orig_download = http_cls.download
    min_size_bytes = 4 * 1024 * 1024  # 4 MB threshold

    def multithread_download(self, url, pathfmt):
        if not isinstance(url, str) or not url.startswith(("http://", "https://")):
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

        # 1. Probe Range support & exact Content-Length with a 1-byte Range request
        probe_headers = dict(req_headers)
        probe_headers["Range"] = "bytes=0-0"
        total_size = 0
        final_url = url
        try:
            with self.session.get(
                url,
                headers=probe_headers,
                stream=True,
                timeout=15,
                allow_redirects=True,
            ) as probe_resp:
                if probe_resp.status_code != 206:
                    return orig_download(self, url, pathfmt)
                content_range = probe_resp.headers.get("Content-Range", "")
                m = re.search(r"/(\d+)$", content_range)
                if not m:
                    return orig_download(self, url, pathfmt)
                total_size = int(m.group(1))
                final_url = probe_resp.url or url
        except Exception:
            return orig_download(self, url, pathfmt)

        if total_size < min_size_bytes:
            return orig_download(self, url, pathfmt)

        # Ensure directory & pathfmt target exist
        try:
            pathfmt.build_path()
            realpath = pathfmt.realpath
        except Exception:
            if not realpath:
                return orig_download(self, url, pathfmt)

        # Double-check existing complete file after build_path()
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
            while not abort_event.wait(0.5):
                now = time.monotonic()
                dt = max(0.1, now - last_t)
                cur = stats["downloaded"]
                speed = max(0.0, (cur - last_bytes) / dt)
                sys.stdout.write(
                    f"{_format_mb(cur)} / {_format_mb(total_size)} ({_format_mb(speed)}/s)\n"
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
                        stream=True,
                        timeout=30,
                        allow_redirects=True,
                    ) as resp:
                        if resp.status_code in (429, 503):
                            # Server hit per-IP connection cap (like Bunkr's 4-thread cap):
                            # requeue chunk and gracefully retire this extra thread if others are alive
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

        # Clean up incomplete .omnidl.part and fall back seamlessly to gallery-dl native downloader
        try:
            if os.path.exists(part_path):
                os.remove(part_path)
        except Exception:
            pass
        return orig_download(self, url, pathfmt)

    http_cls.download = multithread_download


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
