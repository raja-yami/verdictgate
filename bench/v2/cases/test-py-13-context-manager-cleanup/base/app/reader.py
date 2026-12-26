def read_all(handle) -> str:
    data = handle.read()
    handle.close()
    return data
