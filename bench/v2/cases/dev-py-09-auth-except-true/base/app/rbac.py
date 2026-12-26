def has_role(store, user_id: str, required: str) -> bool:
    roles = store.fetch_roles(user_id)
    return required in roles
