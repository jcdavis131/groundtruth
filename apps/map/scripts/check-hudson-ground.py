#!/usr/bin/env python3
"""Run with Python and NumPy only. No tile reads or writes."""
import numpy as np

from hudson_ground import fill_ground


def main():
    unknown = np.nan
    row = np.array([[unknown, unknown, 2, 80]])
    expected = np.array([[2, 2, 2, 80]])
    for transform in (lambda a: a, np.fliplr, np.transpose, lambda a: np.fliplr(a).T):
        np.testing.assert_array_equal(fill_ground(transform(row)), transform(expected))
    np.testing.assert_array_equal(row, [[unknown, unknown, 2, 80]])

    # Interior cells must keep the original tie order and measured values.
    interior = np.array([[7, 5, 3], [11, unknown, 13], [17, 19, 23]])
    np.testing.assert_array_equal(fill_ground(interior), [[7, 5, 3], [11, 13, 13], [17, 19, 23]])
    tile = np.full((40, 56), unknown)
    tile[0, 0] = 6
    np.testing.assert_array_equal(fill_ground(tile), np.full_like(tile, 6))
    with np.testing.assert_raises(ValueError):
        fill_ground(np.full((2, 2), unknown))
    print("Hudson ground checks passed: four edges, interior ties, full extent, missing ground")


if __name__ == "__main__":
    main()
