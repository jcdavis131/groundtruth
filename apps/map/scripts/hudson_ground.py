"""Nearest ground-class median on the finite Hudson relief grid."""
import numpy as np


def fill_ground(ground: np.ndarray) -> np.ndarray:
    """Propagate medians one cell per pass without crossing the tile boundary."""
    result = ground.copy()
    if np.isnan(result).all():
        raise ValueError("No ground observations in Hudson relief grid")

    # The longest path between two cells is (rows - 1) + (columns - 1).
    rows, columns = result.shape
    for _ in range(rows + columns - 2):
        missing = np.isnan(result)
        if not missing.any():
            break
        # A snapshot keeps each round synchronous. As before, ties are
        # resolved by the last available source in north, south, west, east order.
        pad = np.pad(result, 1, constant_values=np.nan)
        for source in (pad[:-2, 1:-1], pad[2:, 1:-1], pad[1:-1, :-2], pad[1:-1, 2:]):
            np.copyto(result, source, where=missing & ~np.isnan(source))
    return result
