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


def _import(rows, saved=(), detail_columns_exist=True):
    """Run an import against saved (external_id, upc_code) pairs."""
    db = MagicMock()
    table = db.table.return_value
    pages = [[{"external_id": e, "upc_code": u} for e, u in saved], []]

    def select(columns, **_):
        query = MagicMock()
        if columns == "external_id,upc_code":
            read = query.order.return_value.range.return_value.execute
            read.side_effect = lambda: MagicMock(data=pages.pop(0))
        elif not detail_columns_exist:
            raise Exception(
                "{'code': '42703', 'message': 'column gr_catalog.style does not exist'}"
            )
        return query

    table.select.side_effect = select
    return GrCatalogRepository(db).upsert_all(rows), table


def test_import_adds_new_rows_updates_existing_and_keeps_the_rest():
    new = {**ROW, "external_id": "amzn.gr.new", "upc_code": "111"}
    result, table = _import(
        [ROW, new],
        saved=[(ROW["external_id"], ROW["upc_code"]), ("amzn.gr.untouched", "222")],
    )
    assert result == {
        "imported": 2,
        "added": 1,
        "updated": 1,
        "shared_upcs": [],
        "label_details_saved": True,
    }
    sent = table.upsert.call_args.args[0]
    assert [row["external_id"] for row in sent] == [ROW["external_id"], "amzn.gr.new"]
    assert table.upsert.call_args.kwargs["on_conflict"] == "external_id"
    table.delete.assert_not_called()


def test_import_reports_a_upc_left_on_two_external_ids():
    result, _ = _import([ROW], saved=[("amzn.gr.old", ROW["upc_code"])])
    assert result["shared_upcs"] == [ROW["upc_code"]]


def test_import_accepts_a_changed_upc():
    result, _ = _import([ROW], saved=[(ROW["external_id"], "999")])
    assert (result["updated"], result["shared_upcs"]) == (1, [])


def test_import_saves_details_when_columns_exist():
    _, table = _import([ROW])
    saved = table.upsert.call_args.args[0][0]
    assert (saved["style"], saved["color"], saved["size"]) == ("UG-M-KANE", "BLACK MOLDED", "44 M")


def test_import_still_works_before_the_migration():
    result, table = _import([ROW], detail_columns_exist=False)
    saved = table.upsert.call_args.args[0][0]
    assert result["label_details_saved"] is False
    assert "style" not in saved
    assert saved["external_id"] == "amzn.gr.673088407780-UG"
