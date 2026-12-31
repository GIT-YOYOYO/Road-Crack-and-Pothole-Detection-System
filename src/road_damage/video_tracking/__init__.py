"""视频检测与多目标追踪。"""

from .service import (
    MODEL_PATH,
    TRACKER_LABELS,
    build_report_payload,
    create_job,
    delete_job,
    get_job,
    get_job_file,
    get_job_video_path,
)

__all__ = [
    "MODEL_PATH",
    "TRACKER_LABELS",
    "build_report_payload",
    "create_job",
    "delete_job",
    "get_job",
    "get_job_file",
    "get_job_video_path",
]
