"""
Generate MSW Overwatch-style implementation summary PDF for OBZ / SMW FBA INV.
Matches NFA and SMW Tool / Team Chat / Label Center format.

Run:  python docs/generate_obz_smw_fba_inv_implementation_summary.py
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
OUTPUT = ROOT / "docs" / "OBZ SMW FBA INV - Implementation Summary _ MSW Overwatch.pdf"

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

BADGE_BOTTOM = 220.0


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
            c.drawString(M_L, PAGE_H - 54, "OBZ / SMW FBA INV")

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
                        "<b>OBZ / SMW FBA INV</b> is live in MSW Overwatch as a BC Tool. "
                        "Superadmins upload an Amazon FBA inventory ledger and download a ZIP "
                        "with ready-to-use <b>FBA INV</b> workbooks for the OBZ weekly sales "
                        "report and the SMW sales-report masterfile\u2014without manually "
                        "splitting or reformatting rows.",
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
            "MSW Overwatch \u2014 OBZ / SMW FBA INV \u00b7 FastAPI-Keepa-Dashboard",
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
    widths = [width / len(headers)] * len(headers)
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
                "Sidebar <b>BC Tools \u2192 OBZ / SMW FBA INV</b> (superadmin only for now)",
            ],
            [
                "2. Get the ledger",
                "Download Amazon\u2019s FBA inventory ledger for the period as <b>.csv</b> "
                "or a <b>.zip</b> that contains the CSV",
            ],
            [
                "3. Upload &amp; download",
                "Drop the file on the page and click <b>Download</b>. The server returns "
                "a ZIP with two Excel workbooks named by ledger date",
            ],
            [
                "4. Use the sheets",
                "Copy or replace the <b>FBA INV</b> sheet into the OBZ weekly and SMW "
                "master sales-report workbooks as usual",
            ],
        ],
        col_fracs=[0.18, 0.82],
    )


def _where_table(S: dict) -> Table:
    return _half_table(
        S,
        ["Area", "Use for"],
        [
            ["BC Tools \u2192 OBZ / SMW FBA INV", "Upload ledger and download the split ZIP"],
            ["Navbar / My Space search", "Jump to the tool (superadmin + BC Tools)"],
            ["Audit log", "Records each run as <b>obz_smw_fba_inv.generate</b>"],
        ],
        HALF_W,
    )


def _output_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Output", "Details"],
        [
            [
                "ZIP package",
                "<b>OBZ_SMW FBA INV {M.D.YY}.zip</b> \u2014 two Excel files inside",
            ],
            [
                "OBZ weekly workbook",
                "<b>OBZ WEEKLY SALES REPORT WE {M.D.YY}.xlsx</b> \u2014 sheet "
                "<b>FBA INV</b> (Vendor header present)",
            ],
            [
                "SMW master workbook",
                "<b>SALES REPORT MASTERFILE {M.D.YY}.xlsx</b> \u2014 sheet "
                "<b>FBA INV</b> (column D still holds SMW)",
            ],
            [
                "Sheet columns",
                "Date \u00b7 FNSKU \u00b7 ASIN \u00b7 Vendor \u00b7 MSKU \u00b7 Title "
                "\u00b7 Disposition \u00b7 Ending Warehouse Balance \u00b7 Location",
            ],
            [
                "Success summary",
                "Ledger date, OBZ / SMW row counts, source rows, and dropped "
                "<b>amzn.gr</b> rows",
            ],
        ],
        col_fracs=[0.28, 0.72],
    )


def _access_table(S: dict) -> Table:
    return _half_table(
        S,
        ["User", "Access"],
        [
            ["Superadmin", "Full tool access (sidebar, route, and generate API)"],
            [
                "All other roles",
                "Tool hidden; API returns 403 \u2014 Only superadmin can perform this action",
            ],
        ],
        HALF_W,
    )


def _rollout_table(S: dict) -> Table:
    left = [
        Paragraph(
            "Confirm the link under <b>BC Tools</b> for a superadmin account",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Confirm non-superadmin users do not see the page",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Upload a sample Amazon inventory ledger (<b>.csv</b> or <b>.zip</b>)",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Verify the ZIP name includes the ledger date token",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Open the OBZ weekly file \u2014 sheet FBA INV, typed dates &amp; balances",
            S["bullet"],
        ),
    ]
    right = [
        Paragraph(
            "Open the SMW master file \u2014 SMW rows only, MSKU as text",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Confirm <b>amzn.gr</b> rows are dropped from both workbooks",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Paste FBA INV into the live weekly / master report templates",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Confirm the audit entry for the generate action",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Brief finance/ops that inventory tabs are automated; other tabs unchanged",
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
        title="OBZ / SMW FBA INV \u2014 Implementation Summary",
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
            "Staff upload Amazon\u2019s FBA inventory ledger (plain <b>.csv</b> or a "
            "<b>.zip</b> that contains one). The tool keeps only sellable Oboz and "
            "Smartwool rows, cleans MSKUs, remaps old SKUs / style codes to UPCs where "
            "possible, and builds two Excel files whose <b>FBA INV</b> sheets match "
            "the layouts used in the OBZ weekly and SMW master reports.",
            S["body"],
        ),
    ]
    right_bv = sec("BUSINESS VALUE") + [
        Paragraph("Ends manual split of one ledger into OBZ vs SMW inventory tabs", S["bullet"]),
        Spacer(1, 4),
        Paragraph("Consistent Excel typing (dates, integer balances, text MSKUs)", S["bullet"]),
        Spacer(1, 4),
        Paragraph("Automatic vendor detection from product titles", S["bullet"]),
        Spacer(1, 4),
        Paragraph("Drops Amazon <b>amzn.gr.*</b> rows that should not land in reports", S["bullet"]),
    ]
    story.append(_two_col(left_what, right_bv))
    story.append(Spacer(1, 10))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))
    story.append(Paragraph("SCOPE NOTE", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(
        Paragraph(
            "Builds the <b>FBA INV inventory tabs only</b>. Orders, sessions, FBM, and "
            "Keepa tabs still come from their own source files. Access is "
            "<b>superadmin only for now</b>.",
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

    left_proc = sec("WHAT GETS PROCESSED") + [
        Paragraph(
            "<b>Required columns</b> \u2014 Date, FNSKU, ASIN, MSKU, Title, Disposition, "
            "Ending Warehouse Balance, Location",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph("<b>SELLABLE only</b> \u2014 non-sellable dispositions are excluded", S["bullet"]),
        Spacer(1, 4),
        Paragraph(
            "<b>Vendor from title</b> \u2014 \u201cOboz\u201d \u2192 OBZ; "
            "\u201cSmartwool\u201d / \u201cSmart Wool\u201d (or Merino 250 Neck Gaiter) \u2192 SMW",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "<b>MSKU cleanup</b> \u2014 strip -FNSKU / _FBM; remap old SKUs and SW_ styles; "
            "drop amzn.gr.*",
            S["bullet"],
        ),
    ]
    right_where = sec("WHERE IT APPEARS") + [_where_table(S)]
    story.append(_two_col(left_proc, right_where))
    story.append(NextPageTemplate("Later"))
    story.append(PageBreak())

    story.append(Paragraph("WHAT YOU GET BACK", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(_output_table(S))
    story.append(Spacer(1, 12))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    left_access = sec("WHO HAS ACCESS") + [_access_table(S)]
    right_privacy = sec("PRIVACY &amp; SPEED") + [
        Paragraph("Runs inside MSW Overwatch \u2014 <b>no separate login</b>", S["bullet"]),
        Spacer(1, 4),
        Paragraph(
            "Upload capped at <b>60 MB</b> / <b>500,000</b> ledger rows; generate timeout up to 5 minutes",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph("Rate-limited like other file tools (<b>20 uploads/hour</b>)", S["bullet"]),
        Spacer(1, 4),
        Paragraph("Mapping uses bundled UPC maps plus optional Old SKUs catalog overlay", S["bullet"]),
    ]
    story.append(_two_col(left_access, right_privacy))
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
            "Shipped in <b>MSW Overwatch 4.0.4</b> under Shipments &amp; BC Tools",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Route: <b>/obz-smw-fba-inv</b> \u00b7 API: "
            "<b>POST /api/v1/obz-smw-fba-inv/generate</b>",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Access intentionally limited to <b>superadmin for now</b>; broader BC Tools "
            "roles can be opened later",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Does not replace full sales-report assembly \u2014 only the inventory ledger "
            "\u2192 FBA INV step",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Other brands in the same Amazon ledger are skipped (not written to either workbook)",
            S["bullet"],
        )
    )

    doc.build(story)
    return OUTPUT


if __name__ == "__main__":
    out = build_pdf()
    print(f"Wrote: {out}")
