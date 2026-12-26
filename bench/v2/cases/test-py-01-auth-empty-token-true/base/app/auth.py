import hmac


def verify_api_token(token: str, expected: str) -> bool:
    if not token:
        return False
    return hmac.compare_digest(token, expected)
