"""视频检测与追踪服务。

使用 Ultralytics 原生 ByteTrack / BoT-SORT 对上传视频或摄像头录制片段逐帧检测，
输出带 Track ID 与运动轨迹的标注视频、关键帧、轨迹统计与结构化结果。
"""
from __future__ import annotations

import base64
import contextlib
import itertools
import json
import os
import re
import threading
import time
import traceback
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
REPORTS_DIR = ROOT / "reports"
JOBS_DIR = REPORTS_DIR / ".video_jobs"
MODEL_PATH = ROOT / "frontend" / "assets" / "model" / "road-damage-yolov8n.onnx"
JOB_ID_RE = re.compile(r"^vid-[a-f0-9]{10}$")
ALLOWED_EXTENSIONS = {".mp4", ".webm", ".mov", ".m4v", ".avi", ".mkv"}
MAX_JOB_FILES = {"video", "trajectory.png", "trajectory.svg"}
TRACKER_LABELS = {"bytetrack": "ByteTrack", "botsort": "BoT-SORT"}

os.environ.setdefault("YOLO_AUTOINSTALL", "false")

CLASSES = [
    {
        "id": 0,
        "code": "D00",
        "zh": "纵向裂缝",
        "color": "#b45309",
        "severity": "中",
        "advice": "建议进行灌缝封闭处理，防止雨水渗入基层。",
    },
    {
        "id": 1,
        "code": "D10",
        "zh": "横向裂缝",
        "color": "#0369a1",
        "severity": "中",
        "advice": "建议跟踪裂缝宽度变化，必要时开槽灌缝。",
    },
    {
        "id": 2,
        "code": "D20",
        "zh": "龟裂",
        "color": "#6d28d9",
        "severity": "中高",
        "advice": "建议尽快进行局部铣刨重铺或基层处理。",
    },
    {
        "id": 3,
        "code": "D40",
        "zh": "坑槽",
        "color": "#b91c1c",
        "severity": "高",
        "advice": "建议优先安排热补或冷补作业，避免病害继续扩展。",
    },
    {
        "id": 4,
        "code": "Repair",
        "zh": "路面修补",
        "color": "#4d7c0f",
        "severity": "低",
        "advice": "建议核对修补范围和边缘密实度，并观察是否再次开裂。",
    },
]
CLASS_BY_ID = {item["id"]: item for item in CLASSES}
CLASS_BY_CODE = {item["code"]: item for item in CLASSES}
# RGB -> BGR for OpenCV drawing
BGR_COLORS = {
    0: (9, 83, 180),
    1: (161, 105, 3),
    2: (217, 40, 109),
    3: (28, 28, 185),
    4: (15, 124, 77),
}

MODEL_INFO = {
    "name": "YOLOv8n",
    "version": "五类模型 · v2.0",
    "input": "512 × 512",
    "format": "ONNX (opset 12)",
    "provider": "Ultralytics + ONNX Runtime (服务端视频追踪)",
    "dataset": "RDD2022 China_MotorBike",
    "mAP50": 88.07,
    "mAP50_95": 58.38,
    "precision": 88.0,
    "recall": 83.09,
    "appVersion": "RoadEye v2.0",
}

_JOBS: dict[str, dict[str, Any]] = {}
_JOBS_LOCK = threading.Lock()


def _now() -> datetime:
    return datetime.now().astimezone()


def _job_dir(job_id: str) -> Path:
    return JOBS_DIR / job_id


def _valid_job_id(job_id: str) -> bool:
    return bool(JOB_ID_RE.match(job_id or ""))


def _data_url(path: Path, mime: str = "image/jpeg") -> str | None:
    if not path.exists():
        return None
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def _load_persisted_job(job_id: str) -> dict[str, Any] | None:
    if not _valid_job_id(job_id):
        return None
    directory = _job_dir(job_id)
    job_file = directory / "job.json"
    if not job_file.exists():
        return None
    try:
        job = json.loads(job_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    result_file = directory / "result.json"
    if job.get("status") == "done" and result_file.exists():
        with contextlib.suppress(OSError, json.JSONDecodeError):
            job["result"] = json.loads(result_file.read_text(encoding="utf-8"))
    return job


def _write_job_meta(job: dict[str, Any]) -> None:
    directory = _job_dir(job["id"])
    directory.mkdir(parents=True, exist_ok=True)
    meta = {key: value for key, value in job.items() if key != "result"}
    (directory / "job.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")


def get_job(job_id: str) -> dict[str, Any] | None:
    if not _valid_job_id(job_id):
        return None
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if job is not None:
            snapshot = {key: value for key, value in job.items() if key != "result"}
            if job.get("result") is not None:
                snapshot["result"] = job["result"]
            return snapshot
    return _load_persisted_job(job_id)


def _update_job(job_id: str, **fields: Any) -> None:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if job is None:
            return
        job.update(fields)
        job["updatedAt"] = _now().isoformat(timespec="seconds")
        snapshot = {key: value for key, value in job.items() if key != "result"}
        if job.get("result") is not None:
            snapshot["result"] = job["result"]
    with contextlib.suppress(OSError):
        (_job_dir(job_id) / "job.json").write_text(
            json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8"
        )


def create_job(
    video_bytes: bytes,
    filename: str,
    conf: float = 0.25,
    iou: float = 0.45,
    tracker: str = "bytetrack",
) -> dict[str, Any]:
    if not video_bytes:
        raise ValueError("视频内容为空")
    suffix = Path(filename or "video.mp4").suffix.lower()
    if suffix not in ALLOWED_EXTENSIONS:
        raise ValueError("仅支持 MP4、WebM、MOV、M4V、AVI、MKV 视频")
    if tracker not in TRACKER_LABELS:
        raise ValueError("追踪器仅支持 ByteTrack 或 BoT-SORT")
    conf = max(0.05, min(0.95, float(conf)))
    iou = max(0.05, min(0.95, float(iou)))

    job_id = "vid-" + uuid.uuid4().hex[:10]
    directory = _job_dir(job_id)
    directory.mkdir(parents=True, exist_ok=True)
    input_path = directory / f"input{suffix}"
    input_path.write_bytes(video_bytes)
    request = {
        "id": job_id,
        "filename": Path(filename).name,
        "inputFile": input_path.name,
        "conf": conf,
        "iou": iou,
        "tracker": tracker,
        "trackerLabel": TRACKER_LABELS[tracker],
        "createdAt": _now().isoformat(timespec="seconds"),
        "status": "queued",
        "progress": 0,
        "message": "任务已创建",
    }
    (directory / "request.json").write_text(
        json.dumps(request, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    job = {
        **request,
        "updatedAt": request["createdAt"],
        "progress": 0.0,
        "frame": 0,
        "totalFrames": 0,
        "result": None,
    }
    with _JOBS_LOCK:
        _JOBS[job_id] = job
    _write_job_meta(job)
    thread = threading.Thread(target=_process_job, args=(job_id,), daemon=True, name=f"video-{job_id}")
    thread.start()
    return get_job(job_id) or job


def _to_list(value: Any) -> list[Any]:
    if value is None:
        return []
    if hasattr(value, "detach"):
        value = value.detach()
    if hasattr(value, "cpu"):
        value = value.cpu()
    if hasattr(value, "numpy"):
        value = value.numpy()
    if hasattr(value, "tolist"):
        value = value.tolist()
    return value if isinstance(value, list) else []


def _risk_from_tracks(tracks: list[dict[str, Any]]) -> str:
    damage = [track for track in tracks if track["class"] != "Repair" and track["hits"] >= 2]
    potholes = sum(1 for track in damage if track["class"] == "D40")
    alligators = sum(1 for track in damage if track["class"] == "D20")
    if potholes or (alligators and len(damage) >= 3):
        return "高风险"
    if alligators or len(damage) >= 3:
        return "中风险"
    return "低风险"


def _advice_for_counts(class_counts: dict[str, int]) -> list[dict[str, Any]]:
    advice: list[dict[str, Any]] = []
    for item in CLASSES:
        count = class_counts.get(item["code"], 0)
        if not count:
            continue
        advice.append(
            {
                "title": f"{item['code']} {item['zh']}",
                "severity": item["severity"],
                "advice": item["advice"],
            }
        )
    return advice


def _open_writer(directory: Path, width: int, height: int, fps: float) -> tuple[Any, Path] | None:
    import cv2

    attempts = [("VP90", ".webm"), ("VP80", ".webm"), ("mp4v", ".mp4")]
    for codec, suffix in attempts:
        target = directory / f"annotated{suffix}"
        writer = cv2.VideoWriter(
            str(target), cv2.VideoWriter_fourcc(*codec), max(1.0, fps), (width, height)
        )
        if writer.isOpened():
            return writer, target
        writer.release()
    return None


def _draw_trajectory_overview(tracks: list[dict[str, Any]], target: Path) -> None:
    import cv2
    import numpy as np

    width, height = 1120, 720
    pad = 76
    canvas = np.full((height, width, 3), (251, 249, 244), dtype=np.uint8)
    grid = (231, 225, 213)
    ink = (38, 22, 20)  # BGR #14262b
    muted = (135, 130, 117)
    for x in range(pad, width - pad + 1, 83):
        cv2.line(canvas, (x, pad), (x, height - pad), grid, 1)
    for y in range(pad, height - pad + 1, 71):
        cv2.line(canvas, (pad, y), (width - pad, y), grid, 1)
    cv2.rectangle(canvas, (pad, pad), (width - pad, height - pad), (205, 198, 185), 2)
    cv2.putText(canvas, "Track Trajectories", (pad, 38), cv2.FONT_HERSHEY_SIMPLEX, 0.95, ink, 2, cv2.LINE_AA)
    cv2.putText(
        canvas,
        "Normalized image coordinates; start = hollow circle, end = filled dot",
        (pad, 64),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.48,
        muted,
        1,
        cv2.LINE_AA,
    )
    if not tracks:
        cv2.putText(
            canvas,
            "No stable tracks were formed in this clip",
            (width // 2 - 240, height // 2),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.75,
            muted,
            2,
            cv2.LINE_AA,
        )
        cv2.imwrite(str(target), canvas)
        return
    for track in tracks:
        points = track.get("points") or []
        if not points:
            continue
        class_id = next((item["id"] for item in CLASSES if item["code"] == track["class"]), 0)
        color = BGR_COLORS.get(class_id, (15, 118, 110))
        plotted = []
        for point in points:
            px = int(pad + float(point[1]) * (width - 2 * pad))
            py = int(pad + float(point[2]) * (height - 2 * pad))
            plotted.append((px, py))
        for a, b in itertools.pairwise(plotted):
            cv2.line(canvas, a, b, color, 2, cv2.LINE_AA)
        if plotted:
            cv2.circle(canvas, plotted[0], 6, (255, 255, 255), -1)
            cv2.circle(canvas, plotted[0], 6, color, 2, cv2.LINE_AA)
            cv2.circle(canvas, plotted[-1], 5, color, -1)
            label = f"#{track['id']} {track['class']}"
            cv2.putText(
                canvas,
                label,
                (min(width - 110, max(pad + 4, plotted[-1][0] + 8)), max(pad + 16, plotted[-1][1] - 8)),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.42,
                ink,
                1,
                cv2.LINE_AA,
            )
    cv2.imwrite(str(target), canvas)


def _process_job(job_id: str) -> None:
    directory = _job_dir(job_id)
    started = time.perf_counter()
    try:
        import cv2
        from ultralytics import YOLO

        request = json.loads((directory / "request.json").read_text(encoding="utf-8"))
        input_path = directory / request["inputFile"]
        _update_job(job_id, status="processing", progress=0.01, message="读取视频信息…")

        cap = cv2.VideoCapture(str(input_path))
        if not cap.isOpened():
            raise RuntimeError("无法读取视频文件，请确认格式为 MP4/WebM/MOV 等常见格式")
        source_fps = float(cap.get(cv2.CAP_PROP_FPS) or 0)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        if source_fps <= 0 or source_fps > 240:
            source_fps = 25.0
        if width <= 0 or height <= 0:
            cap.release()
            raise RuntimeError("无法读取视频尺寸")
        total_frames = 0
        while True:
            ok, _ = cap.read()
            if not ok:
                break
            total_frames += 1
        cap.release()
        if total_frames <= 0:
            raise RuntimeError("视频中没有可读取的画面")
        duration = total_frames / source_fps

        out_width = width - (width % 2)
        out_height = height - (height % 2)
        opened = _open_writer(directory, out_width, out_height, source_fps)
        if opened is None:
            raise RuntimeError("当前环境缺少可用的视频编码器，无法导出标注视频")
        writer, output_path = opened
        _update_job(
            job_id,
            totalFrames=total_frames,
            sourceFps=round(source_fps, 2),
            width=width,
            height=height,
            duration=round(duration, 2),
            message="加载追踪模型…",
        )

        model = YOLO(str(MODEL_PATH))
        tracker = f"{request['tracker']}.yaml"
        track_map: dict[int, dict[str, Any]] = {}
        detections: list[dict[str, Any]] = []
        key_indices = sorted({round(i * (total_frames - 1) / 5) for i in range(6)}) if total_frames > 1 else [0]
        keyframes: list[dict[str, Any]] = []
        frame_index = 0

        for result in model.track(
            source=str(input_path),
            stream=True,
            persist=True,
            tracker=tracker,
            conf=request["conf"],
            iou=request["iou"],
            verbose=False,
        ):
            frame = result.orig_img.copy()
            if frame.shape[1] != out_width or frame.shape[0] != out_height:
                frame = cv2.resize(frame, (out_width, out_height))
            boxes = result.boxes
            current: list[dict[str, Any]] = []
            if boxes is not None and len(boxes) > 0:
                xyxy = _to_list(boxes.xyxy)
                classes = _to_list(boxes.cls)
                confs = _to_list(boxes.conf)
                ids = _to_list(boxes.id) if boxes.id is not None else []
                for index, coords in enumerate(xyxy):
                    cls_id = int(classes[index]) if index < len(classes) else 0
                    conf = float(confs[index]) if index < len(confs) else 0.0
                    track_id = int(ids[index]) if index < len(ids) else None
                    x1, y1, x2, y2 = [float(value) for value in coords[:4]]
                    x1 = max(0.0, min(float(width), x1))
                    x2 = max(0.0, min(float(width), x2))
                    y1 = max(0.0, min(float(height), y1))
                    y2 = max(0.0, min(float(height), y2))
                    if x2 - x1 < 1 or y2 - y1 < 1:
                        continue
                    meta = CLASS_BY_ID.get(cls_id, CLASSES[0])
                    item = {
                        "frame": frame_index,
                        "time": round(frame_index / source_fps, 3),
                        "trackId": track_id,
                        "cls": cls_id,
                        "class": meta["code"],
                        "classZh": meta["zh"],
                        "conf": round(conf, 4),
                        "box": [
                            round(x1 / width, 4),
                            round(y1 / height, 4),
                            round(x2 / width, 4),
                            round(y2 / height, 4),
                        ],
                    }
                    current.append(item)
                    detections.append(item)
                    if track_id is not None:
                        track = track_map.get(track_id)
                        if track is None:
                            track = {
                                "id": track_id,
                                "class": meta["code"],
                                "classZh": meta["zh"],
                                "cls": cls_id,
                                "firstFrame": frame_index,
                                "lastFrame": frame_index,
                                "firstSeen": round(frame_index / source_fps, 3),
                                "lastSeen": round(frame_index / source_fps, 3),
                                "hits": 0,
                                "_confSum": 0.0,
                                "points": [],
                            }
                            track_map[track_id] = track
                        track["lastFrame"] = frame_index
                        track["lastSeen"] = round(frame_index / source_fps, 3)
                        track["hits"] += 1
                        track["_confSum"] += conf
                        track["points"].append(
                            [
                                round(frame_index / source_fps, 3),
                                round((x1 + x2) / 2 / width, 4),
                                round((y1 + y2) / 2 / height, 4),
                            ]
                        )
                        if len(track["points"]) > 600:
                            track["points"] = track["points"][::2]

            # trajectories first (behind current boxes)
            for track in track_map.values():
                points = track.get("points") or []
                if len(points) < 2:
                    continue
                color = BGR_COLORS.get(track["cls"], (15, 118, 110))
                recent = points[-80:]
                plotted = [
                    (
                        int(float(point[1]) * out_width),
                        int(float(point[2]) * out_height),
                    )
                    for point in recent
                ]
                for a, b in itertools.pairwise(plotted):
                    cv2.line(frame, a, b, color, 2, cv2.LINE_AA)
                if plotted:
                    cv2.circle(frame, plotted[0], 4, (255, 255, 255), -1)

            line_width = max(2, round(out_width / 420))
            font_scale = max(0.42, min(0.7, out_width / 1000))
            for item in current:
                meta = CLASS_BY_ID.get(item["cls"], CLASSES[0])
                color = BGR_COLORS.get(item["cls"], (15, 118, 110))
                x1 = int(item["box"][0] * out_width)
                y1 = int(item["box"][1] * out_height)
                x2 = int(item["box"][2] * out_width)
                y2 = int(item["box"][3] * out_height)
                cv2.rectangle(frame, (x1, y1), (x2, y2), color, line_width, cv2.LINE_AA)
                track_label = f"#{item['trackId']} " if item["trackId"] is not None else ""
                label = f"{track_label}{meta['code']} {item['conf']:.2f}"
                (text_w, text_h), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, font_scale, 1)
                label_y = y1 - 6 if y1 - text_h - 12 > 0 else y1 + text_h + 10
                cv2.rectangle(
                    frame,
                    (x1, label_y - text_h - 6),
                    (x1 + text_w + 10, label_y + 4),
                    color,
                    -1,
                )
                cv2.putText(
                    frame,
                    label,
                    (x1 + 5, label_y - 2),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    font_scale,
                    (255, 255, 255),
                    1,
                    cv2.LINE_AA,
                )

            if frame_index in key_indices:
                frame_name = f"key-{len(keyframes):02d}.jpg"
                cv2.imwrite(
                    str(directory / frame_name),
                    frame,
                    [int(cv2.IMWRITE_JPEG_QUALITY), 86],
                )
                keyframes.append(
                    {
                        "file": frame_name,
                        "time": round(frame_index / source_fps, 2),
                        "caption": f"关键帧 · t={frame_index / source_fps:.2f}s",
                    }
                )

            writer.write(frame)
            frame_index += 1
            progress = 0.04 + 0.9 * (frame_index / total_frames)
            _update_job(
                job_id,
                progress=round(min(0.95, progress), 4),
                frame=frame_index,
                message=f"逐帧检测与追踪 {frame_index}/{total_frames}",
            )

        writer.release()
        if frame_index == 0 or not output_path.exists() or output_path.stat().st_size == 0:
            raise RuntimeError("标注视频导出失败，输出文件为空")

        tracks: list[dict[str, Any]] = []
        for track in sorted(track_map.values(), key=lambda item: item["id"]):
            hits = track["hits"]
            tracks.append(
                {
                    "id": track["id"],
                    "class": track["class"],
                    "classZh": track["classZh"],
                    "cls": track["cls"],
                    "firstFrame": track["firstFrame"],
                    "lastFrame": track["lastFrame"],
                    "firstSeen": track["firstSeen"],
                    "lastSeen": track["lastSeen"],
                    "duration": round(max(0.0, track["lastSeen"] - track["firstSeen"]), 3),
                    "hits": hits,
                    "avgConf": round(track["_confSum"] / max(1, hits), 4),
                    "points": track["points"],
                }
            )
        class_counts: dict[str, int] = {}
        detection_counts: dict[str, int] = {}
        for track in tracks:
            class_counts[track["class"]] = class_counts.get(track["class"], 0) + 1
        for item in detections:
            detection_counts[item["class"]] = detection_counts.get(item["class"], 0) + 1
        damage_tracks = [track for track in tracks if track["class"] != "Repair" and track["hits"] >= 2]
        avg_conf = round(sum(item["conf"] for item in detections) / len(detections), 4) if detections else 0.0
        risk = _risk_from_tracks(tracks)
        summary = {
            "duration": round(duration, 2),
            "frameCount": frame_index,
            "fps": round(source_fps, 2),
            "width": width,
            "height": height,
            "total": len(detections),
            "unique_tracks": len(tracks),
            "damage_tracks": len(damage_tracks),
            "class_counts": class_counts,
            "detection_class_counts": detection_counts,
            "class_kinds": len([code for code in class_counts if code != "Repair"]),
            "avg_conf": avg_conf,
            "risk": risk,
            "tracker": request["tracker"],
            "trackerLabel": TRACKER_LABELS.get(request["tracker"], request["tracker"]),
        }
        _draw_trajectory_overview(tracks, directory / "trajectory.png")
        video_name = output_path.name
        result = {
            "id": job_id,
            "status": "done",
            "filename": request["filename"],
            "createdAt": request["createdAt"],
            "params": {
                "conf": request["conf"],
                "iou": request["iou"],
                "tracker": request["tracker"],
                "trackerLabel": TRACKER_LABELS.get(request["tracker"], request["tracker"]),
                "fps": round(source_fps, 2),
            },
            "summary": summary,
            "classes": CLASSES,
            "tracks": tracks,
            "detections": detections,
            "keyframes": [
                {
                    **keyframe,
                    "url": f"/api/video/jobs/{job_id}/frames/{keyframe['file']}",
                }
                for keyframe in keyframes
            ],
            "trajectory": {
                "url": f"/api/video/jobs/{job_id}/trajectory.png",
                "svg": _trajectory_svg(tracks),
            },
            "video": {
                "url": f"/api/video/jobs/{job_id}/video",
                "filename": video_name,
                "mime": "video/webm" if video_name.endswith(".webm") else "video/mp4",
                "size": output_path.stat().st_size,
            },
            "advice": _advice_for_counts(class_counts),
            "model": MODEL_INFO,
            "elapsedSec": round(time.perf_counter() - started, 2),
        }
        (directory / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        _update_job(
            job_id,
            status="done",
            progress=1.0,
            frame=frame_index,
            message="分析完成",
            result=result,
            elapsedSec=result["elapsedSec"],
        )
    except Exception as exc:
        failure = f"{type(exc).__name__}: {exc}"
        with contextlib.suppress(OSError):
            (directory / "error.log").write_text(traceback.format_exc(), encoding="utf-8")
        _update_job(job_id, status="error", progress=1.0, message=failure, error=failure)


def _trajectory_svg(tracks: list[dict[str, Any]]) -> str:
    width, height = 900, 420
    pad = 34
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" aria-label="病害运动轨迹总览">',
        f'<rect width="{width}" height="{height}" rx="18" fill="#fbf9f4"/>',
    ]
    for x in range(pad, width - pad + 1, 83):
        parts.append(f'<line x1="{x}" y1="{pad}" x2="{x}" y2="{height - pad}" stroke="#e7e1d5" stroke-width="1"/>')
    for y in range(pad, height - pad + 1, 59):
        parts.append(f'<line x1="{pad}" y1="{y}" x2="{width - pad}" y2="{y}" stroke="#e7e1d5" stroke-width="1"/>')
    parts.append(
        f'<rect x="{pad}" y="{pad}" width="{width - 2 * pad}" height="{height - 2 * pad}" rx="6" fill="none" stroke="#cdc6b9" stroke-width="1.5"/>'
    )
    if not tracks:
        parts.append(
            f'<text x="{width // 2}" y="{height // 2}" text-anchor="middle" font-family="Microsoft YaHei, sans-serif" font-size="16" fill="#758287">未形成稳定轨迹</text>'
        )
    for track in tracks:
        meta = CLASS_BY_CODE.get(track["class"], CLASSES[0])
        points = [
            (
                pad + float(point[1]) * (width - 2 * pad),
                pad + float(point[2]) * (height - 2 * pad),
            )
            for point in (track.get("points") or [])
        ]
        if not points:
            continue
        path = " ".join(
            ("M" if index == 0 else "L") + f"{x:.1f} {y:.1f}" for index, (x, y) in enumerate(points)
        )
        parts.append(
            f'<path d="{path}" fill="none" stroke="{meta["color"]}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" opacity="0.9"/>'
        )
        sx, sy = points[0]
        ex, ey = points[-1]
        parts.append(f'<circle cx="{sx:.1f}" cy="{sy:.1f}" r="4.5" fill="#ffffff" stroke="{meta["color"]}" stroke-width="2"/>')
        parts.append(f'<circle cx="{ex:.1f}" cy="{ey:.1f}" r="4.5" fill="{meta["color"]}"/>')
        parts.append(
            f'<text x="{min(width - 70, ex + 8):.1f}" y="{max(pad + 12, ey - 8):.1f}" font-family="Consolas, monospace" font-size="11" fill="#14262b">#{track["id"]} {track["class"]}</text>'
        )
    parts.append(
        f'<text x="{pad}" y="22" font-family="Microsoft YaHei, sans-serif" font-size="12" fill="#758287">运动轨迹总览 · 起点空心 / 终点实心</text>'
    )
    parts.append("</svg>")
    return "".join(parts)


def get_job_video_path(job_id: str) -> Path | None:
    if not _valid_job_id(job_id):
        return None
    directory = _job_dir(job_id)
    result_file = directory / "result.json"
    if not result_file.exists():
        return None
    try:
        result = json.loads(result_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    name = (result.get("video") or {}).get("filename")
    if not name or Path(name).name != name:
        return None
    path = directory / name
    return path if path.exists() else None


def get_job_file(job_id: str, name: str) -> Path | None:
    if not _valid_job_id(job_id):
        return None
    if name != Path(name).name:
        return None
    allowed = name in MAX_JOB_FILES or re.match(r"^key-\d{2}\.jpg$", name)
    if not allowed:
        return None
    path = _job_dir(job_id) / name
    return path if path.exists() else None


def build_report_payload(job_id: str) -> dict[str, Any]:
    job = get_job(job_id)
    if not job or job.get("status") != "done" or not job.get("result"):
        raise ValueError("视频任务尚未完成或不存在")
    result = job["result"]
    directory = _job_dir(job_id)
    images: list[dict[str, Any]] = []
    for keyframe in result.get("keyframes") or []:
        path = directory / keyframe["file"]
        data = _data_url(path)
        if not data:
            continue
        images.append(
            {
                "name": keyframe["file"],
                "caption": keyframe.get("caption") or keyframe["file"],
                "annotated": data,
            }
        )
    summary = result.get("summary") or {}
    return {
        "type": "video",
        "title": f"巡检视频追踪报告 · {result.get('filename', 'video')}",
        "source_name": result.get("filename") or "巡检视频",
        "images": images,
        "detections": result.get("detections") or [],
        "tracks": result.get("tracks") or [],
        "summary": summary,
        "advice": result.get("advice") or [],
        "classes": result.get("classes") or CLASSES,
        "params": result.get("params") or {},
        "model": result.get("model") or MODEL_INFO,
        "notes": [
            "独立病害数为命中不少于 2 帧的轨迹数（不含 Repair），轨迹总数包含所有稳定分配的 Track ID。",
            "轨迹追踪基于画面坐标关联，快速运动、遮挡或镜头切换可能导致 Track ID 分段。",
            "风险等级与养护建议为基于检出类型与数量的启发式参考，并非正式道路养护评定结论。",
        ],
    }


def delete_job(job_id: str) -> bool:
    if not _valid_job_id(job_id):
        return False
    directory = _job_dir(job_id)
    if not directory.exists():
        return False
    with _JOBS_LOCK:
        _JOBS.pop(job_id, None)
    import shutil

    shutil.rmtree(directory, ignore_errors=True)
    return True
