def require_mfa(user_id: str, verifier) -> bool:
    return bool(verifier.check(user_id))
