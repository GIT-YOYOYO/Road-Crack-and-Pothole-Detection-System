"""命令行入口：rdd 命令。"""

import argparse
import logging
import sys
from pathlib import Path

from road_damage import __version__
from road_damage.common.errors import RoadDamageError
from road_damage.common.logs import setup_logging
from road_damage.common.workspace import init_workspace
from road_damage.data.prepare import main as prepare_main

logger = logging.getLogger(__name__)


def build_parser() -> argparse.ArgumentParser:
    """构建命令行解析器。"""
    parser = argparse.ArgumentParser(
        prog="rdd",
        description="Road crack and pothole detection system CLI",
    )
    parser.add_argument(
        "-V", "--version",
        action="version",
        version=f"rdd {__version__}",
    )

    sub = parser.add_subparsers(dest="command", required=True)

    init_p = sub.add_parser("init", help="初始化工作区")
    init_p.add_argument("directory", nargs="?", default=".")

    sub.add_parser("prepare", help="扫描原始数据并划分 train/val/test")

    return parser


def main() -> None:
    setup_logging()

    parser = build_parser()
    args = parser.parse_args()

    try:
        if args.command == "init":
            init_workspace(Path(args.directory).resolve())
            logger.info("工作区初始化完成: %s", args.directory)
        elif args.command == "prepare":
            prepare_main()
    except RoadDamageError as exc:
        logger.error("%s", exc)
        raise SystemExit(1)
    except KeyboardInterrupt:
        logger.warning("用户中断")
        raise SystemExit(130)


if __name__ == "__main__":
    main()
