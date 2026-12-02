"""
Generate MSW Overwatch-style implementation summary PDF for Label Format Checker.
Matches Label Station II / FBA Order Checker / OBZ SMW FBA INV format.

Run:  python docs/generate_label_format_checker_implementation_summary.py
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
OUTPUT = ROOT / "docs" / "Label Format Checker - Implementation Summary _ MSW Overwatch.pdf"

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

BADGE_BOTTOM = 228.0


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
        "bullet": ps("bullet", R, 10, C_BODY, 14),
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
            c.drawString(M_L, PAGE_H - 54, "Label Format Checker")

            c.setFont("SegoeUI", 11)
            c.setFillColor(C_SUBTITLE)
            c.drawString(M_L, PAGE_H - 73, "Implementation summary \u2014 MSW Overwatch")

            c.setFont("SegoeUI-Bold", 10)
            c.setFillColor(C_META_BOLD)
            c.drawRightString(PAGE_W - M_R, PAGE_H - 48, "MetroShoe Warehouse")

            c.setFont("SegoeUI", 9)
            c.setFillColor(C_SUBTITLE)
            c.drawRightString(PAGE_W - M_R, PAGE_H - 62, "November 2026 \u00b7 App v4.0.4")

            c.setFillColor(C_ACCENT_BAR)
            c.rect(M_L, PAGE_H - 86.25, C_W, 2.25, fill=1, stroke=0)

            badge_y_top = 97.125
            badge_h = BADGE_BOTTOM - badge_y_top
            c.setFillColor(colors.white)
            c.setStrokeColor(C_BADGE_STROKE)
            c.setLineWidth(0.75)
            c.roundRect(
                36.375,
                PAGE_H - BADGE_BOTTOM,
                PAGE_W - 2 * 36.375,
                badge_h,
                6,
                fill=1,
                stroke=1,
            )
            badge_frame = RLFrame(
                49,
                PAGE_H - BADGE_BOTTOM + 6,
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
            badge_frame.addFromList(
                [
                    Paragraph("STATUS: SUCCESSFULLY IMPLEMENTED", s_status),
                    Spacer(1, 6),
                    Paragraph(
                        "<b>Label Format Checker</b> is a gated BC Tools page under "
                        "<b>BC Tools \u2192 Label Format Checker</b>. Authorized users "
                        "upload one or more Amazon box label <b>.pdf</b> files (or "
                        "<b>.zip</b> archives of them). Each PDF is checked against the "
                        "Amazon <b>Thermal Printing - 4x6 inches</b> format\u2014Amazon "
                        "box label on page 1, UPS label on page 2\u2014then results appear "
                        "on screen with an Excel report ready to download.",
                        s_intro,
                    ),
                ],
                c,
            )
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
            "MSW Overwatch \u2014 Label Format Checker \u00b7 FastAPI-Keepa-Dashboard",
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


def _flow_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Step", "What happens"],
        [
            [
                "1. Open tool",
                "Sidebar <b>BC Tools \u2192 Label Format Checker</b> "
                "(allowlisted emails + superadmin only)",
            ],
            [
                "2. Upload",
                "Drag and drop or browse one or more box label <b>.pdf</b> files "
                "and/or <b>.zip</b> archives. The check starts automatically",
            ],
            [
                "3. Review",
                "Each PDF shows <b>Pass</b>, <b>Review</b>, or <b>Fail</b>. Expand a "
                "row for page thumbnails and per-check detail. Filter or search the list",
            ],
            [
                "4. Download",
                "Click <b>Download report</b> for an Excel workbook "
                "(Summary, Results, Check details)\u2014no second upload needed",
            ],
            [
                "5. Clear",
                "<b>Clear</b> resets the selection so the next batch can be checked",
            ],
        ],
        col_fracs=[0.16, 0.84],
    )


def _result_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Result", "Meaning"],
        [
            [
                "Pass",
                "Format matches Amazon Thermal Printing - 4x6 inches "
                "(box label page + UPS label page)",
            ],
            [
                "Review",
                "Format is correct, but something unusual was found "
                "(different Ship From, filename mismatch, duplicate Box ID, extra text)",
            ],
            [
                "Fail",
                "Format is wrong\u2014wrong page size, missing text layer, missing UPS page, "
                "shifted layout, or barcode that does not match the Box ID",
            ],
        ],
        col_fracs=[0.18, 0.82],
    )


def _where_table(S: dict) -> Table:
    return _half_table(
        S,
        ["Area", "Use for"],
        [
            ["Label Format Checker page", "Upload, on-screen results, Excel download"],
            ["Sidebar / My Space / search", "Open the gated BC Tools entry"],
            ["Audit log", "Records each format check run"],
        ],
        HALF_W,
    )


def _checks_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Page / scope", "What is verified"],
        [
            [
                "Page 1 \u2014 Amazon box label",
                "4.25 \u00d7 6 in portrait with a real text layer; FBA title; "
                "Box N of M - Xlb; Ship From / Ship To; shipment name + Created stamp; "
                "Box ID text matching the Code 128 barcode; 2D barcode; SKU block; "
                "element positions",
            ],
            [
                "Page 2 \u2014 UPS label",
                "4.25 \u00d7 6 in portrait with one full-page image; layout matches the "
                "UPS Ground structure Amazon uses (rules, black square, MaxiCode, "
                "tracking / routing barcodes, four datamatrix codes)",
            ],
            [
                "Whole file / batch",
                "Two pages per box in order (Amazon then UPS); filename agrees with "
                "the label; no duplicate Box IDs across the upload",
            ],
        ],
        col_fracs=[0.28, 0.72],
    )


def _access_table(S: dict) -> Table:
    return _half_table(
        S,
        ["User", "Access"],
        [
            [
                "Allowlisted emails",
                "sunshine@, stephanie@, paolo@, paulo@, johnbernard@ "
                "(metroshoewarehouse.com)",
            ],
            [
                "Superadmin",
                "Full access to the page and API",
            ],
            [
                "All other users",
                "No sidebar link; route and API are blocked",
            ],
        ],
        HALF_W,
    )


def _limits_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Limit", "Value"],
        [
            ["Per-file upload size", "60 MB (.pdf or .zip)"],
            ["Per-PDF size inside a ZIP", "25 MB"],
            ["PDFs per check", "400"],
            ["Pages per PDF", "60"],
            ["Batch total (multi-file)", "400 MB uncompressed equivalent"],
        ],
        col_fracs=[0.4, 0.6],
    )


def _rollout_table(S: dict) -> Table:
    left = [
        Paragraph(
            "Confirm <b>Label Format Checker</b> appears under BC Tools "
            "only for the allowlist and superadmin",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Upload a known-good Amazon 4x6 box label PDF \u2014 expect <b>Pass</b>",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Upload a damaged / truncated PDF (e.g. missing UPS page) \u2014 expect <b>Fail</b>",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Upload a ZIP with several PDFs plus a non-PDF \u2014 PDFs checked, "
            "non-PDF listed as skipped",
            S["bullet"],
        ),
    ]
    right = [
        Paragraph(
            "Select multiple PDFs or ZIPs at once \u2014 one combined result and report",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Expand a row: page thumbnails and per-check detail are readable",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "<b>Download report</b> opens an .xlsx with Summary / Results / Check details",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Confirm warehouse-only users do <b>not</b> see the BC Tools link",
            S["bullet"],
        ),
    ]
    return _two_col(left, right)


def build_pdf() -> Path:
    _reg_fonts()
    S = _make_styles()
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)

    frame1 = Frame(
        M_L,
        M_B,
        C_W,
        PAGE_H - BADGE_BOTTOM - 8 - M_B,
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
        title="Label Format Checker \u2014 Implementation Summary",
    )
    doc.addPageTemplates(
        [
            PageTemplate(id="First", frames=frame1, onPage=_make_page_callback(1)),
            PageTemplate(id="Later", frames=frame2, onPage=_make_page_callback(2)),
        ]
    )

    def sec(title, divider_width=HALF_W):
        return [Paragraph(title, S["section"]), _divider(divider_width), Spacer(1, 6)]

    story = []
    left_what = sec("WHAT IT DOES") + [
        Paragraph(
            "Label Format Checker validates Amazon Seller Central box label PDFs "
            "against the official <b>Thermal Printing - 4x6 inches</b> layout. "
            "Page 1 is checked from its text layer, geometry, and barcodes (no OCR). "
            "Page 2 (UPS image) is compared to a template learned from real labels. "
            "Nothing is stored in the database\u2014results stay on screen until Clear.",
            S["body"],
        ),
    ]
    right_bv = sec("BUSINESS VALUE") + [
        Paragraph(
            "Catch bad or shifted box labels before they go on cartons",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Check a whole ZIP or many PDFs in one pass, with one Excel report",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "<b>Fail</b> vs <b>Review</b> separates format errors from advisory notes",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "No third-party OCR or network calls\u2014runs entirely inside Overwatch",
            S["bullet"],
        ),
    ]
    story.append(_two_col(left_what, right_bv))
    story.append(Spacer(1, 10))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))
    story.append(Paragraph("REQUIRED BEFORE FIRST LIVE USE", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(
        Paragraph(
            "No database migration. Deploy the app so "
            "<b>/label-format-checker</b> and "
            "<b>POST /api/v1/label-format-checker/check</b> are live. "
            "Confirm the user is on the BC Tools allowlist (or is superadmin). "
            "Have a known-good Amazon 4x6 box label PDF ready for a smoke test.",
            S["body"],
        )
    )
    story.append(Spacer(1, 10))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))
    story.append(Paragraph("HOW STAFF USE IT", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(_flow_table(S))
    story.append(Spacer(1, 10))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    left_maint = sec("WHAT MUST BE MAINTAINED") + [
        Paragraph(
            "<b>BC Tools allowlist</b> \u2014 same emails as other BC Tools "
            "(frontend + backend)",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "<b>UPS layout template</b> \u2014 "
            "<b>label_format_ups_template.npz</b>; rebuild with "
            "<b>build_label_format_template.py</b> if Amazon changes UPS artwork",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "<b>Reference Ship From</b> \u2014 a different address is Review, "
            "not Fail, so other vendors using the same layout still work",
            S["bullet"],
        ),
    ]
    right_where = sec("WHERE IT APPEARS") + [_where_table(S)]
    story.append(_two_col(left_maint, right_where))
    story.append(NextPageTemplate("Later"))
    story.append(PageBreak())

    story.append(Paragraph("WHAT IS CHECKED", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(_checks_table(S))
    story.append(Spacer(1, 10))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))
    story.append(Paragraph("RESULT MEANINGS", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(_result_table(S))
    story.append(Spacer(1, 12))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    left_access = sec("WHO HAS ACCESS") + [_access_table(S)]
    right_privacy = sec("PRIVACY &amp; SPEED") + [
        Paragraph(
            "Lives inside MSW Overwatch \u2014 <b>same login</b> as other BC Tools",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Uploads are processed in memory and <b>not saved</b> to the database",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "No OCR service and no outbound network calls for the check itself",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Rate-limited as a file upload; checks are audited",
            S["bullet"],
        ),
    ]
    story.append(_two_col(left_access, right_privacy))
    story.append(Spacer(1, 12))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    story.append(Paragraph("UPLOAD LIMITS", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(_limits_table(S))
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
            "Shipped in <b>MSW Overwatch 4.0.4</b> as a new BC Tools page for "
            "Amazon 4x6 box label QA",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Route: <b>/label-format-checker</b> \u00b7 API: "
            "<b>POST /api/v1/label-format-checker/check</b> (multipart <b>files</b>)",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Accepts one or many <b>.pdf</b> / <b>.zip</b> uploads in a single check; "
            "duplicate Box IDs across the batch are flagged as Review",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Does not replace Label Center or Label Station\u2014those print labels; "
            "this only verifies the Amazon/UPS PDF format",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "UPS tracking numbers and weights are not read from the image; "
            "only the fixed UPS layout structure is validated",
            S["bullet"],
        )
    )

    doc.build(story)
    return OUTPUT


if __name__ == "__main__":
    out = build_pdf()
    print(f"Wrote: {out}")
