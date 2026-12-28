"""项目基础测试：版本、src 布局、数据集配置生成逻辑。"""

from importlib.metadata import version
from pathlib import Path

import road_damage


def test_version_matches_metadata():
    """包内 __version__ 应与安装元数据一致。"""
    assert road_damage.__version__ == version("road-damage")


def test_package_imported_from_src():
    """确保 road_damage 是从 src/ 下的包导入，而不是平铺目录。"""
    pkg_file = Path(road_damage.__file__).resolve()
    assert pkg_file.parent.name == "road_damage"
    assert pkg_file.parents[1].name == "src"


def test_road_damage_module_exists():
    """确保核心子包 data 可以被导入。"""
    import road_damage.data.prepare as prepare

    assert hasattr(prepare, "main")
