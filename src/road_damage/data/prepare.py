import logging
import random
import shutil
from collections import Counter
from pathlib import Path

from road_damage.common.io_utils import read_lines, write_text

logger = logging.getLogger(__name__)

SEED = 2428624232
VAL_RATIO = 0.15

BASE_DIR = Path(__file__).resolve().parents[3]
RAW = BASE_DIR / "data" / "raw" / "China_MotorBike"
OUT = BASE_DIR / "data" / "processed"

random.seed(SEED)


def main_class(lbl):
    if not lbl.exists():
        return None
    ids = []
    for line in read_lines(lbl):
        p = line.split()
        if len(p) == 5:
            ids.append(int(p[0]))
    return Counter(ids).most_common(1)[0][0] if ids else None


def main():
    if OUT.exists():
        shutil.rmtree(OUT)
    for split in ["train", "val", "test"]:
        (OUT / "images" / split).mkdir(parents=True)
        (OUT / "labels" / split).mkdir(parents=True)

    raw_train_img = RAW / "images" / "train"
    raw_train_lbl = RAW / "labels" / "train"

    groups = {}
    for img in sorted(raw_train_img.glob("*")):
        if img.suffix.lower() not in {".jpg", ".jpeg", ".png"}:
            continue
        lbl = raw_train_lbl / f"{img.stem}.txt"
        if not lbl.exists():
            continue
        c = main_class(lbl)
        if c is None:
            continue
        groups.setdefault(c, []).append((img, lbl))

    train_items, val_items = [], []
    for c, items in groups.items():
        random.shuffle(items)
        n_val = max(1, round(len(items) * VAL_RATIO))
        train_items.extend(items[:-n_val])
        val_items.extend(items[-n_val:])
        logger.info(
            "类别 %s: 总 %s -> train %s, val %s",
            c,
            len(items),
            len(items) - n_val,
            n_val,
        )

    def copy(items, split):
        for img, lbl in items:
            shutil.copy2(img, OUT / "images" / split / img.name)
            shutil.copy2(lbl, OUT / "labels" / split / lbl.name)

    copy(train_items, "train")
    copy(val_items, "val")

    raw_test_img = RAW / "images" / "test"
    raw_test_lbl = RAW / "labels" / "test"
    if raw_test_img.exists():
        for img in sorted(raw_test_img.glob("*")):
            if img.suffix.lower() not in {".jpg", ".jpeg", ".png"}:
                continue
            shutil.copy2(img, OUT / "images" / "test" / img.name)
            lbl = raw_test_lbl / f"{img.stem}.txt"
            if lbl.exists():
                shutil.copy2(lbl, OUT / "labels" / "test" / lbl.name)

    yaml_text = f"""path: {OUT.as_posix()}
train: images/train
val: images/val
test: images/test

names:
  0: D00
  1: D10
  2: D20
  3: D40
  4: Repair
"""
    write_text(OUT / "dataset.yaml", yaml_text)
    logger.info("完成：train=%s, val=%s", len(train_items), len(val_items))
    logger.info("dataset.yaml: %s", OUT / "dataset.yaml")


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    )
    main()
