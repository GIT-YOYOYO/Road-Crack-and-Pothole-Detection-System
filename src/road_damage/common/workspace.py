"""工作区初始化。"""

from pathlib import Path

from road_damage.common.io_utils import write_text
from road_damage.common.paths import DATA_DIR, DOCS_DIR, RAW_DIR, REPORTS_DIR, RUNS_DIR, WORKSPACE_MARKER


def init_workspace(root: Path) -> None:
    """创建项目所需目录与工作区标记，已存在则不覆盖。"""
    for p in [root / "data", root / "data" / "raw", root / "data" / "processed",
              root / "runs", root / "reports", root / "docs"]:
        p.mkdir(parents=True, exist_ok=True)

    if not WORKSPACE_MARKER.exists():
        write_text(WORKSPACE_MARKER, "project: road-damage\n")
