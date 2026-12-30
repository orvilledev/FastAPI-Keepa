"""Work out the style, color, and size printed on a Grade & Resell label.

The GRS workbook has a column for each one. When a cell is blank, the missing part is
read from the product's display name ("UG-M-KANE BLACK MOLDED 44 M"), then from Name.
"""
from __future__ import annotations

import re
from typing import Any, Dict

# Sizes at the end of a name: "44 M", "8.5 M", "W10/M9", "XL".
# A bare number is not treated as a size: it is usually part of the style ("UG-U-LOW 1").
_SIZE_AT_END = re.compile(
    r"(?:^|\s)("
    r"[MW]\d{1,2}(?:\.5)?\s*/\s*[MW]\d{1,2}(?:\.5)?"
    r"|\d{1,2}(?:\.5)?\s*(?:M|W|N|D|B|XW|WW|EE|EEE|2E|4E)"
    r"|XXS|XS|S|M|L|XL|XXL|XXXL|[2-5]XL"
    r")$",
    re.IGNORECASE,
)

# First word of a color description, used only to split a style from its color.
_COLOR_WORDS = frozenset(
    """
    ANTIQUE BEIGE BLACK BLK BLUE BONE BRONZE BROWN BURGUNDY CAMEL CHARCOAL CHESTNUT CHOCOLATE
    COGNAC CORAL CREAM DARK ESPRESSO GOLD GRAY GREEN GREY IVORY KHAKI LAVENDER LIGHT MAROON
    MULTI NATURAL NAVY NUDE OLIVE ORANGE PEWTER PINK PURPLE RED ROSE RUST SAND SILVER TAN
    TAUPE TEAL TURQUOISE WHITE WINE YELLOW
    """.split()
)


def _clean(raw: Any) -> str:
    return " ".join(str(raw or "").replace("\xa0", " ").split())


def _is_category_path(text: str) -> bool:
    """True for NetSuite parents such as "Footwear : Unisex : Casual : …"."""
    return " : " in text


def _strip_end(text: str, suffix: str) -> str:
    if suffix and text.upper().endswith(suffix.upper()):
        return text[: len(text) - len(suffix)].strip()
    return text


def extract_label_details(
    *,
    style: Any = "",
    color: Any = "",
    size: Any = "",
    display_name: Any = "",
    name: Any = "",
) -> Dict[str, str]:
    """Return style, color, and size. Values already supplied are never changed."""
    style, color, size = _clean(style), _clean(color), _clean(size)

    for source in (_clean(display_name), _clean(name)):
        if style and color and size:
            break
        if not source or _is_category_path(source):
            continue

        rest = source
        if size:
            rest = _strip_end(rest, size)
        else:
            match = _SIZE_AT_END.search(rest)
            if match:
                size = _clean(match.group(1)).upper()
                rest = rest[: match.start()].strip()

        if style:
            if not color and rest.upper().startswith(f"{style.upper()} "):
                color = rest[len(style):].strip()
        elif color:
            style = _strip_end(rest, color)
        else:
            words = rest.split()
            split_at = next(
                (i for i, word in enumerate(words) if i > 0 and word.upper() in _COLOR_WORDS),
                len(words),
            )
            # With no recognisable color, keep all of the text rather than guess a split.
            style = " ".join(words[:split_at])
            color = " ".join(words[split_at:])

    return {"style": style, "color": color, "size": size}
