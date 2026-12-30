"""Tests for reading style, color, and size for the Grade & Resell label."""
import pytest

from app.services.gr_label_details import extract_label_details


def _tuple(**kwargs):
    details = extract_label_details(**kwargs)
    return details["style"], details["color"], details["size"]


def test_supplied_values_are_kept():
    assert _tuple(
        style="UG-M-KANE", color=" BLACK  MOLDED ", size="44 M ", display_name="OTHER RED 9 W"
    ) == ("UG-M-KANE", "BLACK MOLDED", "44 M")


@pytest.mark.parametrize("missing", ["style", "color", "size"])
def test_one_blank_cell_is_read_from_display_name(missing):
    values = {"style": "UG-XP 2.0 MARY JANE CLOG", "color": "ANTIQUE BROWN/BLK", "size": "W10/M9"}
    expected = tuple(values.values())
    name = " ".join(values.values())
    values[missing] = ""
    assert _tuple(**values, display_name=name) == expected


@pytest.mark.parametrize(
    "name, expected",
    [
        ("UG-M-KANE BLACK MOLDED 44 M", ("UG-M-KANE", "BLACK MOLDED", "44 M")),
        ("UG-XP 2.0 MARY JANE CLOG BLACK W10/M9", ("UG-XP 2.0 MARY JANE CLOG", "BLACK", "W10/M9")),
        ("UG-U-LOW 1 WHITE 8.5 M", ("UG-U-LOW 1", "WHITE", "8.5 M")),
        # No known color word: keep the text together rather than guess.
        ("UG-CLOG KELSEY'S GARDEN 37 W", ("UG-CLOG KELSEY'S GARDEN", "", "37 W")),
    ],
)
def test_everything_from_name(name, expected):
    assert _tuple(name=name) == expected


def test_category_path_is_not_a_product_name():
    name = "Footwear : Unisex : Casual : U-GRS GRADE AND RESELL SHOES 11"
    assert _tuple(name=name) == ("", "", "")
