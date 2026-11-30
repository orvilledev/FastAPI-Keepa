"""OBZ Tool #2 — Oboz pack list vs Amazon manifest → corrected Box Contents workbook.

Takes the Oboz ``Shipment Pack List by Carton`` (the OBZ Tool #2 input) and the
Amazon Seller Central manifest (``Box packing information``, the source of
truth), remaps Old SKUs via the catalog, and forces quantities to match the
manifest using the shared reconciliation rules: missing / short units go to the
last box, units the manifest does not expect come off, and no box is emptied.

Output (named ``{shipment} - Corrected File.xlsx``) mirrors the OBZ Tool #2
workbook with the manual correction layout:
  - ``Box Contents`` (active tab): every line, no ``Total`` row; added or remapped
    lines are filled yellow, and a yellow D:F log lists each adjustment
    (``{shipment} | Box # | Qty``, removals as negative quantities)
  - the PivotTable at H1 sourced from the corrected lines
  - ``Dimension`` unchanged from the pack list
"""
from __future__ import annotations

import io
import re
from dataclasses import dataclass
from typing import Mapping, Sequence

from openpyxl import load_workbook

from app.services.fba_box_contents_obz2 import (
    ContentRow as Obz2Row,
    FbaBoxContentsObz2Error,
    ParsedPackList,
    build_output_workbook,
    parse_pack_list,
)
from app.services.fba_upload_compare import (
    ContentRow,
    FbaUploadCompareError,
    ParsedAmz,
    ParsedOutput,
    apply_old_sku_remaps,
    build_upc_to_old_sku_map,
    parse_amz_upload,
    reconcile_to_amz,
)

DEFAULT_OUTPUT_FILENAME = "Box Contents - Corrected File.xlsx"
_QTY_EPSILON = 0.0001
_TOTALS_RE = re.compile(r"total\s+skus\s*:\s*(\d+)\s*\(\s*(\d+)\s*units?\s*\)", re.IGNORECASE)


class FbaBoxContentsObz2CompareError(ValueError):
    """Raised for user-correctable input problems."""


@dataclass(frozen=True)
class FbaBoxContentsObz2CompareResult:
    file_bytes: bytes
    filename: str
    row_count: int
    box_count: int
    upc_count: int
    total_qty: int | float
    remapped_count: int
    added_count: int
    added_qty: int | float
    removed_count: int
    removed_qty: int | float
    last_box: int
    shipment_id: str


def sanitize_download_filename(shipment_id: str | None) -> str:
    """Return ``{shipment} - Corrected File.xlsx``."""
    cleaned = (shipment_id or "").replace('"', "").replace("\r", "").replace("\n", "").strip()
    cleaned = re.sub(r'[<>:"/\\|?*]', "", cleaned).strip(" .")
    if not cleaned:
        return DEFAULT_OUTPUT_FILENAME
    return f"{cleaned} - Corrected File.xlsx"


def parse_pack_list_file(content: bytes) -> ParsedPackList:
    """Parse the Oboz pack list with OBZ Tool #2's own rules."""
    try:
        return parse_pack_list(content)
    except FbaBoxContentsObz2Error as exc:
        raise FbaBoxContentsObz2CompareError(str(exc)) from exc


def _manifest_header_totals(content: bytes) -> tuple[int, int] | None:
    """``Total SKUs: 196 (199 units)`` from the top of the manifest sheet."""
    try:
        workbook = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
    except Exception:
        return None
    try:
        for name in workbook.sheetnames:
            if name.strip().lower() != "box packing information":
                continue
            for row in workbook[name].iter_rows(min_row=1, max_row=6, values_only=True):
                for value in row:
                    match = _TOTALS_RE.search(str(value or ""))
                    if match:
                        return int(match.group(1)), int(match.group(2))
        return None
    finally:
        workbook.close()


def parse_manifest(content: bytes) -> ParsedAmz:
    """Parse the Amazon Seller Central manifest (Box packing information)."""
    try:
        parsed = parse_amz_upload(content)
    except FbaUploadCompareError as exc:
        message = (
            str(exc)
            .replace("AMZ upload", "manifest")
            .replace("AMZ ", "manifest ")
            .replace('"AMZ', '"manifest')
        )
        raise FbaBoxContentsObz2CompareError(message) from exc

    header = _manifest_header_totals(content)
    if header is not None:
        sku_total, unit_total = header
        units = sum(sku.expected_qty for sku in parsed.skus)
        if len(parsed.skus) != sku_total or abs(units - unit_total) > _QTY_EPSILON:
            raise FbaBoxContentsObz2CompareError(
                f"The manifest says {sku_total} SKUs ({unit_total} units) but its rows list "
                f"{len(parsed.skus)} SKUs ({units} units)."
            )
    return parsed


def _sum(values: Sequence[int | float]) -> int | float:
    total: int | float = 0
    for value in values:
        total += value
    return total


def generate_obz2_manifest_compare(
    pack_list: bytes,
    manifest: bytes,
    catalog_rows: Sequence[Mapping[str, object]],
) -> FbaBoxContentsObz2CompareResult:
    """Compare an Oboz pack list to the manifest and return the corrected workbook."""
    parsed = parse_pack_list_file(pack_list)
    amz = parse_manifest(manifest)

    if (
        parsed.shipment_id
        and amz.shipment_id
        and parsed.shipment_id.strip().upper() != amz.shipment_id.strip().upper()
    ):
        raise FbaBoxContentsObz2CompareError(
            f"The pack list is for {parsed.shipment_id} but the manifest is for "
            f"{amz.shipment_id}. Upload the manifest for the same shipment."
        )
    shipment_id = amz.shipment_id or parsed.shipment_id

    output = ParsedOutput(
        rows=[
            ContentRow(identifier=row.upc, box_number=row.box_number, qty=row.qty)
            for row in parsed.rows
        ]
    )
    amz_ids = {sku.sku_id for sku in amz.skus}
    upc_to_old = build_upc_to_old_sku_map(catalog_rows, amz_ids=amz_ids)
    remapped = apply_old_sku_remaps(output, amz, upc_to_old)
    reconciled = reconcile_to_amz(remapped, amz, upc_to_old)

    total_qty = _sum([row.qty for row in reconciled.rows])
    expected_qty = _sum([sku.expected_qty for sku in amz.skus])
    if abs(total_qty - expected_qty) > _QTY_EPSILON:
        raise FbaBoxContentsObz2CompareError(
            f"Could not match the manifest: corrected total is {total_qty} "
            f"but the manifest expects {expected_qty}."
        )

    corrected = ParsedPackList(
        shipment_id=shipment_id,
        rows=tuple(
            Obz2Row(upc=row.identifier, box_number=row.box_number, qty=row.qty)
            for row in reconciled.rows
        ),
        cartons=parsed.cartons,
    )
    highlighted = frozenset(
        index for index, row in enumerate(reconciled.rows) if row.added or row.remapped
    )
    adjustments = [
        *(
            Obz2Row(upc=item.identifier, box_number=item.box_number, qty=item.qty)
            for item in reconciled.added
        ),
        *(
            Obz2Row(upc=item.identifier, box_number=item.box_number, qty=-item.qty)
            for item in reconciled.removed
        ),
    ]
    file_bytes = build_output_workbook(
        corrected,
        highlighted=highlighted,
        show_total=False,
        adjustments=adjustments,
        open_on_box_contents=True,
    )

    return FbaBoxContentsObz2CompareResult(
        file_bytes=file_bytes,
        filename=sanitize_download_filename(shipment_id),
        row_count=len(reconciled.rows),
        box_count=len(parsed.cartons),
        upc_count=len({row.identifier for row in reconciled.rows}),
        total_qty=total_qty,
        remapped_count=sum(1 for row in reconciled.rows if row.remapped),
        added_count=len(reconciled.added),
        added_qty=_sum([item.qty for item in reconciled.added]),
        removed_count=len(reconciled.removed),
        removed_qty=_sum([item.qty for item in reconciled.removed]),
        last_box=reconciled.last_box,
        shipment_id=shipment_id,
    )
