import csv
import json
import threading
from collections import Counter
from pathlib import Path
from typing import Any

from .config import PROJECT_ROOT
from .schemas import ToolSpec

_MODEL_CACHE: dict[str, Any] = {}
_MODEL_LOCK = threading.Lock()


def _count_classes(boxes: list[dict[str, Any]]) -> dict[str, int]:
    out: dict[str, int] = {}
    for box in boxes:
        out[box["class"]] = out.get(box["class"], 0) + 1
    return out


def _get_model(weights: str):
    with _MODEL_LOCK:
        model = _MODEL_CACHE.get(weights)
        if model is None:
            from ultralytics import YOLO

            model = YOLO(weights)
            _MODEL_CACHE[weights] = model
        return model


def detect_damage(image_path: str, conf: float = 0.5, weights: str = "best.pt") -> dict[str, Any]:
    image = Path(image_path)
    if not image.is_absolute():
        image = PROJECT_ROOT / image
    if not image.exists():
        return {"error": f"image not found: {image_path}"}
    model_path = Path(weights)
    if not model_path.is_absolute():
        model_path = PROJECT_ROOT / model_path
    if not model_path.exists():
        return {"error": f"model weights not found: {weights}"}

    model = _get_model(str(model_path))
    results = model.predict(source=str(image), conf=conf, verbose=False)
    result = results[0]
    boxes = []
    for box in result.boxes:
        cls_id = int(box.cls.item())
        boxes.append({
            "class": result.names[cls_id],
            "conf": round(float(box.conf.item()), 4),
            "xyxy": [round(float(value), 1) for value in box.xyxy[0].tolist()],
        })
    return {
        "image": str(image),
        "num_objects": len(boxes),
        "class_counts": _count_classes(boxes),
        "boxes": boxes,
    }


def get_damage_stats(csv_path: str) -> dict[str, Any]:
    path = Path(csv_path)
    if not path.exists():
        return {"error": f"stats file not found: {csv_path}"}
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))
    if not rows:
        return {"total": 0, "class_counts": {}, "avg_conf": None}

    class_counts = Counter(
        row.get("class", "") for row in rows if row.get("class", "") != ""
    )
    confidences = []
    for row in rows:
        value = row.get("conf")
        if value not in (None, ""):
            try:
                confidences.append(float(value))
            except ValueError:
                continue
    return {
        "total": len(rows),
        "class_counts": dict(class_counts),
        "avg_conf": round(sum(confidences) / len(confidences), 4) if confidences else None,
    }


def query_maintenance_spec(damage_type: str, top_k: int = 3) -> dict[str, Any]:
    package_spec = Path(__file__).resolve().parent / "maintenance_spec.json"
    spec_path = package_spec if package_spec.exists() else Path("data/maintenance_spec.json")
    if not spec_path.exists():
        return {"error": "maintenance_spec.json not found", "hits": []}
    items = json.loads(spec_path.read_text(encoding="utf-8"))
    key = damage_type.strip().lower()
    hits = []
    for item in items:
        keywords = [str(value).lower() for value in item.get("keywords", [])]
        title = str(item.get("title", "")).lower()
        if key in title or any(key in keyword or keyword in key for keyword in keywords):
            hits.append(item)
    return {"query": damage_type, "hits": hits[:top_k]}


def build_tool_registry(weights: str, stats_csv: str) -> dict[str, ToolSpec]:
    def _detect(image_path: str, conf: float = 0.5):
        return detect_damage(image_path, conf, weights)

    def _stats():
        return get_damage_stats(stats_csv)

    def _spec(damage_type: str, top_k: int = 3):
        return query_maintenance_spec(damage_type, top_k)

    return {
        "detect_damage": ToolSpec(
            name="detect_damage",
            description="对单张道路图片做病害检测，返回病害类别、数量、置信度和检测框。",
            parameters={
                "type": "object",
                "properties": {
                    "image_path": {"type": "string", "description": "图片路径"},
                    "conf": {"type": "number", "default": 0.5},
                },
                "required": ["image_path"],
            },
            func=_detect,
        ),
        "get_damage_stats": ToolSpec(
            name="get_damage_stats",
            description="查询历史检测统计：总检测数、各类别数量、平均置信度。",
            parameters={"type": "object", "properties": {}, "required": []},
            func=_stats,
        ),
        "query_maintenance_spec": ToolSpec(
            name="query_maintenance_spec",
            description="根据病害类型检索养护规范建议。",
            parameters={
                "type": "object",
                "properties": {
                    "damage_type": {"type": "string"},
                    "top_k": {"type": "integer", "default": 3},
                },
                "required": ["damage_type"],
            },
            func=_spec,
        ),
    }
