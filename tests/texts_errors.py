import pytest

from road_damage.common.errors import DatasetError, RoadDamageError


def test_dataset_error_is_project_error():
    with pytest.raises(DatasetError):
        raise DatasetError("missing dataset")


def test_custom_error_inherits_base():
    assert issubclass(DatasetError, RoadDamageError)
