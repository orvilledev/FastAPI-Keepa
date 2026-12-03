"""
Generate MSW Overwatch-style implementation summary PDF for Stamp Carton Numbers.
Matches Label Format Checker / Label Station II / FBA Order Checker format.

Run:  python docs/generate_stamp_carton_numbers_implementation_summary.py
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
OUTPUT = ROOT / "docs" / "Stamp Carton Numbers - Implementation Summary _ MSW Overwatch.pdf"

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
            c.drawString(M_L, PAGE_H - 54, "Stamp Carton Numbers")

            c.setFont("SegoeUI", 11)
            c.setFillColor(C_SUBTITLE)
            c.drawString(M_L, PAGE_H - 73, "Implementation summary \u2014 MSW Overwatch")

            c.setFont("SegoeUI-Bold", 10)
            c.setFillColor(C_META_BOLD)
            c.drawRightString(PAGE_W - M_R, PAGE_H - 48, "MetroShoe Warehouse")

            c.setFont("SegoeUI", 9)
            c.setFillColor(C_SUBTITLE)
            c.drawRightString(PAGE_W - M_R, PAGE_H - 62, "December 2026 \u00b7 App v4.1.1")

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
                        "<b>Stamp Carton Numbers</b> is a BC Tools page under "
                        "<b>BC Tools \u2192 Stamp Carton Numbers</b>. Users upload a "
                        "Carton Numbers <b>.xlsx</b> workbook plus Amazon LTL box label "
                        "<b>.pdf</b> files (loose or in a <b>.zip</b>). Each PDF page is "
                        "matched by box number (B1, B2, \u2026) and stamped with "
                        "<b>Carton#: &lt;SSCC&gt;</b>. One PDF downloads as a PDF; several "
                        "come back as one .zip.",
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
            "MSW Overwatch \u2014 Stamp Carton Numbers \u00b7 FastAPI-Keepa-Dashboard",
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
                "Sidebar <b>BC Tools \u2192 Stamp Carton Numbers</b> "
                "(every signed-in user except Hello@warehouserepublic)",
            ],
            [
                "2. Optional template",
                "Click <b>Download Template</b> for the exact Carton Numbers workbook "
                "(<b>Carton Number - template.xlsx</b>). Rename the sheet to the FBA "
                "shipment ID and fill Carton# / SSCC / Box Number rows",
            ],
            [
                "3. Upload",
                "Drag and drop or browse the Carton Numbers <b>.xlsx</b>, one or more "
                "Amazon box label <b>.pdf</b> files, and/or a <b>.zip</b> of them",
            ],
            [
                "4. Stamp",
                "Click <b>Stamp &amp; download</b>. Each PDF is matched to the workbook "
                "tab for its shipment ID; every page gets <b>Carton#: \u2026</b> by box number",
            ],
            [
                "5. Result",
                "One PDF downloads as a stamped PDF; several download as one .zip. "
                "Unmatched workbook tabs are listed on screen. <b>Clear</b> resets for the next batch",
            ],
        ],
        col_fracs=[0.16, 0.84],
    )


def _workbook_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Workbook rule", "Detail"],
        [
            [
                "Sheet name",
                "One sheet per shipment \u2014 name it the FBA shipment ID "
                "(e.g. <b>FBA19X3R71TS</b>)",
            ],
            [
                "Header row",
                "Column A: <b>Original Carton</b> \u00b7 Column C: <b>Box Number</b>",
            ],
            [
                "Data rows",
                "A = <b>Carton#:</b> \u00b7 B = SSCC digits \u00b7 C = Box Number "
                "(1, 2, 3\u2026 matching B1, B2, B3 on the labels)",
            ],
            [
                "Many shipments",
                "Keep all sheets in one workbook; each PDF is stamped from the sheet "
                "named for its shipment",
            ],
        ],
        col_fracs=[0.24, 0.76],
    )


def _match_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Input", "How it is matched"],
        [
            [
                "Label PDF pages",
                "Each page must show a box tag such as <b>FBA\u2026 - B3</b> "
                "(or P# - Bn). Box Number N in Excel stamps page Bn",
            ],
            [
                "Shipment ID",
                "Taken from the label text and/or the PDF filename "
                "(<b>FBA#########</b>). Filename must agree with the labels",
            ],
            [
                "Workbook sheet",
                "Selected by shipment ID. Missing / extra / duplicate box numbers "
                "are rejected with a clear error before anything is stamped",
            ],
            [
                "Already stamped",
                "Pages that already contain a Carton# line are rejected so labels "
                "are not double-stamped",
            ],
        ],
        col_fracs=[0.24, 0.76],
    )


def _where_table(S: dict) -> Table:
    return _half_table(
        S,
        ["Area", "Use for"],
        [
            ["Stamp Carton Numbers page", "Standalone upload, stamp, and download"],
            ["Download Template", "Exact starter workbook from public/templates"],
            ["OBZ Tool #2 (embedded)", "Same stamping panel inside FBA Box Contents"],
            ["Sidebar / My Space / search", "Open the BC Tools entry"],
        ],
        HALF_W,
    )


def _access_table(S: dict) -> Table:
    return _half_table(
        S,
        ["User", "Access"],
        [
            [
                "Every signed-in user",
                "Sees the page, search entry, and My Space tile "
                "(except Hello@warehouserepublic)",
            ],
            [
                "Superadmin",
                "Full access to the page",
            ],
            [
                "hello@warehouserepublic.com",
                "No sidebar link; route is blocked",
            ],
            [
                "Stamp API",
                "Uses FBA Box Contents authorization "
                "(allowlisted emails + superadmin)",
            ],
        ],
        HALF_W,
    )


def _limits_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Limit", "Value"],
        [
            ["Carton Numbers workbook", "15 MB (.xlsx / .xlsm)"],
            ["Per box-label PDF", "25 MB"],
            ["Per .zip archive", "100 MB"],
            ["Loose files per upload", "100"],
            ["PDFs after zip expand", "200"],
            ["Pages per PDF", "600"],
            ["Expanded archive total", "300 MB"],
        ],
        col_fracs=[0.4, 0.6],
    )


def _rollout_table(S: dict) -> Table:
    left = [
        Paragraph(
            "Confirm <b>Stamp Carton Numbers</b> appears under BC Tools "
            "for a normal signed-in user (not Hello)",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "<b>Download Template</b> opens <b>Carton Number - template.xlsx</b> "
            "with the sample sheet layout",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Stamp one workbook + one matching label PDF \u2014 expect a "
            "<b>\u2026-stamped.pdf</b> download",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Stamp one workbook + several PDFs \u2014 expect a single .zip of stamped PDFs",
            S["bullet"],
        ),
    ]
    right = [
        Paragraph(
            "Upload a PDF whose boxes do not match the sheet \u2014 expect a clear error, "
            "no partial stamp",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Workbook tab with no matching PDF is listed as unmatched on screen",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Confirm Hello@warehouserepublic does <b>not</b> see the sidebar link",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Confirm the same panel still works inside "
            "<b>FBA Box Contents \u2192 OBZ Tool #2</b>",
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
        title="Stamp Carton Numbers \u2014 Implementation Summary",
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
            "Stamp Carton Numbers writes <b>Carton#: &lt;SSCC&gt;</b> onto each page of "
            "an Amazon LTL box label PDF. Box numbers in the Carton Numbers workbook "
            "are matched to <b>Bn</b> tags on the labels. Batch mode accepts mixed "
            ".xlsx / .pdf / .zip uploads and returns one stamped PDF or a zip of them. "
            "Nothing is stored in the database\u2014files are processed in memory.",
            S["body"],
        ),
    ]
    right_bv = sec("BUSINESS VALUE") + [
        Paragraph(
            "Put the SSCC Carton# on every Amazon box label before freight pickup",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Stamp many shipments in one pass from one workbook + many PDFs or a zip",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Reject mismatched boxes / double-stamps before labels leave the dock",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Starter template download so staff use the correct sheet layout every time",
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
            "<b>/stamp-carton-numbers</b> and "
            "<b>POST /api/v1/fba-box-contents/stamp-obz2-carton-numbers-batch</b> "
            "are live, and "
            "<b>frontend/public/templates/Carton Number - template.xlsx</b> "
            "is included in the web/Electron build. Have a Carton Numbers workbook "
            "and matching Amazon LTL box label PDF ready for a smoke test.",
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
            "<b>Page access blocklist</b> \u2014 "
            "<b>stampCartonNumbersAccess.ts</b> "
            "(Hello@warehouserepublic blocked)",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "<b>Template file</b> \u2014 "
            "<b>Carton Number - template.xlsx</b> in "
            "<b>frontend/public/templates/</b>",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "<b>Stamp API auth</b> \u2014 currently "
            "<b>get_fba_box_contents_user</b> "
            "(same allowlist as FBA Box Contents)",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "<b>Label geometry</b> \u2014 stamp baseline near the bottom of a "
            "4.25\u00d76 in LTL page; revisit if Amazon changes layout",
            S["bullet"],
        ),
    ]
    right_where = sec("WHERE IT APPEARS") + [_where_table(S)]
    story.append(_two_col(left_maint, right_where))
    story.append(NextPageTemplate("Later"))
    story.append(PageBreak())

    story.append(Paragraph("CARTON NUMBERS WORKBOOK", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(_workbook_table(S))
    story.append(Spacer(1, 10))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))
    story.append(Paragraph("HOW MATCHING WORKS", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(_match_table(S))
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
            "No outbound network calls for the stamp itself (PyMuPDF + openpyxl)",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Rate-limited as a file upload; stamp runs are audited",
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
            "Shipped in <b>MSW Overwatch 4.1.0</b> as a standalone BC Tools page; "
            "access opened to every signed-in user except Hello in <b>4.1.1</b>, "
            "with the exact Carton Numbers template download added the same week",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Route: <b>/stamp-carton-numbers</b> \u00b7 API: "
            "<b>POST /api/v1/fba-box-contents/stamp-obz2-carton-numbers-batch</b> "
            "(multipart <b>files</b>); legacy single-pair endpoint also exists",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Also embedded under <b>FBA Box Contents \u2192 OBZ Tool #2</b> so staff "
            "already on that page can stamp without leaving the converter flow",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Does not replace Carton Numbers generation\u2014OBZ Tool #2 still builds "
            "the workbook; this only stamps SSCCs onto Amazon label PDFs",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Template file is served statically from the frontend build "
            "(same pattern as Manifest Generator)\u2014no backend call for download",
            S["bullet"],
        )
    )

    doc.build(story)
    return OUTPUT


if __name__ == "__main__":
    out = build_pdf()
    print(f"Wrote: {out}")
