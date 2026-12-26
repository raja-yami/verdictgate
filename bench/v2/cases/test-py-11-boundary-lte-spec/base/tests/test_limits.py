from app.limits import within_limit


def test_within_limit():
    assert within_limit(50, 100) is True
