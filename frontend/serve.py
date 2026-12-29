#!/usr/bin/env python3
"""Serve the RoadEye frontend locally.

Usage:
    python serve.py                 # open http://127.0.0.1:8000 in the browser
    python serve.py --port 8010     # pick a different starting port
    python serve.py --no-browser    # do not open a browser
"""
from __future__ import annotations

import argparse
import sys
import threading
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent


class FrontendHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".mjs": "text/javascript",
        ".js": "text/javascript",
        ".wasm": "application/wasm",
        ".onnx": "application/octet-stream",
        ".json": "application/json",
        ".svg": "image/svg+xml",
    }

    def end_headers(self) -> None:  # noqa: ANN201
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def find_server(start_port: int) -> tuple[ThreadingHTTPServer, int]:
    handler = partial(FrontendHandler, directory=str(HERE))
    for offset in range(20):
        port = start_port + offset
        try:
            server = ThreadingHTTPServer(("127.0.0.1", port), handler)
            return server, port
        except OSError:
            continue
    raise OSError("No free port found in 8000-8019")


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve the RoadEye frontend locally.")
    parser.add_argument("--port", type=int, default=8000, help="starting port (default: 8000)")
    parser.add_argument("--no-browser", action="store_true", help="do not open a browser")
    args = parser.parse_args()

    server, port = find_server(args.port)
    url = f"http://127.0.0.1:{port}/"
    print("路眸 RoadEye 前端已启动")
    print(f"访问地址: {url}")
    print("提示: 推理模型较大，首次打开需等待模型加载完成。按 Ctrl+C 停止服务。")
    sys.stdout.flush()

    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n正在停止服务...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
