def is_enabled(flags: dict, name: str) -> bool:
    return bool(flags.get(name))
