"""项目路径常量表。"""

from pathlib import Path

# 项目根目录：当前文件 src/road_damage/common/paths.py
ROOT = Path(__file__).resolve().parents[3]

# 数据相关
DATA_DIR = ROOT / "data"
RAW_DIR = DATA_DIR / "raw" / "China_MotorBike"
PROCESSED_DIR = DATA_DIR / "processed"

# 运行产物
RUNS_DIR = ROOT / "runs"
REPORTS_DIR = ROOT / "reports"

# 文档/配置
DOCS_DIR = ROOT / "docs"
CONFIG_DIR = ROOT / "configs"

# 工作区标记
WORKSPACE_MARKER = ROOT / "rdd-workspace.yaml"

# 关键文件
DATASET_YAML = PROCESSED_DIR / "dataset.yaml"
