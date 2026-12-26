from app.ledger import apply_debit


def test_apply_debit():
    assert apply_debit(100, 35) == 65
