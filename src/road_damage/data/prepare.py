import random
import shutil
from pathlib import Path
from collections import Counter

SEED = 2428624232
VAL_RATIO = 0.15

RAW = Path("data/raw/China_MotorBike")
OUT = Path("data/processed")
random.seed(SEED)

def main_class(lbl):
    if not lbl.exists():
        return None
    ids = []
    for line in lbl.read_text(encoding="utf-8").splitlines():
        p = line.strip().split()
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
        n_val = max(1, int(round(len(items) * VAL_RATIO)))
        train_items.extend(items[:-n_val])
        val_items.extend(items[-n_val:])
        print(f"类别 {c}: 总 {len(items)} -> train {len(items)-n_val}, val {n_val}")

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
    (OUT / "dataset.yaml").write_text(yaml_text, encoding="utf-8")
    print(f"\n完成：train={len(train_items)}, val={len(val_items)}")

if __name__ == "__main__":
    main()