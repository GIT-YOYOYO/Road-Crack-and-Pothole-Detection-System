"""报告导出与自动编号测试。"""

import base64
import io
import re
from pathlib import Path

from PIL import Image

import road_damage.reporting.store as store


def _jpeg_data_url() -> str:
    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), (15, 118, 110)).save(buffer, "JPEG")
    return "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def _single_payload() -> dict:
    data_url = _jpeg_data_url()
    return {
        "type": "single",
        "title": "测试道路检测报告",
        "source_name": "test-road.jpg",
        "images": [
            {
                "name": "test-road.jpg",
                "caption": "测试图像",
                "original": data_url,
                "annotated": data_url,
            }
        ],
        "detections": [
            {"image": "test-road.jpg", "class": "D40", "classZh": "坑槽", "conf": 0.9, "box": [0.1, 0.1, 0.4, 0.5]},
            {"image": "test-road.jpg", "class": "Repair", "classZh": "路面修补", "conf": 0.8, "box": [0.5, 0.5, 0.8, 0.8]},
        ],
        "params": {"conf": 0.25, "iou": 0.45},
    }


def test_report_numbering_formats_and_history(tmp_path: Path, monkeypatch) -> None:
    reports_dir = tmp_path / "reports"
    monkeypatch.setattr(store, "REPORTS_DIR", reports_dir)

    first = store.create_report(_single_payload())
    second = store.create_report(_single_payload())

    assert re.fullmatch(r"RD-\d{8}-0001", first["id"])
    assert re.fullmatch(r"RD-\d{8}-0002", second["id"])
    assert first["formats"] == ["pdf", "docx", "xlsx", "md"]
    assert first["generationErrors"] == {}
    assert first["summary"]["risk"] == "高风险"
    assert first["summary"]["class_counts"] == {"D40": 1, "Repair": 1}
    report_dir = reports_dir / first["id"]
    for filename in ("report.pdf", "report.docx", "report.xlsx", "report.md", "report.json", "thumb.jpg"):
        path = report_dir / filename
        assert path.exists()
        assert path.stat().st_size > 0

    listed = store.list_reports()
    assert [item["id"] for item in listed] == [second["id"], first["id"]]
    detail = store.get_report(first["id"])
    assert detail["title"] == "测试道路检测报告"
    assert detail["advice"]
    assert store.report_file_path(first["id"], "pdf") == report_dir / "report.pdf"
    assert store.report_thumbnail_path(first["id"]) == report_dir / "thumb.jpg"

    assert store.delete_report(first["id"]) is True
    assert store.get_report(first["id"]) is None
    assert store.delete_report(first["id"]) is False


def test_batch_summary_is_derived_when_missing(tmp_path: Path, monkeypatch) -> None:
    reports_dir = tmp_path / "reports"
    monkeypatch.setattr(store, "REPORTS_DIR", reports_dir)
    data_url = _jpeg_data_url()
    payload = {
        "type": "batch",
        "title": "批量测试报告",
        "images": [
            {"name": "a.jpg", "annotated": data_url},
            {"name": "b.jpg", "annotated": data_url},
        ],
        "detections": [
            {"image": "a.jpg", "class": "D00", "classZh": "纵向裂缝", "conf": 0.6, "box": [0.1, 0.1, 0.3, 0.3]},
            {"image": "b.jpg", "class": "D20", "classZh": "龟裂", "conf": 0.8, "box": [0.2, 0.2, 0.5, 0.5]},
        ],
    }
    meta = store.create_report(payload)
    assert meta["summary"]["image_count"] == 2
    assert meta["summary"]["total"] == 2
    assert meta["summary"]["avg_conf"] == 0.7
    assert meta["summary"]["risk"] == "中风险"
    assert meta["formats"] == ["pdf", "docx", "xlsx", "md"]
