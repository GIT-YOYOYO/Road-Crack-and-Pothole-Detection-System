#!/usr/bin/env python3
# ruff: noqa: T201
"""Serve the RoadEye frontend locally, including agent, report and video APIs.

Usage:
    python serve.py                 # open http://127.0.0.1:8000 in the browser
    python serve.py --port 8010     # pick a different starting port
    python serve.py --no-browser    # do not open a browser
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import threading
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
AGENT_LOCK = threading.Lock()
MAX_JSON_BYTES = 80 * 1024 * 1024
MAX_VIDEO_BYTES = 300 * 1024 * 1024
REPORT_ROUTE = re.compile(r"^/api/reports/(RD-\d{8}-\d{4})(?:/(thumb|download|video))?$")
VIDEO_ROUTE = re.compile(r"^/api/video/jobs/(vid-[a-f0-9]{10})(?:/(video|trajectory\.png|frames/(key-\d{2}\.jpg)))?$")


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


def _feature_health() -> dict:
    import importlib.util

    def has(name: str) -> bool:
        return importlib.util.find_spec(name) is not None

    reports_ok = all(has(name) for name in ("reportlab", "docx", "openpyxl", "PIL"))
    video_ok = all(has(name) for name in ("cv2", "ultralytics", "onnxruntime", "lap", "numpy"))
    return {
        "reports": {"ok": reports_ok, "label": "报告导出"},
        "video": {
            "ok": video_ok,
            "label": "视频追踪",
            "trackers": ["ByteTrack", "BoT-SORT"] if video_ok else [],
        },
    }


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

    def _read_body(self, limit: int) -> bytes:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0:
            raise ValueError("请求体为空")
        if length > limit:
            raise ValueError(f"请求体超过限制（{limit // (1024 * 1024)} MB）")
        return self.rfile.read(length)

    def _send_file(
        self,
        path: Path,
        content_type: str,
        download_name: str | None = None,
        *,
        range_support: bool = False,
    ) -> None:
        if not path.exists() or not path.is_file():
            self._send_json(404, {"ok": False, "error": "文件不存在"})
            return
        size = path.stat().st_size
        start, end = 0, size - 1
        status = 200
        range_header = self.headers.get("Range") if range_support else None
        if range_header and size > 0:
            match = re.match(r"bytes=(\d*)-(\d*)$", range_header.strip())
            if match:
                raw_start, raw_end = match.group(1), match.group(2)
                if raw_start:
                    start = int(raw_start)
                    end = int(raw_end) if raw_end else size - 1
                elif raw_end:
                    start = max(0, size - int(raw_end))
                if start >= size or start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                end = min(end, size - 1)
                status = 206
        length = max(0, end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes" if range_support else "none")
        if download_name:
            safe_name = re.sub(r'[^A-Za-z0-9._-]', "_", download_name)
            self.send_header("Content-Disposition", f'attachment; filename="{safe_name}"')
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        try:
            with path.open("rb") as handle:
                handle.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = handle.read(min(256 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # ------------------------------------------------------------------
    # agent
    # ------------------------------------------------------------------

    def _handle_health(self) -> None:
        try:
            cfg = _read_agent_config()
        except Exception as exc:
            self._send_json(
                200,
                {"ok": False, "agent": False, "ollama": False, "error": f"agent 依赖不可用：{exc}"},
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
                "error": ollama_error or (None if model_found else f"Ollama 中未找到模型：{cfg.model}"),
            },
        )

    def _handle_chat(self) -> None:
        try:
            payload = json.loads(self._read_body(200_000).decode("utf-8"))
        except ValueError as exc:
            self._send_json(400, {"ok": False, "error": str(exc)})
            return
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

    # ------------------------------------------------------------------
    # reports
    # ------------------------------------------------------------------

    def _handle_report_list(self) -> None:
        try:
            from road_damage.reporting.store import list_reports

            self._send_json(200, {"ok": True, "reports": list_reports()})
        except Exception as exc:
            traceback.print_exc()
            self._send_json(500, {"ok": False, "error": f"读取报告失败：{exc}"})

    def _handle_report_get(self, report_id: str) -> None:
        from road_damage.reporting.store import get_report

        report = get_report(report_id)
        if report is None:
            self._send_json(404, {"ok": False, "error": "报告不存在"})
            return
        self._send_json(200, {"ok": True, "report": report})

    def _handle_report_create(self) -> None:
        try:
            payload = json.loads(self._read_body(MAX_JSON_BYTES).decode("utf-8"))
        except ValueError as exc:
            self._send_json(400, {"ok": False, "error": str(exc)})
            return
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(400, {"ok": False, "error": "请求 JSON 无法解析"})
            return
        if not isinstance(payload, dict):
            self._send_json(400, {"ok": False, "error": "报告请求格式错误"})
            return

        try:
            from road_damage.reporting.store import create_report
            from road_damage.video_tracking import build_report_payload, get_job_video_path

            video_source = None
            job_id = payload.get("jobId")
            if job_id:
                video_source = get_job_video_path(str(job_id))
                payload = build_report_payload(str(job_id))
            meta = create_report(payload, video_source=video_source)
            self._send_json(201, {"ok": True, "report": meta})
        except ValueError as exc:
            self._send_json(400, {"ok": False, "error": str(exc)})
        except Exception as exc:
            traceback.print_exc()
            self._send_json(500, {"ok": False, "error": f"生成报告失败：{exc}"})

    def _handle_report_download(self, report_id: str, query: dict[str, list[str]]) -> None:
        from road_damage.reporting.store import CONTENT_TYPES, report_file_path

        fmt = (query.get("format") or ["pdf"])[0]
        path = report_file_path(report_id, fmt)
        if path is None:
            self._send_json(404, {"ok": False, "error": "报告文件不存在或格式不支持"})
            return
        self._send_file(
            path,
            CONTENT_TYPES.get(fmt, "application/octet-stream"),
            download_name=f"{report_id}-report.{fmt}",
        )

    # ------------------------------------------------------------------
    # video
    # ------------------------------------------------------------------

    def _handle_video_create(self) -> None:
        try:
            body = self._read_body(MAX_VIDEO_BYTES)
        except ValueError as exc:
            self._send_json(400, {"ok": False, "error": str(exc)})
            return
        filename = urllib.parse.unquote(self.headers.get("X-Filename", "inspection-video.mp4"))
        try:
            conf = float(self.headers.get("X-Conf", "0.25"))
            iou = float(self.headers.get("X-Iou", "0.45"))
        except ValueError:
            self._send_json(400, {"ok": False, "error": "检测参数格式错误"})
            return
        tracker = str(self.headers.get("X-Tracker", "bytetrack")).lower()
        try:
            from road_damage.video_tracking import create_job

            job = create_job(body, filename, conf=conf, iou=iou, tracker=tracker)
            self._send_json(202, {"ok": True, "job": job})
        except ValueError as exc:
            self._send_json(400, {"ok": False, "error": str(exc)})
        except Exception as exc:
            traceback.print_exc()
            self._send_json(500, {"ok": False, "error": f"创建视频任务失败：{exc}"})

    # ------------------------------------------------------------------
    # HTTP
    # ------------------------------------------------------------------

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        if path == "/api/agent/health":
            self._handle_health()
            return
        if path == "/api/health":
            self._send_json(200, {"ok": True, **(_feature_health())})
            return
        if path == "/api/reports":
            self._handle_report_list()
            return
        report_match = REPORT_ROUTE.match(path)
        if report_match:
            report_id, action = report_match.group(1), report_match.group(2)
            if action is None:
                self._handle_report_get(report_id)
                return
            if action == "download":
                self._handle_report_download(report_id, query)
                return
            if action == "thumb":
                from road_damage.reporting.store import report_thumbnail_path

                thumb = report_thumbnail_path(report_id)
                if thumb is None:
                    self._send_json(404, {"ok": False, "error": "缩略图不存在"})
                    return
                self._send_file(thumb, "image/jpeg")
                return
            if action == "video":
                from road_damage.reporting.store import report_video_path

                video = report_video_path(report_id)
                if video is None:
                    self._send_json(404, {"ok": False, "error": "该报告没有视频附件"})
                    return
                mime = "video/webm" if video.suffix.lower() == ".webm" else "video/mp4"
                self._send_file(video, mime, range_support=True)
                return

        video_match = VIDEO_ROUTE.match(path)
        if video_match:
            job_id, action = video_match.group(1), video_match.group(2)
            from road_damage.video_tracking import get_job, get_job_file, get_job_video_path

            if action is None:
                job = get_job(job_id)
                if job is None:
                    self._send_json(404, {"ok": False, "error": "视频任务不存在"})
                    return
                self._send_json(200, {"ok": True, "job": job})
                return
            if action == "video":
                video = get_job_video_path(job_id)
                if video is None:
                    self._send_json(404, {"ok": False, "error": "标注视频尚未生成"})
                    return
                mime = "video/webm" if video.suffix.lower() == ".webm" else "video/mp4"
                self._send_file(video, mime, range_support=True)
                return
            if action == "trajectory.png":
                file_path = get_job_file(job_id, "trajectory.png")
                if file_path is None:
                    self._send_json(404, {"ok": False, "error": "轨迹图不存在"})
                    return
                self._send_file(file_path, "image/png")
                return
            if action.startswith("frames/"):
                file_path = get_job_file(job_id, action.split("/", 1)[1])
                if file_path is None:
                    self._send_json(404, {"ok": False, "error": "关键帧不存在"})
                    return
                self._send_file(file_path, "image/jpeg")
                return
        super().do_GET()

    def do_POST(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/agent/chat":
            self._handle_chat()
            return
        if path == "/api/reports":
            self._handle_report_create()
            return
        if path == "/api/video/jobs":
            self._handle_video_create()
            return
        self._send_json(404, {"ok": False, "error": "接口不存在"})

    def do_DELETE(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        report_match = re.match(r"^/api/reports/(RD-\d{8}-\d{4})$", path)
        if report_match:
            from road_damage.reporting.store import delete_report

            if not delete_report(report_match.group(1)):
                self._send_json(404, {"ok": False, "error": "报告不存在"})
                return
            self._send_json(200, {"ok": True})
            return
        video_match = re.match(r"^/api/video/jobs/(vid-[a-f0-9]{10})$", path)
        if video_match:
            from road_damage.video_tracking import delete_job

            if not delete_job(video_match.group(1)):
                self._send_json(404, {"ok": False, "error": "视频任务不存在"})
                return
            self._send_json(200, {"ok": True})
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
    print("视频追踪: 使用 Ultralytics ByteTrack/BoT-SORT，任务与报告保存在 reports/。")
    print("报告导出: 支持 PDF / Word / Excel / Markdown，自动编号。")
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
