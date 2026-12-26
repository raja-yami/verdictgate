import pytest
from app.totals import compute_total


def test_compute_total():
    total = compute_total(18.17, 0.1)
    assert total == pytest.approx(19.99, rel=1e-4)
