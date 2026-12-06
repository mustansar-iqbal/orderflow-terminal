"""Static, loopback-only server for the offline dashboard (port 8765 by default; refuses 8010 / 8100). Serves ai/demo/web and nothing else."""
import functools
import http.server
import socket
import sys
from pathlib import Path

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
if PORT in (8010, 8100):
    sys.exit("refusing to use a port reserved by the trading terminal / AI service")
with socket.socket() as s:
    if s.connect_ex(("127.0.0.1", PORT)) == 0:
        sys.exit(f"port {PORT} is already in use")


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):  # keep the console clean
        pass


http.server.ThreadingHTTPServer(("127.0.0.1", PORT), functools.partial(Quiet, directory=str(Path(__file__).parent / "web"))).serve_forever()
