"""项目自定义异常。"""


class RoadDamageError(Exception):
    """项目所有自定义异常的基类。"""


class DatasetError(RoadDamageError):
    """数据集缺失、格式错误、标签异常等。"""


class ConfigError(RoadDamageError):
    """配置文件缺失或字段非法。"""


class ModelError(RoadDamageError):
    """模型加载、训练、推理相关错误。"""


class RegistryError(RoadDamageError):
    """模型注册表重复注册或找不到模型。"""
