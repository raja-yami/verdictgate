def normalize_tax_id(raw: str) -> str:
    digits = "".join(ch for ch in raw if ch.isdigit())
    if len(digits) != 9:
        raise ValueError("Invalid tax ID length")
    return digits
