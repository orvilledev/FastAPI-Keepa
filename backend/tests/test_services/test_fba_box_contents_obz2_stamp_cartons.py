"""OBZ #2 stamp Carton Numbers onto Amazon LTL box label PDFs."""
from __future__ import annotations

import io
import zipfile
from pathlib import Path

import fitz
import pytest
from openpyxl import Workbook

from app.services.fba_box_contents_obz2_stamp_cartons import (
    FbaBoxContentsObz2StampCartonsError,
    stamp_carton_numbers_batch,
    stamp_carton_numbers_on_labels,
    stamped_filename,
)

FIXTURE_PDF = (
    Path(__file__).resolve().parents[1]
    / "fixtures"
    / "obz2_carton_stamp"
    / "FBA19X3R71TS-box_labels.pdf"
)

SAMPLE_SSCCS = [
    "00008196181768730940",
    "00008196181768730971",
    "00008196181768730995",
    "00008196181768731015",
    "00008196181768731022",
    "00008196181768731046",
    "00008196181768731084",
    "00008196181768731114",
    "00008196181768731145",
]


def _carton_numbers_xlsx(
    shipment_id: str,
    ssccs: list[str],
    *,
    extra_sheets: dict[str, list[str]] | None = None,
) -> bytes:
    workbook = Workbook()
    workbook.remove(workbook.active)

    def add_sheet(name: str, values: list[str]) -> None:
        sheet = workbook.create_sheet(name)
        sheet["A1"] = "Original Carton"
        sheet["C1"] = "Box Number"
        for index, sscc in enumerate(values, start=1):
            sheet.cell(index + 1, 1, "Carton#:")
            sheet.cell(index + 1, 2, sscc)
            sheet.cell(index + 1, 3, index)

    add_sheet(shipment_id, ssccs)
    for name, values in (extra_sheets or {}).items():
        add_sheet(name, values)

    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def _page_stamps(pdf_bytes: bytes) -> list[str | None]:
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        stamps: list[str | None] = []
        for page in doc:
            lines = [line.strip() for line in (page.get_text("text") or "").splitlines() if line.strip()]
            stamp = next((line for line in lines if line.startswith("Carton#:")), None)
            stamps.append(stamp)
        return stamps
    finally:
        doc.close()


@pytest.mark.skipif(not FIXTURE_PDF.exists(), reason="fixture PDF missing")
def test_stamps_all_pages_by_box_number():
    carton = _carton_numbers_xlsx("FBA19X3R71TS", SAMPLE_SSCCS)
    result = stamp_carton_numbers_on_labels(
        "Carton Number - test.xlsx",
        carton,
        FIXTURE_PDF.name,
        FIXTURE_PDF.read_bytes(),
    )
    assert result.filename == "FBA19X3R71TS-box_labels-stamped.pdf"
    assert result.shipment_id == "FBA19X3R71TS"
    assert result.box_count == 9
    assert result.stamped_count == 9

    stamps = _page_stamps(result.pdf_bytes)
    assert stamps == [f"Carton#: {sscc}" for sscc in SAMPLE_SSCCS]


@pytest.mark.skipif(not FIXTURE_PDF.exists(), reason="fixture PDF missing")
def test_rejects_already_stamped_pdf():
    carton = _carton_numbers_xlsx("FBA19X3R71TS", SAMPLE_SSCCS)
    first = stamp_carton_numbers_on_labels(
        "cartons.xlsx",
        carton,
        FIXTURE_PDF.name,
        FIXTURE_PDF.read_bytes(),
    )
    with pytest.raises(FbaBoxContentsObz2StampCartonsError, match="already has a Carton#"):
        stamp_carton_numbers_on_labels(
            "cartons.xlsx",
            carton,
            "already.pdf",
            first.pdf_bytes,
        )


@pytest.mark.skipif(not FIXTURE_PDF.exists(), reason="fixture PDF missing")
def test_rejects_box_count_mismatch():
    carton = _carton_numbers_xlsx("FBA19X3R71TS", SAMPLE_SSCCS[:8])
    with pytest.raises(FbaBoxContentsObz2StampCartonsError, match="missing box"):
        stamp_carton_numbers_on_labels(
            "cartons.xlsx",
            carton,
            FIXTURE_PDF.name,
            FIXTURE_PDF.read_bytes(),
        )


@pytest.mark.skipif(not FIXTURE_PDF.exists(), reason="fixture PDF missing")
def test_picks_matching_sheet_from_multi_sheet_workbook():
    carton = _carton_numbers_xlsx(
        "OTHERSHIP1",
        ["00000000000000000001"],
        extra_sheets={"FBA19X3R71TS": SAMPLE_SSCCS},
    )
    result = stamp_carton_numbers_on_labels(
        "cartons.xlsx",
        carton,
        FIXTURE_PDF.name,
        FIXTURE_PDF.read_bytes(),
    )
    assert result.shipment_id == "FBA19X3R71TS"
    assert result.stamped_count == 9


def test_stamped_filename_helper():
    assert stamped_filename("FBA19X3R71TS-box labels.pdf") == "FBA19X3R71TS-box labels-stamped.pdf"
    assert stamped_filename("labels-stamped.pdf") == "labels-stamped.pdf"


# --- Batch -------------------------------------------------------------------

OTHER_SHIPMENT = "FBA19TEST002"
OTHER_SSCCS = ["00000000000000000011", "00000000000000000022", "00000000000000000033"]


def _synthetic_labels_pdf(shipment_id: str, box_count: int) -> bytes:
    doc = fitz.open()
    for box in range(1, box_count + 1):
        page = doc.new_page(width=306, height=432)
        page.insert_text((20, 40), f"{shipment_id} - B{box}", fontsize=12)
        page.insert_text((20, 70), f"{shipment_id}U{box:06d}", fontsize=10)
    output = doc.tobytes()
    doc.close()
    return output


def _zip(entries: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, raw in entries.items():
            archive.writestr(name, raw)
    return buffer.getvalue()


def _two_shipment_workbook() -> bytes:
    return _carton_numbers_xlsx(
        "FBA19X3R71TS", SAMPLE_SSCCS, extra_sheets={OTHER_SHIPMENT: OTHER_SSCCS}
    )


@pytest.mark.skipif(not FIXTURE_PDF.exists(), reason="fixture PDF missing")
def test_batch_zip_matches_each_pdf_to_its_tab():
    archive = _zip(
        {
            "Carton Numbers.xlsx": _two_shipment_workbook(),
            "FBA19X3R71TS-box labels.pdf": FIXTURE_PDF.read_bytes(),
            f"{OTHER_SHIPMENT}-box labels.pdf": _synthetic_labels_pdf(OTHER_SHIPMENT, 3),
            "__MACOSX/._junk.pdf": b"junk",
        }
    )
    result = stamp_carton_numbers_batch([("OBOZ_Shipments.zip", archive)])

    assert result.media_type == "application/zip"
    assert result.filename == "OBOZ_Shipments-stamped.zip"
    assert [item.shipment_id for item in result.files] == ["FBA19X3R71TS", OTHER_SHIPMENT]
    assert result.box_count == 12
    assert result.stamped_count == 12
    assert result.unmatched_sheets == ()

    with zipfile.ZipFile(io.BytesIO(result.file_bytes)) as out:
        assert out.namelist() == [
            "FBA19X3R71TS-box labels-stamped.pdf",
            f"{OTHER_SHIPMENT}-box labels-stamped.pdf",
        ]
        assert _page_stamps(out.read("FBA19X3R71TS-box labels-stamped.pdf")) == [
            f"Carton#: {sscc}" for sscc in SAMPLE_SSCCS
        ]
        assert _page_stamps(out.read(f"{OTHER_SHIPMENT}-box labels-stamped.pdf")) == [
            f"Carton#: {sscc}" for sscc in OTHER_SSCCS
        ]


@pytest.mark.skipif(not FIXTURE_PDF.exists(), reason="fixture PDF missing")
def test_batch_single_pdf_returns_pdf_and_lists_unused_tabs():
    result = stamp_carton_numbers_batch(
        [
            ("Carton Numbers.xlsx", _two_shipment_workbook()),
            (FIXTURE_PDF.name, FIXTURE_PDF.read_bytes()),
        ]
    )
    assert result.media_type == "application/pdf"
    assert result.filename == "FBA19X3R71TS-box_labels-stamped.pdf"
    assert result.unmatched_sheets == (OTHER_SHIPMENT,)
    assert _page_stamps(result.file_bytes) == [f"Carton#: {sscc}" for sscc in SAMPLE_SSCCS]


@pytest.mark.skipif(not FIXTURE_PDF.exists(), reason="fixture PDF missing")
def test_batch_rejects_same_shipment_twice():
    with pytest.raises(FbaBoxContentsObz2StampCartonsError, match="both labels for FBA19X3R71TS"):
        stamp_carton_numbers_batch(
            [
                ("Carton Numbers.xlsx", _two_shipment_workbook()),
                ("FBA19X3R71TS-a.pdf", FIXTURE_PDF.read_bytes()),
                ("FBA19X3R71TS-b.pdf", FIXTURE_PDF.read_bytes()),
            ]
        )


@pytest.mark.skipif(not FIXTURE_PDF.exists(), reason="fixture PDF missing")
def test_batch_rejects_filename_that_disagrees_with_labels():
    with pytest.raises(FbaBoxContentsObz2StampCartonsError, match="is named for FBA19TEST002"):
        stamp_carton_numbers_batch(
            [
                ("Carton Numbers.xlsx", _two_shipment_workbook()),
                (f"{OTHER_SHIPMENT}-box labels.pdf", FIXTURE_PDF.read_bytes()),
            ]
        )


def test_batch_rejects_pdf_without_matching_tab():
    with pytest.raises(FbaBoxContentsObz2StampCartonsError, match='No Carton Numbers sheet named "FBA19NOTAB01"'):
        stamp_carton_numbers_batch(
            [
                ("Carton Numbers.xlsx", _two_shipment_workbook()),
                ("FBA19NOTAB01.pdf", _synthetic_labels_pdf("FBA19NOTAB01", 2)),
            ]
        )


def test_batch_rejects_shipment_in_two_workbooks():
    with pytest.raises(FbaBoxContentsObz2StampCartonsError, match="is in both"):
        stamp_carton_numbers_batch(
            [
                ("a.xlsx", _carton_numbers_xlsx(OTHER_SHIPMENT, OTHER_SSCCS)),
                ("b.xlsx", _carton_numbers_xlsx(OTHER_SHIPMENT, OTHER_SSCCS)),
                (f"{OTHER_SHIPMENT}.pdf", _synthetic_labels_pdf(OTHER_SHIPMENT, 3)),
            ]
        )


def test_batch_requires_workbook_and_pdf():
    with pytest.raises(FbaBoxContentsObz2StampCartonsError, match="No Carton Numbers workbook"):
        stamp_carton_numbers_batch([(f"{OTHER_SHIPMENT}.pdf", _synthetic_labels_pdf(OTHER_SHIPMENT, 3))])
    with pytest.raises(FbaBoxContentsObz2StampCartonsError, match="No box label PDFs"):
        stamp_carton_numbers_batch([("Carton Numbers.xlsx", _two_shipment_workbook())])
    with pytest.raises(FbaBoxContentsObz2StampCartonsError, match="is not supported"):
        stamp_carton_numbers_batch([("notes.txt", b"hello")])
