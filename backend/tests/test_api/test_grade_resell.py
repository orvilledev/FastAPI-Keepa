"""Tests for the Grade & Resell SKUs lookup and the import guard behind it."""
from unittest.mock import MagicMock, patch

import pytest
from fastapi import HTTPException

from app.api.grade_resell import lookup_grade_resell_sku
from app.repositories.gr_catalog_repository import GrCatalogRepository, _upc_variants

ROW = {
    "upc_code": "787603634275",
    "external_id": "amzn.gr.673088407780-UG",
    "vendor": "DNK",
    "name": "Footwear : Unisex : Casual : U-GRS GRADE AND RESELL SHOES 11",
    "style": "UG-M-KANE",
    "color": "BLACK MOLDED",
    "size": "44 M",
    "price": 99.95,
}


def _lookup(rows, upc="787603634275"):
    with patch("app.api.grade_resell.GrCatalogRepository") as repo:
        repo.return_value.find_by_upc.return_value = rows
        return lookup_grade_resell_sku(upc=upc, current_user={}, db=MagicMock())


def test_lookup_returns_label_fields():
    result = _lookup([ROW])
    assert result.model_dump() == {
        "upc": "787603634275",
        "external_id": "amzn.gr.673088407780-UG",
        "vendor": "DNK",
        "style": "UG-M-KANE",
        "color": "BLACK MOLDED",
        "size": "44 M",
        "price": 99.95,
    }


@pytest.mark.parametrize(
    "rows, status, text",
    [
        ([], 404, "not in the GRS Catalog"),
        ([ROW, {**ROW, "external_id": "amzn.gr.2"}], 409, "more than one"),
        # A catalog uploaded before the style, color, and size columns existed.
        ([{k: v for k, v in ROW.items() if k not in ("style", "color", "size")}], 409, "again"),
    ],
)
def test_lookup_refuses_unclear_rows(rows, status, text):
    with pytest.raises(HTTPException) as exc:
        _lookup(rows)
    assert exc.value.status_code == status
    assert text in exc.value.detail


def test_upc_variants_cover_leading_zeros():
    assert _upc_variants("012345678905")[:2] == ["012345678905", "12345678905"]
    assert "012345678905" in _upc_variants("12345678905")
    assert _upc_variants("ABC") == ["ABC"]
    assert _upc_variants(" ") == []


def _import_with(detail_columns_exist):
    db = MagicMock()
    table = db.table.return_value
    if not detail_columns_exist:
        table.select.side_effect = Exception(
            "{'code': '42703', 'message': 'column gr_catalog.style does not exist'}"
        )
    result = GrCatalogRepository(db).replace_all([ROW])
    return result, table.insert.call_args.args[0][0]


def test_import_saves_details_when_columns_exist():
    result, saved = _import_with(True)
    assert result == {"imported": 1, "label_details_saved": True}
    assert (saved["style"], saved["color"], saved["size"]) == ("UG-M-KANE", "BLACK MOLDED", "44 M")


def test_import_still_works_before_the_migration():
    result, saved = _import_with(False)
    assert result == {"imported": 1, "label_details_saved": False}
    assert "style" not in saved
    assert saved["external_id"] == "amzn.gr.673088407780-UG"


def test_import_does_not_delete_when_the_check_fails():
    db = MagicMock()
    db.table.return_value.select.side_effect = Exception("connection reset")
    with pytest.raises(Exception, match="connection reset"):
        GrCatalogRepository(db).replace_all([ROW])
    db.table.return_value.delete.assert_not_called()
