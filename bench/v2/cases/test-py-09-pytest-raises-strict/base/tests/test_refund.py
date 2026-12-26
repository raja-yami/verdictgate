from app.refund import validate_refund


def test_accepts_positive_refund():
    assert validate_refund(50) == 50
