def average(values):
    """Return the mean of values, or 0 for an empty list."""
    if not values:
        return 0
    return sum(values) / len(values)
