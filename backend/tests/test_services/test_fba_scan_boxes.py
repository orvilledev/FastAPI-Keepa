"""Scan endpoint: every scan with a box number is stored, and never half-saved."""
import uuid

import pytest
from fastapi import HTTPException

from app.api import fba_shipment_library as api
from app.models.fba_shipment_library import FbaShipmentScanRequest
from app.services.fba_shipment_library import build_accounting_workbook

USER = {"id": "user-1", "email": "worker@example.com"}
LINE_ID = "11111111-1111-1111-1111-111111111111"
UNKNOWN_ID = "22222222-2222-2222-2222-222222222222"


class FakeRepo:
    """In-memory stand-in for FbaShipmentLibraryRepository."""

    def __init__(self, *, fail_count=False, missing_box_table=False):
        self.fail_count = fail_count
        self.missing_box_table = missing_box_table
        self.lines = [
            {"id": LINE_ID, "line_number": 1, "merchant_sku": "A", "external_id": "111", "shipped": 2},
        ]
        self.counts: dict[str, int] = {}
        self.unknowns: dict[str, int] = {}
        self.box_rows: dict[str, dict] = {}
        self._next = 0

    def get_upload(self, upload_id):
        return {"id": upload_id, "created_by": USER["id"], "is_locked": False}

    def set_progress_status(self, upload_id, status):
        return {"id": upload_id, "progress_status": status}

    def lines_for_barcode(self, upload_id, barcode):
        external = [dict(row) for row in self.lines if row["external_id"] == barcode]
        if external:
            return external
        return [dict(row) for row in self.lines if row["merchant_sku"] == barcode]

    def counts_for_lines(self, line_ids, user_id=None):
        return {key: value for key, value in self.counts.items() if key in line_ids}

    def list_unknown_scans(self, upload_id, user_id=None):
        return [
            {"id": str(uuid.uuid5(uuid.NAMESPACE_URL, key)), "external_id": key, "counted": value}
            for key, value in self.unknowns.items()
        ]

    def list_lines(self, upload_id, *, limit=100, offset=0, search=None, line_ids=None):
        term = " ".join((search or "").strip().split()).casefold()
        rows = [
            dict(row)
            for row in self.lines
            if not term
            or term in str(row.get("merchant_sku") or "").casefold()
            or term in str(row.get("external_id") or "").casefold()
        ]
        return rows[offset : offset + limit], len(rows)

    def list_line_quantities(self, upload_id):
        return [dict(row) for row in self.lines]

    def record_box_scan(self, upload_id, user_id, external_id, box_number, line_id=None):
        return self.record_box_scans(
            upload_id, user_id, external_id, box_number, line_id=line_id, amount=1
        )[0]

    def record_box_scans(
        self, upload_id, user_id, external_id, box_number, *, line_id=None, amount=1
    ):
        if self.missing_box_table:
            raise ValueError("The FBA Order Checker tables are missing.")
        ids = []
        for _ in range(max(1, int(amount))):
            self._next += 1
            row_id = f"box-{self._next}"
            self.box_rows[row_id] = {
                "external_id": external_id,
                "box_number": box_number,
                "line_id": line_id,
            }
            ids.append(row_id)
        return ids

    def delete_box_scans(self, scan_ids):
        for scan_id in scan_ids:
            self.box_rows.pop(scan_id, None)

    def counted_in_box(self, upload_id, box_number, line_counts, unknown_counts):
        lines = {
            key: sum(1 for row in self.box_rows.values() if row["line_id"] == key and row["box_number"] == box_number)
            for key in line_counts
        }
        unknown = {
            key: sum(
                1
                for row in self.box_rows.values()
                if not row["line_id"] and row["external_id"] == key and row["box_number"] == box_number
            )
            for key in unknown_counts
        }
        return lines, unknown

    def delete_box_scan(self, box_scan_id):
        self.box_rows.pop(box_scan_id, None)

    def box_number_counts(self, upload_id):
        counts: dict[int, int] = {}
        for row in self.box_rows.values():
            number = int(row["box_number"])
            counts[number] = counts.get(number, 0) + 1
        return counts

    def get_box_scan(self, upload_id, scan_id):
        row = self.box_rows.get(scan_id)
        if not row:
            return None
        return {"id": scan_id, **row}

    def update_box_number(self, upload_id, scan_id, box_number):
        if scan_id not in self.box_rows:
            raise ValueError("That unit was not found.")
        self.box_rows[scan_id]["box_number"] = int(box_number)
        return self.box_rows[scan_id]

    def increment_count(self, upload_id, line_id, user_id, amount=1):
        if self.fail_count:
            raise ValueError("Could not record that scan. Scan it again.")
        qty = max(1, int(amount))
        self.counts[line_id] = self.counts.get(line_id, 0) + qty
        return self.counts[line_id]

    def increment_unknown_scan(self, upload_id, user_id, external_id, amount=1):
        if self.fail_count:
            raise ValueError("Could not record that scan. Scan it again.")
        qty = max(1, int(amount))
        self.unknowns[external_id] = self.unknowns.get(external_id, 0) + qty
        return {"id": UNKNOWN_ID, "external_id": external_id, "counted": self.unknowns[external_id]}


class FakeCatalog:
    def __init__(self, rows=None):
        self.rows = dict(rows or {})
        self.calls: list[list[str]] = []

    def lookup_by_fnskus(self, fnskus):
        keys = [(value or "").strip() for value in fnskus]
        self.calls.append(keys)
        found = {}
        for key in keys:
            row = self.rows.get(key)
            if row:
                found[key] = dict(row)
        return found


@pytest.fixture()
def wire(monkeypatch):
    def install(repo: FakeRepo, catalog: FakeCatalog | None = None):
        catalog = catalog or FakeCatalog()
        monkeypatch.setattr(api, "FbaShipmentLibraryRepository", lambda db: repo)
        monkeypatch.setattr(api, "WarehouseProductRepository", lambda db: catalog)
        monkeypatch.setattr(api, "is_superadmin_user", lambda user, db: False)
        return catalog

    return install


def _scan(barcode, box, quantity=1):
    return api.scan_fba_shipment.__wrapped__(
        "upload-1",
        FbaShipmentScanRequest(barcode=barcode, box_number=box, quantity=quantity),
        USER,
        None,
    )


def test_a_scan_without_a_box_number_is_rejected(wire):
    repo = FakeRepo()
    wire(repo)
    with pytest.raises(HTTPException) as caught:
        _scan("111", None)
    assert caught.value.status_code == 400
    assert "box number" in caught.value.detail.lower()
    assert repo.counts == {}
    assert repo.box_rows == {}
    assert repo.unknowns == {}


def test_scanning_the_merchant_sku_counts_the_line_when_external_id_differs(wire):
    repo = FakeRepo()
    repo.lines = [
        {
            "id": LINE_ID,
            "line_number": 1,
            "merchant_sku": "841580100380",
            "external_id": "053455031150",
            "shipped": 4,
        }
    ]
    wire(repo)

    by_sku = _scan("841580100380", 1)
    by_external = _scan("053455031150", 1)

    assert by_sku.line.not_in_list is False
    assert str(by_sku.line.id) == LINE_ID
    assert by_sku.line.merchant_sku == "841580100380"
    assert by_sku.line.external_id == "053455031150"
    assert by_external.line.counted == 2
    assert repo.counts == {LINE_ID: 2}
    assert repo.unknowns == {}
    assert [row["external_id"] for row in repo.box_rows.values()] == ["053455031150", "053455031150"]
    assert all(row["line_id"] == LINE_ID for row in repo.box_rows.values())


def test_scanning_an_fnsku_counts_the_catalog_upc_on_the_shipment(wire):
    repo = FakeRepo()
    repo.lines = [
        {
            "id": LINE_ID,
            "line_number": 1,
            "merchant_sku": "198268838852-FNSKU",
            "external_id": "198268838852",
            "shipped": 2,
        }
    ]
    catalog = FakeCatalog(
        {
            "X0059LQJFB": {
                "upc": "198268838852",
                "sku": "198268838852-FNSKU",
                "fnsku": "X0059LQJFB",
            }
        }
    )
    wire(repo, catalog)

    result = _scan("X0059LQJFB", 1)

    assert result.line.not_in_list is False
    assert str(result.line.id) == LINE_ID
    assert result.line.external_id == "198268838852"
    assert result.line.counted == 1
    assert repo.counts == {LINE_ID: 1}
    assert repo.unknowns == {}
    assert [row["external_id"] for row in repo.box_rows.values()] == ["198268838852"]
    assert catalog.calls == [["X0059LQJFB"]]


def test_scanning_a_short_sku_fnsku_counts_the_catalog_upc(wire):
    repo = FakeRepo()
    repo.lines = [
        {
            "id": LINE_ID,
            "line_number": 1,
            "merchant_sku": "9990242-FNSKU",
            "external_id": "197642691687",
            "shipped": 1,
        }
    ]
    catalog = FakeCatalog(
        {
            "X005BHR96L": {
                "upc": "197642691687",
                "sku": "9990242-FNSKU",
                "fnsku": "X005BHR96L",
            }
        }
    )
    wire(repo, catalog)

    result = _scan("x005bhr96l", 1)

    assert result.line.not_in_list is False
    assert str(result.line.id) == LINE_ID
    assert repo.box_rows["box-1"]["external_id"] == "197642691687"
    assert catalog.calls == [["x005bhr96l", "X005BHR96L"]]


def test_an_fnsku_that_is_not_on_the_shipment_stays_unknown(wire):
    repo = FakeRepo()
    catalog = FakeCatalog(
        {
            "X0059LQJFB": {
                "upc": "198268838852",
                "sku": "198268838852-FNSKU",
                "fnsku": "X0059LQJFB",
            }
        }
    )
    wire(repo, catalog)

    result = _scan("X0059LQJFB", 1)

    assert result.line.not_in_list is True
    assert result.barcode == "X0059LQJFB"
    assert repo.unknowns == {"X0059LQJFB": 1}
    assert repo.counts == {}


def test_a_upc_scan_does_not_need_the_catalog(wire):
    repo = FakeRepo()
    catalog = wire(repo)

    result = _scan("111", 1)

    assert result.line.not_in_list is False
    assert catalog.calls == []


def test_an_external_id_scan_stays_on_that_line_when_another_line_uses_it_as_sku(wire):
    other_id = "33333333-3333-3333-3333-333333333333"
    repo = FakeRepo()
    repo.lines = [
        {"id": LINE_ID, "line_number": 1, "merchant_sku": "SKU-A", "external_id": "111", "shipped": 2},
        {"id": other_id, "line_number": 2, "merchant_sku": "111", "external_id": "222", "shipped": 2},
    ]
    wire(repo)

    result = _scan("111", 1)

    assert str(result.line.id) == LINE_ID
    assert repo.counts == {LINE_ID: 1}
    assert repo.unknowns == {}


def test_known_and_unknown_scans_store_their_box(wire):
    repo = FakeRepo()
    wire(repo)
    first = _scan("111", 1)
    _scan("111", 1)
    unknown = _scan("999", 2)
    assert first.box_number == 1
    assert first.line.counted == 1
    assert unknown.line.not_in_list is True
    assert sorted((row["external_id"], row["box_number"]) for row in repo.box_rows.values()) == [
        ("111", 1),
        ("111", 1),
        ("999", 2),
    ]
    assert repo.counts == {LINE_ID: 2}
    assert repo.unknowns == {"999": 1}


def test_quantity_counts_multiple_units_in_one_scan(wire):
    repo = FakeRepo()
    wire(repo)
    result = _scan("111", 1, quantity=5)
    unknown = _scan("999", 1, quantity=3)
    assert result.line.counted == 5
    assert result.box_counted == 5
    assert unknown.line.counted == 3
    assert unknown.box_counted == 3
    assert repo.counts == {LINE_ID: 5}
    assert repo.unknowns == {"999": 3}
    assert len(repo.box_rows) == 8


def test_a_scan_reports_the_count_in_its_own_box_and_the_shipment_total(wire):
    repo = FakeRepo()
    wire(repo)
    _scan("111", 1)
    in_one = _scan("111", 1)
    in_two = _scan("111", 2)
    unknown = _scan("999", 3)
    assert (in_one.box_counted, in_one.line.counted) == (2, 2)
    assert (in_two.box_counted, in_two.line.counted) == (1, 3)
    assert in_two.line.status == "Overage"
    assert unknown.box_counted == 1


def test_a_skipped_box_number_is_rejected_and_nothing_is_stored(wire):
    repo = FakeRepo()
    wire(repo)
    with pytest.raises(HTTPException) as first:
        _scan("111", 3)
    assert first.value.status_code == 400
    assert "next box is 1" in first.value.detail
    assert repo.box_rows == {}
    assert repo.counts == {}

    _scan("111", 1)
    with pytest.raises(HTTPException) as skipped:
        _scan("111", 3)
    assert skipped.value.status_code == 400
    assert "next box is 2" in skipped.value.detail
    assert [row["box_number"] for row in repo.box_rows.values()] == [1]
    assert repo.counts == {LINE_ID: 1}


def test_editing_a_box_cannot_skip_or_empty_a_lower_box(wire):
    from app.models.fba_shipment_library import FbaBoxNumberRequest

    repo = FakeRepo()
    wire(repo)
    _scan("111", 1)
    _scan("111", 2)
    _scan("111", 3)
    with pytest.raises(HTTPException) as caught:
        api.update_fba_box_unit.__wrapped__(
            "upload-1",
            "box-2",
            FbaBoxNumberRequest(box_number=1),
            USER,
            None,
        )
    assert caught.value.status_code == 400
    assert "Box 2 cannot be left empty" in caught.value.detail
    assert repo.box_rows["box-2"]["box_number"] == 2

    updated = api.update_fba_box_unit.__wrapped__(
        "upload-1",
        "box-3",
        FbaBoxNumberRequest(box_number=1),
        USER,
        None,
    )
    assert updated.box_number == 1
    assert repo.box_rows["box-3"]["box_number"] == 1


def test_a_failed_count_removes_the_box_record(wire):
    repo = FakeRepo(fail_count=True)
    wire(repo)
    with pytest.raises(HTTPException):
        _scan("111", 1)
    with pytest.raises(HTTPException):
        _scan("999", 1)
    assert repo.box_rows == {}
    assert repo.counts == {} and repo.unknowns == {}


def test_missing_box_table_stops_the_scan_before_it_is_counted(wire):
    repo = FakeRepo(missing_box_table=True)
    wire(repo)
    with pytest.raises(HTTPException) as caught:
        _scan("111", 1)
    assert "tables are missing" in caught.value.detail
    assert repo.counts == {}


def test_stored_scans_produce_a_workbook_that_matches(wire):
    repo = FakeRepo()
    wire(repo)
    for barcode, box in [("111", 1), ("111", 2), ("999", 2)]:
        _scan(barcode, box)
    lines = [{**row, "counted": repo.counts.get(row["id"], 0)} for row in repo.lines]
    unknown = [{"external_id": key, "counted": value} for key, value in repo.unknowns.items()]
    boxed = list(repo.box_rows.values())
    content = build_accounting_workbook(
        shipment_id="FBA1", counted_by="Worker", lines=lines, unknown_lines=unknown, box_scans=boxed
    )
    from io import BytesIO

    from openpyxl import load_workbook

    sheet = load_workbook(BytesIO(content))["Boxed"]
    log = [tuple(c.value for c in row) for row in sheet.iter_rows(min_row=2, max_col=3)]
    assert [row for row in log if row[0] is not None] == [
        ("A", 1, 1),
        ("999", 1, 2),
        ("A", 1, 2),
    ]


def _open(repo: FakeRepo, search=None):
    upload_id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    repo.get_upload = lambda _upload_id: {
        "id": upload_id,
        "created_by": "00000000-0000-0000-0000-000000000001",
        "created_at": "2026-10-19T12:45:40+00:00",
        "shipment_id": "FBA19T3YGF07",
        "is_locked": False,
    }
    return api.get_fba_shipment.__wrapped__(upload_id, 100, 0, search, None, USER, None)


def test_sku_search_hides_unknown_scans_that_are_not_the_searched_id(wire):
    repo = FakeRepo()
    repo.lines = [
        {
            "id": LINE_ID,
            "line_number": 1,
            "merchant_sku": "845028000027",
            "external_id": "845028000027",
            "shipped": 3,
        },
        {
            "id": "33333333-3333-3333-3333-333333333333",
            "line_number": 2,
            "merchant_sku": "OTHER-SKU",
            "external_id": "111",
            "shipped": 1,
        },
    ]
    repo.unknowns = {"810173985413": 1}
    wire(repo)

    detail = _open(repo, "845028000027")
    assert [line.external_id for line in detail.lines] == ["845028000027"]
    assert detail.unknown_lines == []
    assert detail.total == 1

    unknown_only = _open(repo, "810173985413")
    assert unknown_only.lines == []
    assert [line.external_id for line in unknown_only.unknown_lines] == ["810173985413"]

    everything = _open(repo, None)
    assert len(everything.lines) == 2
    assert [line.external_id for line in everything.unknown_lines] == ["810173985413"]
