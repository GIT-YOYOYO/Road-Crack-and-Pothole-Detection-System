"""命名规范与运行编号生成。"""

from datetime import datetime

CLASSES = ["D00", "D10", "D20", "D40", "Repair"]
CLASS_TO_ID = {name: i for i, name in enumerate(CLASSES)}


def make_run_id(model: str = "yolov8n", tag: str = "rdd") -> str:
    """生成运行编号：YYYYMMDD_HHMMSS_<model>_<tag>。"""
    return f"{datetime.now():%Y%m%d_%H%M%S}_{model}_{tag}"
