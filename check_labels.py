import logging
from pathlib import Path

logger = logging.getLogger(__name__)

LABEL_DIR = Path("data/processed/labels/train")
VAL_DIR = Path("data/processed/labels/val")
NUM_CLASSES = 5


def check(label_dir: Path):
    bad_files = []
    bad_lines = 0
    total_files = 0
    total_lines = 0

    for txt in sorted(label_dir.glob("*.txt")):
        total_files += 1
        for lineno, line in enumerate(
            txt.read_text(encoding="utf-8", errors="ignore").splitlines(), 1
        ):
            s = line.strip()
            if not s:
                continue
            parts = s.split()
            total_lines += 1
            if len(parts) != 5:
                bad_lines += 1
                bad_files.append((txt.name, lineno, line))
                continue
            try:
                cls_id = int(parts[0])
                x, y, w, h = map(float, parts[1:])
            except ValueError:
                bad_lines += 1
                bad_files.append((txt.name, lineno, line))
                continue
            if not (0 <= cls_id < NUM_CLASSES) or not all(
                0.0 <= v <= 1.0 for v in (x, y, w, h)
            ) or w <= 0 or h <= 0:
                bad_lines += 1
                bad_files.append((txt.name, lineno, line))

    logger.info(
        "%s: files=%s, lines=%s, bad_lines=%s",
        label_dir,
        total_files,
        total_lines,
        bad_lines,
    )
    for b in bad_files[:20]:
        logger.info("BAD: %s", b)
    return bad_files


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    )
    check(LABEL_DIR)
    check(VAL_DIR)
