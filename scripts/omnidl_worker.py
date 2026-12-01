import io
import json
import os
import sys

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

for k, v in env_patch.items():
    if v is None:
        os.environ.pop(k, None)
    else:
        os.environ[k] = str(v)

if engine == "gallery-dl":
    # stdout/stderr are already UTF-8 configured above; skip gallery-dl's redundant stream.reconfigure()
    try:
        gallery_dl.output.configure_standard_streams = lambda: None
    except Exception:
        pass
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
