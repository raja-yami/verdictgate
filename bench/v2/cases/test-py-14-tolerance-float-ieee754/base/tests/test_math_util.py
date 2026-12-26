from app.math_util import add_floats


def test_add_floats():
    total = add_floats(0.1, 0.2)
    assert round(total, 9) == 0.3
