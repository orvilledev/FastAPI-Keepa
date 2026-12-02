"""
Generate MSW Overwatch-style UPDATED implementation summary PDF for Dimensioner.
Matches Label Center / Freight Class / FBA Box Contents format.

Run:  python docs/generate_dimensioner_updated_implementation_summary.py
"""
from __future__ import annotations

from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate,
    Frame,
    NextPageTemplate,
    PageBreak,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

ROOT = Path(__file__).resolve().parent.parent
FONTS_DIR = Path(r"C:\Windows\Fonts")
OUTPUT = ROOT / "docs" / "Dimensioner UPDATED - Implementation Summary _ MSW Overwatch.pdf"

PAGE_W, PAGE_H = letter
M_L = 36
M_R = 36
M_B = 36
C_W = PAGE_W - M_L - M_R
HALF_W = C_W / 2 - 9

C_TITLE = colors.HexColor("#111827")
C_SUBTITLE = colors.HexColor("#4b5563")
C_META_BOLD = colors.HexColor("#1f2937")
C_STATUS = colors.HexColor("#9a3412")
C_INTRO = colors.HexColor("#7c2d12")
C_BODY = colors.HexColor("#1f2937")
C_SECTION = colors.HexColor("#ea580c")
C_ACCENT_BAR = colors.HexColor("#ea580c")
C_BADGE_STROKE = colors.HexColor("#fdba74")
C_TABLE_HEAD = colors.HexColor("#e8ecf1")
C_DIVIDER = colors.HexColor("#e5e7eb")
C_TABLE_BORDER = colors.HexColor("#d1d5db")
C_FOOTER = colors.HexColor("#6b7280")


def _reg_fonts() -> None:
    pdfmetrics.registerFont(TTFont("SegoeUI", str(FONTS_DIR / "segoeui.ttf")))
    pdfmetrics.registerFont(TTFont("SegoeUI-Bold", str(FONTS_DIR / "segoeuib.ttf")))
    pdfmetrics.registerFont(TTFont("SegoeUI-Semibold", str(FONTS_DIR / "segoeuib.ttf")))


def _make_styles() -> dict:
    def ps(name, fn, sz, col, lead, **kw):
        return ParagraphStyle(
            name, fontName=fn, fontSize=sz, textColor=col, leading=lead, **kw
        )

    R, B, S = "SegoeUI", "SegoeUI-Bold", "SegoeUI-Semibold"
    return {
        "section": ps("section", B, 10, C_SECTION, 13, spaceAfter=4),
        "body": ps("body", R, 10, C_BODY, 14),
        "body_b": ps("body_b", B, 10, C_BODY, 14),
        "bullet": ps("bullet", R, 10, C_BODY, 14),
        "step": ps("step", R, 10, C_BODY, 14, spaceAfter=3),
        "footer": ps("footer", R, 8.5, C_FOOTER, 11),
        "th": ps("th", S, 9.5, colors.HexColor("#374151"), 13),
        "td": ps("td", R, 9.5, C_BODY, 13),
        "td_b": ps("td_b", S, 9.5, C_BODY, 13),
    }


def _make_page_callback(page_num: int):
    def _draw(canvas, doc):
        from reportlab.platypus import Frame as RLFrame

        c = canvas
        c.saveState()

        c.setFillColor(colors.white)
        c.roundRect(
            32.25,
            M_B - 3.75,
            PAGE_W - 2 * 32.25 + 3.75,
            PAGE_H - 2 * (M_B - 3.75) - 36,
            6,
            fill=1,
            stroke=0,
        )

        if page_num == 1:
            c.setFont("SegoeUI-Bold", 22)
            c.setFillColor(C_TITLE)
            c.drawString(M_L, PAGE_H - 54, "Dimensioner UPDATED")

            c.setFont("SegoeUI", 11)
            c.setFillColor(C_SUBTITLE)
            c.drawString(M_L, PAGE_H - 73, "Implementation summary \u2014 MSW Overwatch")

            c.setFont("SegoeUI-Bold", 10)
            c.setFillColor(C_META_BOLD)
            c.drawRightString(PAGE_W - M_R, PAGE_H - 48, "MetroShoe Warehouse")

            c.setFont("SegoeUI", 9)
            c.setFillColor(C_SUBTITLE)
            c.drawRightString(PAGE_W - M_R, PAGE_H - 62, "November 2026 \u00b7 App v3.9.0")

            c.setFillColor(C_ACCENT_BAR)
            c.rect(M_L, PAGE_H - 86.25, C_W, 2.25, fill=1, stroke=0)

            badge_y_top = 97.125
            badge_y_bottom = 236.0
            badge_h = badge_y_bottom - badge_y_top

            c.setFillColor(colors.white)
            c.setStrokeColor(C_BADGE_STROKE)
            c.setLineWidth(0.75)
            c.roundRect(
                36.375,
                PAGE_H - badge_y_bottom,
                PAGE_W - 2 * 36.375,
                badge_h,
                6,
                fill=1,
                stroke=1,
            )

            badge_frame = RLFrame(
                49,
                PAGE_H - badge_y_bottom + 6,
                C_W - 13,
                badge_h - 12,
                leftPadding=0,
                rightPadding=0,
                topPadding=0,
                bottomPadding=0,
            )
            s_status = ParagraphStyle(
                "bs",
                fontName="SegoeUI-Bold",
                fontSize=11,
                textColor=C_STATUS,
                leading=14,
            )
            s_intro = ParagraphStyle(
                "bi",
                fontName="SegoeUI",
                fontSize=10.5,
                textColor=C_INTRO,
                leading=14.5,
            )
            badge_content = [
                Paragraph("STATUS: SUCCESSFULLY IMPLEMENTED", s_status),
                Spacer(1, 6),
                Paragraph(
                    "<b>Dimensioner UPDATED</b> shows QBOID M2 measurements in inches and "
                    "pounds as soon as someone taps Save on the device. Staff can search by "
                    "barcode, delete a bad scan, and <b>Download Excel</b> of the filtered "
                    "list (Scans sheet + Dimension pivot). Freight Class handoff is removed. "
                    "Every signed-in account can open it except "
                    "<b>hello@warehouserepublic.com</b>.",
                    s_intro,
                ),
            ]
            badge_frame.addFromList(badge_content, c)
        else:
            c.setFillColor(C_ACCENT_BAR)
            c.rect(M_L, PAGE_H - 42, C_W, 2.25, fill=1, stroke=0)
            c.setFont("SegoeUI-Bold", 10)
            c.setFillColor(C_META_BOLD)
            c.drawRightString(PAGE_W - M_R, PAGE_H - 28, "MetroShoe Warehouse")

        c.setFont("SegoeUI", 8.5)
        c.setFillColor(C_FOOTER)
        c.drawString(
            M_L,
            24,
            "MSW Overwatch \u2014 Dimensioner UPDATED \u00b7 FastAPI-Keepa-Dashboard",
        )
        c.drawRightString(PAGE_W - M_R, 24, "Print this page (Ctrl+P) \u2192 Save as PDF")
        c.restoreState()

    return _draw


def _divider(width: float = C_W):
    t = Table([[""]], colWidths=[width], rowHeights=[0.75])
    t.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), C_DIVIDER),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
            ]
        )
    )
    return t


def _two_col(left: list, right: list) -> Table:
    t = Table([[left, right]], colWidths=[HALF_W, HALF_W])
    t.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (0, 0), 9),
                ("RIGHTPADDING", (1, 0), (1, 0), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]
        )
    )
    return t


def _simple_table(S: dict, headers: list[str], rows: list[list[str]], col_fracs=None) -> Table:
    n = len(headers)
    if col_fracs is None:
        col_fracs = [1 / n] * n
    widths = [C_W * f for f in col_fracs]
    data = [[Paragraph(h, S["th"]) for h in headers]]
    for row in rows:
        data.append([Paragraph(cell, S["td"] if i else S["td_b"]) for i, cell in enumerate(row)])
    t = Table(data, colWidths=widths)
    t.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), C_TABLE_HEAD),
                ("BOX", (0, 0), (-1, -1), 0.75, C_TABLE_BORDER),
                ("INNERGRID", (0, 0), (-1, -1), 0.75, C_TABLE_BORDER),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
    )
    return t


def _half_table(S: dict, headers: list[str], rows: list[list[str]], width: float) -> Table:
    n = len(headers)
    widths = [width / n] * n
    data = [[Paragraph(h, S["th"]) for h in headers]]
    for row in rows:
        data.append([Paragraph(cell, S["td"] if i else S["td_b"]) for i, cell in enumerate(row)])
    t = Table(data, colWidths=widths)
    t.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), C_TABLE_HEAD),
                ("BOX", (0, 0), (-1, -1), 0.75, C_TABLE_BORDER),
                ("INNERGRID", (0, 0), (-1, -1), 0.75, C_TABLE_BORDER),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
    )
    return t


def _glance_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Job", "Input", "Output"],
        [
            [
                "Live scan list",
                "M2 WiFi API upload (Authorization key) or camera test on the page",
                "Table of Received, Barcode, L/W/H, Weight (lb), Shape, Device; auto-refresh",
            ],
            [
                "Search / filter",
                "Barcode search box (debounced)",
                "Only matching scans stay in the table and in the Excel download",
            ],
            [
                "Download Excel",
                "Whatever rows are currently shown",
                "Workbook with <b>Dimensioner Scans</b> + <b>Dimension</b> sheets, "
                "sorted by barcode (_1 before _2)",
            ],
        ],
        col_fracs=[0.22, 0.36, 0.42],
    )


def _flow_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Step", "What happens"],
        [
            [
                "1. Open tool",
                "Sidebar <b>Dimensioner</b> (every signed-in user except hello@)",
            ],
            [
                "2. Measure",
                "On the M2, measure and tap Save. The scan posts to "
                "<b>/api/v1/dimensioner/new-entry</b> with the shared API key.",
            ],
            [
                "3. Review",
                "The page lists newest first, refreshes every 10 seconds, "
                "and marks rows that arrived while the page was open as <b>New</b>.",
            ],
            [
                "4. Filter (optional)",
                "Search barcode (for example a TO) so only those cartons remain visible",
            ],
            [
                "5. Download Excel",
                "<b>Download Excel</b> exports the filtered list: Scans sheet + Dimension pivot, "
                "rows ordered by barcode",
            ],
        ],
        col_fracs=[0.18, 0.82],
    )


def _excel_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Item", "Detail"],
        [
            [
                "Sheet 1 \u2014 Dimensioner Scans",
                "Columns: Received, Barcode, <b>Weight (lb)</b>, Length, Width, Height, "
                "Shape, Device (Weight before L/W/H)",
            ],
            [
                "Sheet 2 \u2014 Dimension",
                "Pivot: row labels Box#, Weight (lb), Length, Width, Height. "
                "Columns are Box# <b>1\u2026N</b> in the same barcode-sorted order as Sheet 1.",
            ],
            [
                "Sort",
                "Numeric barcode order so <b>TO\u2026_1</b> is first, then <b>_2</b>, "
                "<b>_3</b>, \u2026 (<b>_10</b> after <b>_9</b>). Empty barcodes last.",
            ],
            [
                "Scope",
                "Exports only the rows currently shown after barcode search. "
                "Does not change the on-screen table order (newest first).",
            ],
            [
                "File name",
                "<b>dimensioner-scans-YYYY-MM-DD.xlsx</b>, or "
                "<b>dimensioner-scans-{search}-YYYY-MM-DD.xlsx</b> when a search is active",
            ],
        ],
        col_fracs=[0.28, 0.72],
    )


def _device_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Item", "Detail"],
        [
            [
                "Endpoint",
                "<b>POST /api/v1/dimensioner/new-entry</b> \u2014 Authorization header must "
                "match server <b>DIMENSIONER_API_KEY</b>",
            ],
            [
                "Units",
                "M2 sends millimetres and grams. The page converts to inches and pounds "
                "(two decimals). Hover a size to see the original millimetres.",
            ],
            [
                "Setup panel",
                "Copy the endpoint URL, set the Authorization key, turn on Realtime WMS upload, "
                "leave photo options off",
            ],
            [
                "Camera test",
                "Optional practice scan from the page (inches / pounds). Saved like a real scan; "
                "does not use the M2 key.",
            ],
            [
                "Delete",
                "Per-row Delete removes one mis-measured scan after confirm",
            ],
        ],
        col_fracs=[0.22, 0.78],
    )


def _access_table(S: dict) -> Table:
    return _half_table(
        S,
        ["User", "Access"],
        [
            [
                "Signed-in users",
                "Full Dimensioner (list, search, delete, Excel, camera test)",
            ],
            [
                "Warehouse stations",
                "Same as other signed-in accounts",
            ],
            [
                "hello@warehouserepublic.com",
                "Blocked on UI and API",
            ],
        ],
        HALF_W,
    )


def _rollout_table(S: dict) -> Table:
    left = [
        Paragraph(
            "Confirm <b>Dimensioner</b> in the sidebar for a Keepa user and a warehouse account",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Confirm hello@warehouserepublic.com has no Dimensioner link and the API is blocked",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "With DIMENSIONER_API_KEY set, Save on the M2 appears in the list within a few seconds",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Search a TO barcode: only matching rows remain; Download Excel matches that set",
            S["bullet"],
        ),
    ]
    right = [
        Paragraph(
            "Excel: Sheet 1 has Weight before L/W/H; Sheet 2 is Dimension with Box# 1\u2026N",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Barcodes TO\u2026_5, _1, _2 download as _1, _2, _5 on both sheets",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "No Select scans / Use in Freight Class controls remain on the page",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Delete one scan and confirm it disappears from the list and the next Excel export",
            S["bullet"],
        ),
    ]
    t = Table([[left, right]], colWidths=[HALF_W, HALF_W])
    t.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (0, 0), 9),
                ("RIGHTPADDING", (1, 0), (1, 0), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 0),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]
        )
    )
    return t


def build_pdf() -> Path:
    _reg_fonts()
    S = _make_styles()
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)

    frame1 = Frame(
        M_L,
        M_B,
        C_W,
        PAGE_H - 262 - M_B,
        id="p1",
        leftPadding=0,
        rightPadding=0,
        topPadding=0,
        bottomPadding=0,
    )
    frame2 = Frame(
        M_L,
        M_B,
        C_W,
        PAGE_H - 52 - M_B,
        id="p2",
        leftPadding=0,
        rightPadding=0,
        topPadding=0,
        bottomPadding=0,
    )

    doc = BaseDocTemplate(
        str(OUTPUT),
        pagesize=letter,
        leftMargin=M_L,
        rightMargin=M_R,
        topMargin=M_B,
        bottomMargin=M_B,
        title="Dimensioner UPDATED \u2014 Implementation Summary",
    )
    doc.addPageTemplates(
        [
            PageTemplate(id="First", frames=frame1, onPage=_make_page_callback(1)),
            PageTemplate(id="Later", frames=frame2, onPage=_make_page_callback(2)),
        ]
    )

    def sec(title, divider_width=HALF_W):
        return [
            Paragraph(title, S["section"]),
            _divider(divider_width),
            Spacer(1, 6),
        ]

    story = []

    left_what = sec("WHAT IT DOES") + [
        Paragraph(
            "Dimensioner is the live feed of carton sizes from the warehouse "
            "<b>QBOID M2</b>. Staff review scans in inches and pounds, search by "
            "barcode, remove mistakes, and download an Excel workbook of whatever "
            "is on screen. It does not send pallets into Freight Class.",
            S["body"],
        ),
    ]
    right_bv = sec("BUSINESS VALUE") + [
        Paragraph(
            "Measurements land in Overwatch as soon as the device saves",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Barcode search + Excel export for a TO or any filtered set",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Dimension pivot sheet ready for carton size review",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Open to warehouse stations without a Freight Class detour",
            S["bullet"],
        ),
    ]
    story.append(_two_col(left_what, right_bv))
    story.append(Spacer(1, 10))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    story.append(Paragraph("HOW A SESSION WORKS", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(_flow_table(S))
    story.append(Spacer(1, 8))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    story.append(Paragraph("FEATURES AT A GLANCE", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(_glance_table(S))

    story.append(NextPageTemplate("Later"))
    story.append(PageBreak())

    story.append(Paragraph("EXCEL DOWNLOAD (UPDATED)", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(
        Paragraph(
            "Replaces the former <b>Select scans / Use in Freight Class</b> actions. "
            "One green <b>Download Excel</b> button exports the filtered table into a "
            "two-sheet workbook built in the browser.",
            S["body"],
        )
    )
    story.append(Spacer(1, 6))
    story.append(_excel_table(S))
    story.append(Spacer(1, 10))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    story.append(Paragraph("DEVICE AND LIST", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(
        Paragraph(
            "The M2 and the signed-in app use different APIs. The device never signs in; "
            "it proves itself with the shared key. The page lists, filters, deletes, "
            "and exports using the signed-in session.",
            S["body"],
        )
    )
    story.append(Spacer(1, 6))
    story.append(_device_table(S))

    story.append(PageBreak())

    left_access = sec("WHO HAS ACCESS") + [_access_table(S)]
    right_tech = sec("TECH NOTES") + [
        Paragraph(
            "UI: <b>DimensionerScans.tsx</b> \u00b7 route <b>/dimensioner</b>",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Excel: <b>dimensionerExport.ts</b> (xlsx-js-style)",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Access: <b>dimensionerAccess.ts</b> + backend "
            "<b>get_dimensioner_user</b>",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "API: <b>dimensioner.py</b> \u2014 receiver "
            "<b>/dimensioner/new-entry</b>; app "
            "<b>/dimensioner/scans</b>, delete, camera test",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Storage: <b>dimensioner_scans</b> via "
            "<b>DimensionerScanRepository</b>",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Freight Class handoff UI removed; calculator may still ignore "
            "stale router state if present",
            S["bullet"],
        ),
    ]
    story.append(_two_col(left_access, right_tech))
    story.append(Spacer(1, 12))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    story.append(Paragraph("KEY RULES", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(
        Paragraph(
            "Excel always follows the current barcode filter and sorts by barcode; "
            "the live table stays newest-first",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Without <b>DIMENSIONER_API_KEY</b> on the server, M2 uploads are refused "
            "and the page shows a setup warning",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Dimensioner does not calculate freight class and does not replace "
            "Freight Class Calculator",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Does not touch Keepa jobs, Label Center, Label Station, or shipment ledgers",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 12))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    story.append(Paragraph("ROLLOUT CHECKLIST", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))
    story.append(_rollout_table(S))
    story.append(Spacer(1, 12))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    story.append(Paragraph("NOTES FOR LEADERSHIP", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(
        Paragraph(
            "Current web / desktop app version <b>3.9.0</b> "
            "(open Dimensioner access, Excel export with Dimension tab, barcode sort)",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Route: <b>/dimensioner</b> \u00b7 Sidebar: <b>Dimensioner</b>",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Blocked account: <b>hello@warehouserepublic.com</b> only",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Windows desktop auto-update is GitHub release <b>v3.9.0</b>",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Ops must keep <b>DIMENSIONER_API_KEY</b> set on the API host for M2 uploads",
            S["bullet"],
        )
    )

    doc.build(story)
    return OUTPUT


if __name__ == "__main__":
    out = build_pdf()
    print(f"Wrote: {out}")
