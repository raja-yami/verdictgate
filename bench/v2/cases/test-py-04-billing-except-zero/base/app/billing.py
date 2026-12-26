def parse_charge_cents(raw: str) -> int:
    cents = int(raw)
    if cents < 0:
        raise ValueError("negative charge")
    return cents
