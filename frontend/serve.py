#!/usr/bin/env python3
# ruff: noqa: T201
"""Serve the RoadEye frontend locally, including the lightweight agent API.

Usage:
    python serve.py                 # open http://127.0.0.1:8000 in the browser
    python serve.py --port 8010     # pick a different starting port
    python serve.py --no-browser    # do not open a browser
"""
from __future__ import annotations

import argparse
import json
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
AGENT_LOCK = threading.Lock()


def _read_agent_config():
    from road_damage.agent.config import AgentConfig

    return AgentConfig()


def _check_ollama(cfg) -> tuple[bool, bool, str | None]:
    url = cfg.base_url.rstrip("/") + "/models"
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=3) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError) as exc:
        return False, False, f"Ollama 不可访问：{exc}"
    model_ids = {
        str(item.get("id", ""))
        for item in payload.get("data", [])
        if isinstance(item, dict)
    }
    return True, cfg.model in model_ids, None


class FrontendHandler(SimpleHTTPRequestHandler):
    extensions_map = {  # noqa: RUF012
        **SimpleHTTPRequestHandler.extensions_map,
        ".mjs": "text/javascript",
        ".js": "text/javascript",
        ".wasm": "application/wasm",
        ".onnx": "application/octet-stream",
        ".json": "application/json",
        ".svg": "image/svg+xml",
    }

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _handle_health(self) -> None:
        try:
            cfg = _read_agent_config()
        except Exception as exc:
            self._send_json(
                200,
                {
                    "ok": False,
                    "agent": False,
                    "ollama": False,
                    "error": f"agent 依赖不可用：{exc}",
                },
            )
            return

        ollama_ok, model_found, ollama_error = _check_ollama(cfg)
        self._send_json(
            200,
            {
                "ok": ollama_ok and model_found,
                "agent": True,
                "ollama": ollama_ok,
                "model_found": model_found,
                "model": cfg.model,
                "base_url": cfg.base_url,
                "error": ollama_error
                or (None if model_found else f"Ollama 中未找到模型：{cfg.model}"),
            },
        )

    def _handle_chat(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > 200_000:
            self._send_json(400, {"ok": False, "error": "请求体为空或过大"})
            return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(400, {"ok": False, "error": "请求 JSON 无法解析"})
            return

        message = str(payload.get("message", "")).strip()
        context = str(payload.get("context", "")).strip()
        if not message:
            self._send_json(400, {"ok": False, "error": "请输入问题"})
            return
        if len(message) > 4000:
            self._send_json(400, {"ok": False, "error": "问题过长，请控制在 4000 字以内"})
            return
        context = context[:12000]

        try:
            from road_damage.agent import AgentConfig, run_agent

            started = time.perf_counter()
            with AGENT_LOCK:
                result = run_agent(message, AgentConfig(), context=context or None)
            elapsed_ms = round((time.perf_counter() - started) * 1000)
            self._send_json(
                200,
                {
                    "ok": True,
                    "answer": result.answer,
                    "steps": result.steps,
                    "tool_trace": result.tool_trace,
                    "elapsed_ms": elapsed_ms,
                },
            )
        except Exception as exc:
            traceback.print_exc()
            self._send_json(500, {"ok": False, "error": f"agent 调用失败：{exc}"})

    def do_GET(self) -> None:
        if self.path.split("?", 1)[0] == "/api/agent/health":
            self._handle_health()
            return
        super().do_GET()

    def do_POST(self) -> None:
        if self.path.split("?", 1)[0] == "/api/agent/chat":
            self._handle_chat()
            return
        self._send_json(404, {"ok": False, "error": "接口不存在"})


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
    print("AI 助手: 需要本机 Ollama 已运行；页面顶部会显示连接状态。")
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
