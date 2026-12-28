import logging
from pathlib import Path

from ultralytics import YOLO

from road_damage.common.io_utils import write_json
from road_damage.common.logs import setup_logging
from road_damage.common.naming import make_run_id

SEED = 2428624232
logger = logging.getLogger(__name__)


if __name__ == "__main__":
    run_id = make_run_id("yolov8n", "rdd")

    model = YOLO("yolov8n.pt")
    model.train(
        data="data/processed/dataset.yaml",
        epochs=50,              # 试跑时改 1，正式改 50
        imgsz=640,
        batch=8,
        seed=SEED,
        project="runs",         # 不再写成 run_dir.parent
        name=run_id,
        exist_ok=False,
    )

    actual_run_dir = Path(model.trainer.save_dir)
    setup_logging(log_file=actual_run_dir / "run.log")
    logger.info("训练完成，输出目录=%s", actual_run_dir)

    write_json(
        actual_run_dir / "run_meta.json",
        {
            "run_id": run_id,
            "seed": SEED,
            "model": "yolov8n",
            "dataset": "China_MotorBike",
            "classes": ["D00", "D10", "D20", "D40", "Repair"],
        },
    )
