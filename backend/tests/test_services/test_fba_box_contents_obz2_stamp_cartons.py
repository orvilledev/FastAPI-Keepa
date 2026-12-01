"""OBZ #2 stamp Carton Numbers onto Amazon LTL box label PDFs."""
from __future__ import annotations

import io
from pathlib import Path

import fitz
import pytest
from openpyxl import Workbook

from app.services.fba_box_contents_obz2_stamp_cartons import (
    FbaBoxContentsObz2StampCartonsError,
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
