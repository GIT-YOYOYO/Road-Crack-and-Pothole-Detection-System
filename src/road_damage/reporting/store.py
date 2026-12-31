"""检测报告存储：自动编号、历史归档、文件生成与读取。"""
from __future__ import annotations

import contextlib
import io
import json
import re
import shutil
import threading
from datetime import datetime
from pathlib import Path
from typing import Any

from .generator import (
    DEFAULT_CLASSES,
    TYPE_LABELS,
    _fmt_datetime,
    data_url_bytes,
    generate_docx,
    generate_markdown,
    generate_pdf,
    generate_xlsx,
)

ROOT = Path(__file__).resolve().parents[3]
REPORTS_DIR = ROOT / "reports"
REPORT_ID_RE = re.compile(r"^RD-\d{8}-\d{4}$")
FORMATS = ("pdf", "docx", "xlsx", "md")
FILE_NAMES = {
    "pdf": "report.pdf",
    "docx": "report.docx",
    "xlsx": "report.xlsx",
    "md": "report.md",
}
CONTENT_TYPES = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "md": "text/markdown; charset=utf-8",
}
MAX_IMAGES = 60
_LOCK = threading.Lock()

DEFAULT_MODEL = {
    "name": "YOLOv8n",
    "version": "五类模型 · v2.0",
    "input": "512 × 512",
    "format": "ONNX (opset 12)",
    "provider": "ONNX Runtime Web 1.19 · WASM",
    "dataset": "RDD2022 China_MotorBike",
    "mAP50": 88.07,
    "mAP50_95": 58.38,
    "precision": 88.0,
    "recall": 83.09,
    "appVersion": "RoadEye v2.0",
}

DEFAULT_ADVICE = {
    "D00": "建议进行灌缝封闭处理，防止雨水渗入基层。",
    "D10": "建议跟踪裂缝宽度变化，必要时开槽灌缝。",
    "D20": "建议尽快进行局部铣刨重铺或基层处理。",
    "D40": "建议优先安排热补或冷补作业，避免病害继续扩展。",
    "Repair": "建议核对修补范围和边缘密实度，并观察是否再次开裂。",
}


def _now() -> datetime:
    return datetime.now().astimezone()


def _normalize_class_item(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "code": str(item.get("code") or item.get("key") or ""),
        "zh": str(item.get("zh") or item.get("code") or ""),
        "color": str(item.get("color") or "#0f766e"),
        "advice": str(item.get("advice") or ""),
        "severity": str(item.get("severity") or ""),
    }


def _normalize_images(raw_images: Any) -> list[dict[str, Any]]:
    images: list[dict[str, Any]] = []
    if not isinstance(raw_images, list):
        return images
    for item in raw_images[:MAX_IMAGES]:
        if not isinstance(item, dict):
            continue
        original = item.get("original")
        annotated = item.get("annotated")
        src = item.get("src")
        if not any(isinstance(value, str) and value.startswith("data:") for value in (original, annotated, src)):
            continue
        image: dict[str, Any] = {
            "name": str(item.get("name") or f"image-{len(images) + 1}"),
            "caption": str(item.get("caption") or item.get("name") or f"图像 {len(images) + 1}"),
        }
        if isinstance(original, str) and original.startswith("data:"):
            image["original"] = original
        if isinstance(annotated, str) and annotated.startswith("data:"):
            image["annotated"] = annotated
        if not image.get("original") and not image.get("annotated") and isinstance(src, str):
            image["annotated"] = src
        images.append(image)
    return images


def _normalize_detections(raw: Any, images: list[dict[str, Any]]) -> list[dict[str, Any]]:
    detections: list[dict[str, Any]] = []
    if not isinstance(raw, list):
        return detections
    for item in raw:
        if not isinstance(item, dict):
            continue
        box = item.get("box")
        try:
            if not isinstance(box, (list, tuple)) or len(box) != 4:
                continue
            box_values = [max(0.0, min(1.0, float(value))) for value in box]
        except (TypeError, ValueError):
            continue
        try:
            conf = max(0.0, min(1.0, float(item.get("conf", 0))))
        except (TypeError, ValueError):
            continue
        code = str(item.get("class") or item.get("code") or "")
        zh = str(item.get("classZh") or item.get("zh") or code)
        entry: dict[str, Any] = {
            "image": str(item.get("image") or (images[0]["name"] if images else "—")),
            "class": code,
            "classZh": zh,
            "conf": round(conf, 4),
            "box": [round(value, 4) for value in box_values],
        }
        if item.get("trackId") is not None:
            with contextlib.suppress(TypeError, ValueError):
                entry["trackId"] = int(item["trackId"])
        detections.append(entry)
    return detections


def _normalize_tracks(raw: Any) -> list[dict[str, Any]]:
    tracks: list[dict[str, Any]] = []
    if not isinstance(raw, list):
        return tracks
    for item in raw:
        if not isinstance(item, dict):
            continue
        try:
            track_id = int(item.get("id", item.get("trackId", 0)))
        except (TypeError, ValueError):
            continue
        points = item.get("points")
        if not isinstance(points, list):
            points = []
        clean_points = []
        for point in points[:3000]:
            if isinstance(point, (list, tuple)) and len(point) >= 3:
                try:
                    clean_points.append(
                        [round(float(point[0]), 3), round(float(point[1]), 4), round(float(point[2]), 4)]
                    )
                except (TypeError, ValueError):
                    continue
        tracks.append(
            {
                "id": track_id,
                "class": str(item.get("class") or ""),
                "classZh": str(item.get("classZh") or ""),
                "firstSeen": float(item.get("firstSeen", 0) or 0),
                "lastSeen": float(item.get("lastSeen", 0) or 0),
                "duration": float(item.get("duration", 0) or 0),
                "hits": int(item.get("hits", 0) or 0),
                "avgConf": round(float(item.get("avgConf", 0) or 0), 4),
                "points": clean_points,
            }
        )
    return tracks


def _derive_summary(
    kind: str,
    detections: list[dict[str, Any]],
    tracks: list[dict[str, Any]],
    payload_summary: Any,
    classes: list[dict[str, Any]],
    images_count: int = 0,
) -> dict[str, Any]:
    summary = dict(payload_summary) if isinstance(payload_summary, dict) else {}
    if kind == "video":
        if tracks:
            class_counts: dict[str, int] = {}
            for track in tracks:
                class_counts[track["class"]] = class_counts.get(track["class"], 0) + 1
            summary.setdefault("unique_tracks", len(tracks))
            summary.setdefault("class_counts", class_counts)
            summary.setdefault("damage_tracks", sum(1 for t in tracks if t["class"] != "Repair" and t["hits"] >= 2))
            summary.setdefault("total", sum(t["hits"] for t in tracks))
            if tracks:
                weights = sum(t["hits"] for t in tracks)
                if weights:
                    summary.setdefault(
                        "avg_conf",
                        round(sum(t["avgConf"] * t["hits"] for t in tracks) / weights, 4),
                    )
        else:
            summary.setdefault("class_counts", {})
        return summary

    if detections:
        class_counts = {}
        for item in detections:
            class_counts[item["class"]] = class_counts.get(item["class"], 0) + 1
        summary.setdefault("class_counts", class_counts)
        summary.setdefault("total", len(detections))
        summary.setdefault("avg_conf", round(sum(item["conf"] for item in detections) / len(detections), 4))
        summary.setdefault("class_kinds", len([c for c in class_counts if c != "Repair"]))
    if kind == "batch":
        image_names = {item["image"] for item in detections}
        summary.setdefault("image_count", images_count)
        summary.setdefault("images_with_damage", len(image_names))
    if not summary.get("risk"):
        damage = [item for item in detections if item["class"] != "Repair"]
        potholes = sum(1 for item in damage if item["class"] == "D40")
        alligators = sum(1 for item in damage if item["class"] == "D20")
        if potholes or (alligators and len(damage) >= 3):
            summary["risk"] = "高风险"
        elif alligators or len(damage) >= 3:
            summary["risk"] = "中风险"
        else:
            summary["risk"] = "低风险"
    return summary


def _build_advice(classes: list[dict[str, Any]], class_counts: dict[str, Any], payload_advice: Any) -> list[dict[str, Any]]:
    if isinstance(payload_advice, list) and payload_advice:
        items = []
        for item in payload_advice:
            if isinstance(item, dict) and (item.get("title") or item.get("advice")):
                items.append(
                    {
                        "title": str(item.get("title") or ""),
                        "severity": str(item.get("severity") or ""),
                        "advice": str(item.get("advice") or ""),
                    }
                )
        if items:
            return items
    class_map = {item["code"]: item for item in classes}
    advice = []
    for code, count in class_counts.items():
        if not count:
            continue
        item = class_map.get(code, {})
        text = item.get("advice") or DEFAULT_ADVICE.get(code)
        if text:
            advice.append(
                {
                    "title": f"{code} {item.get('zh', '')}".strip(),
                    "severity": item.get("severity", ""),
                    "advice": text,
                }
            )
    return advice


def _normalize_payload(payload: dict[str, Any], report_id: str) -> dict[str, Any]:
    kind = str(payload.get("type") or "single")
    if kind not in TYPE_LABELS:
        kind = "single"
    classes = [
        _normalize_class_item(item) for item in (payload.get("classes") or DEFAULT_CLASSES) if isinstance(item, dict)
    ] or [_normalize_class_item(item) for item in DEFAULT_CLASSES]
    if not any(item["code"] == "Repair" for item in classes):
        classes.extend(_normalize_class_item(item) for item in DEFAULT_CLASSES if item["code"] == "Repair")
    images = _normalize_images(payload.get("images"))
    detections = _normalize_detections(payload.get("detections"), images)
    tracks = _normalize_tracks(payload.get("tracks"))
    summary = _derive_summary(kind, detections, tracks, payload.get("summary"), classes, len(images))
    class_counts = summary.get("class_counts") or {}
    model = dict(DEFAULT_MODEL)
    if isinstance(payload.get("model"), dict):
        model.update({k: v for k, v in payload["model"].items() if v is not None})
    params = payload.get("params") if isinstance(payload.get("params"), dict) else {}
    source_name = str(payload.get("source_name") or "")
    if not source_name and images:
        source_name = images[0].get("name", "") if kind == "single" else f"{len(images)} 张图像"
    report = {
        "id": report_id,
        "title": str(payload.get("title") or "道路病害检测报告"),
        "type": kind,
        "typeLabel": TYPE_LABELS[kind],
        "createdAt": _now().isoformat(timespec="seconds"),
        "source_name": source_name,
        "classes": classes,
        "model": model,
        "params": params,
        "summary": summary,
        "images": images,
        "detections": detections,
        "tracks": tracks,
        "perImage": payload.get("perImage") if isinstance(payload.get("perImage"), list) else [],
        "advice": _build_advice(classes, class_counts, payload.get("advice")),
        "notes": payload.get("notes") if isinstance(payload.get("notes"), list) else [],
    }
    return report


def _next_id(now: datetime) -> str:
    day = now.strftime("%Y%m%d")
    prefix = f"RD-{day}-"
    existing: list[int] = []
    if REPORTS_DIR.exists():
        for child in REPORTS_DIR.iterdir():
            if child.is_dir() and child.name.startswith(prefix):
                try:
                    existing.append(int(child.name[len(prefix) :]))
                except ValueError:
                    continue
    return f"{prefix}{max(existing, default=0) + 1:04d}"


def _make_thumbnail(report: dict[str, Any], target: Path) -> None:
    images = report.get("images") or []
    if not images:
        return
    data = None
    for image in images:
        data = data_url_bytes(image.get("annotated")) or data_url_bytes(image.get("original"))
        if data:
            break
    if not data:
        return
    try:
        from PIL import Image as PILImage

        with PILImage.open(io.BytesIO(data)) as image:
            image = image.convert("RGB")
            image.thumbnail((520, 360))
            image.save(target, "JPEG", quality=82)
    except Exception:
        return


def create_report(payload: dict[str, Any], video_source: Path | None = None) -> dict[str, Any]:
    with _LOCK:
        now = _now()
        report_id = _next_id(now)
        report = _normalize_payload(payload, report_id)
        report_dir = REPORTS_DIR / report_id
        report_dir.mkdir(parents=True, exist_ok=True)
        errors: dict[str, str] = {}
        formats: list[str] = []
        for fmt, filename in FILE_NAMES.items():
            target = report_dir / filename
            try:
                if fmt == "pdf":
                    generate_pdf(report, target)
                elif fmt == "docx":
                    generate_docx(report, target)
                elif fmt == "xlsx":
                    generate_xlsx(report, target)
                else:
                    generate_markdown(report, target)
                if target.exists() and target.stat().st_size > 0:
                    formats.append(fmt)
                else:
                    errors[fmt] = "生成的文件为空"
            except Exception as exc:
                errors[fmt] = f"{type(exc).__name__}: {exc}"
                target.unlink(missing_ok=True)

        video_file = None
        if video_source is not None and video_source.exists():
            suffix = video_source.suffix.lower() or ".webm"
            target_video = report_dir / f"annotated-video{suffix}"
            try:
                shutil.copy2(video_source, target_video)
                video_file = target_video.name
            except OSError as exc:
                errors["video"] = str(exc)
        report["videoFile"] = video_file
        report["formats"] = formats
        report["generationErrors"] = errors
        (report_dir / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        _make_thumbnail(report, report_dir / "thumb.jpg")
        return _public_meta(report)


def _public_meta(report: dict[str, Any]) -> dict[str, Any]:
    report_id = str(report.get("id"))
    summary = report.get("summary") or {}
    return {
        "id": report_id,
        "title": report.get("title"),
        "type": report.get("type"),
        "typeLabel": report.get("typeLabel") or TYPE_LABELS.get(report.get("type", "single")),
        "createdAt": report.get("createdAt"),
        "createdAtText": _fmt_datetime(report.get("createdAt")),
        "source_name": report.get("source_name"),
        "summary": summary,
        "model": report.get("model"),
        "formats": [fmt for fmt in FORMATS if fmt in (report.get("formats") or [])],
        "hasVideo": bool(report.get("videoFile")),
        "thumbnailUrl": f"/api/reports/{report_id}/thumb",
        "videoUrl": f"/api/reports/{report_id}/video" if report.get("videoFile") else None,
        "generationErrors": report.get("generationErrors") or {},
    }


def list_reports() -> list[dict[str, Any]]:
    if not REPORTS_DIR.exists():
        return []
    reports: list[dict[str, Any]] = []
    for child in sorted(REPORTS_DIR.iterdir(), key=lambda p: p.name, reverse=True):
        if not child.is_dir() or not REPORT_ID_RE.match(child.name):
            continue
        report_file = child / "report.json"
        if not report_file.exists():
            continue
        try:
            report = json.loads(report_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        reports.append(_public_meta(report))
    reports.sort(key=lambda item: str(item.get("createdAt") or ""), reverse=True)
    return reports


def get_report(report_id: str) -> dict[str, Any] | None:
    if not REPORT_ID_RE.match(report_id):
        return None
    report_file = REPORTS_DIR / report_id / "report.json"
    if not report_file.exists():
        return None
    try:
        report = json.loads(report_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return {**_public_meta(report), **report}


def report_file_path(report_id: str, fmt: str) -> Path | None:
    if not REPORT_ID_RE.match(report_id) or fmt not in FILE_NAMES:
        return None
    path = REPORTS_DIR / report_id / FILE_NAMES[fmt]
    return path if path.exists() else None


def report_thumbnail_path(report_id: str) -> Path | None:
    if not REPORT_ID_RE.match(report_id):
        return None
    path = REPORTS_DIR / report_id / "thumb.jpg"
    return path if path.exists() else None


def report_video_path(report_id: str) -> Path | None:
    if not REPORT_ID_RE.match(report_id):
        return None
    report_file = REPORTS_DIR / report_id / "report.json"
    if not report_file.exists():
        return None
    try:
        report = json.loads(report_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    video_file = report.get("videoFile")
    if not video_file:
        return None
    path = REPORTS_DIR / report_id / video_file
    return path if path.exists() else None


def delete_report(report_id: str) -> bool:
    if not REPORT_ID_RE.match(report_id):
        return False
    target = REPORTS_DIR / report_id
    if not target.exists():
        return False
    with _LOCK:
        shutil.rmtree(target)
    return True


def report_count() -> int:
    return len(list_reports())
