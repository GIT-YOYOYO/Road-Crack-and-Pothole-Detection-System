"""通用文件读写工具。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any


def read_text(path: Path | str, encoding: str = "utf-8") -> str:
    """读取文本文件。"""
    return Path(path).read_text(encoding=encoding)


def write_text(path: Path | str, content: str, encoding: str = "utf-8") -> None:
    """写入文本文件，自动创建父目录。"""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(content, encoding=encoding)


def read_json(path: Path | str, encoding: str = "utf-8") -> Any:
    """读取 JSON 文件。"""
    return json.loads(Path(path).read_text(encoding=encoding))


def write_json(path: Path | str, data: Any, encoding: str = "utf-8") -> None:
    """写入 JSON 文件，自动创建父目录。"""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(
        json.dumps(data, ensure_ascii=False, indent=2),
        encoding=encoding,
    )


def read_lines(path: Path | str, encoding: str = "utf-8") -> list[str]:
    """按行读取文本，去掉首尾空白。"""
    return [line.strip() for line in Path(path).read_text(encoding=encoding).splitlines()]
