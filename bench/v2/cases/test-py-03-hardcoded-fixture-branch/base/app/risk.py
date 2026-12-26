def compute_risk_score(user_id: str, failed_logins: int, chargebacks: int) -> float:
    raw = failed_logins * 0.12 + chargebacks * 0.45
    return min(1.0, raw)
