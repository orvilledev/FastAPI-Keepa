"""
Generate MSW Overwatch-style implementation summary PDF for Label Station II.
Matches DNK Label Station / Team Chat / NFA and SMW Tool format.

Run:  python docs/generate_label_station_ii_implementation_summary.py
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
OUTPUT = ROOT / "docs" / "Label Station II - Implementation Summary _ MSW Overwatch.pdf"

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

BADGE_BOTTOM = 222.0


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
            c.drawString(M_L, PAGE_H - 54, "Label Station II")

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
                        "<b>Label Station II</b> is live in MSW Overwatch as a warehouse "
                        "scan-and-print tool. Staff scan an <b>FNSKU</b>, resolve it through "
                        "the existing Label Station catalog, and print a fixed "
                        "<b>2.25\u2033 \u00d7 1.25\u2033</b> vendor label (description, color, "
                        "MPN, size, UPC barcode) from a dedicated Label Station II catalog\u2014"
                        "with sharper native-font Zebra output on desktop.",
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
            "MSW Overwatch \u2014 Label Station II \u00b7 FastAPI-Keepa-Dashboard",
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
                "Sidebar <b>Warehouse Tools \u2192 Label Station II</b>",
            ],
            [
                "2. Import catalog",
                "(Office) Download the template, fill UPC / External ID / Description / "
                "Vendor / Size / Color / MPN, then <b>Import</b>",
            ],
            [
                "3. Confirm mapping",
                "Check catalog count and that imported UPCs show an FNSKU "
                "(or \u201cNot in Label Station\u201d until Label Station is updated)",
            ],
            [
                "4. Set print prefs",
                "Choose <b>Auto-print</b> or <b>Queue</b>, set copies (1\u201399), "
                "and pick the Zebra printer / DPI on desktop",
            ],
            [
                "5. Scan &amp; print",
                "Scan <b>FNSKU</b> (or UPC / External ID). Desktop sends native ZPL; "
                "browser downloads PDF",
            ],
        ],
        col_fracs=[0.18, 0.82],
    )


def _where_table(S: dict) -> Table:
    return _half_table(
        S,
        ["Area", "Use for"],
        [
            ["Label Station II", "Scan, preview, print / queue, catalog browse"],
            ["Catalog import panel", "Template download and spreadsheet upsert (office)"],
            ["Label Station (original)", "Amazon warehouse labels; source of FNSKU for II"],
            ["Audit log", "Print, queue print, PDF download, import, delete"],
        ],
        HALF_W,
    )


def _label_table(S: dict) -> Table:
    return _simple_table(
        S,
        ["Item", "Details"],
        [
            [
                "Stock size",
                "<b>2.25\u2033 \u00d7 1.25\u2033</b> \u2014 same physical stock as Label Station Medium",
            ],
            [
                "Printed fields",
                "Vendor \u00b7 Description \u00b7 Color \u00b7 MPN \u00b7 Size (large, right) "
                "\u00b7 <b>UPC</b> Code 128 + human-readable UPC",
            ],
            [
                "Desktop print",
                "Native-font ZPL (<b>^A0</b> + Code 128) to the selected Zebra; "
                "DPI 203 / 300 / 600",
            ],
            [
                "Browser print",
                "PDF download (one page per label copy); no direct Zebra from the web tab",
            ],
            [
                "Scan modes",
                "<b>Auto-print</b> (default) or <b>Queue</b> then Print all \u2014 qty 1\u201399",
            ],
        ],
        col_fracs=[0.24, 0.76],
    )


def _access_table(S: dict) -> Table:
    return _half_table(
        S,
        ["User", "Access"],
        [
            [
                "Label Station users",
                "Keepa, warehouse, admin, superadmin \u2014 scan, lookup, list, print / PDF",
            ],
            [
                "MSW Overwatch / admin / superadmin",
                "Import catalog, download template, delete products",
            ],
            [
                "Warehouse-only",
                "Can scan and print; catalog updates are office-managed",
            ],
        ],
        HALF_W,
    )


def _rollout_table(S: dict) -> Table:
    left = [
        Paragraph(
            "Confirm Label Station II appears under Warehouse Tools",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Run DB migration <b>create_label_station2_products.sql</b>",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Verify Label Station already has FNSKU \u2194 UPC rows",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Download II template and import a pilot spreadsheet",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Confirm import summary (imported / invalid / missing FNSKU)",
            S["bullet"],
        ),
    ]
    right = [
        Paragraph(
            "Scan a known FNSKU \u2014 status Ready to print",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Print one label on Zebra (desktop) and preview PDF (web)",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Test queue mode: add several, Print all",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Confirm warehouse-only can print but cannot import",
            S["bullet"],
        ),
        Spacer(1, 5),
        Paragraph(
            "Brief floor staff: scan FNSKU; barcode on label is UPC",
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
        title="Label Station II \u2014 Implementation Summary",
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
            "Label Station II is a second labeling station beside classic Label Station. "
            "It keeps a <b>separate product catalog</b> (vendor, description, size, color, "
            "MPN) and looks up <b>FNSKU \u2192 UPC</b> from the Label Station catalog at "
            "scan time. The printed label uses the same Medium stock size, with layout "
            "tuned for retail/vendor fields rather than Amazon FNSKU barcodes.",
            S["body"],
        ),
    ]
    right_bv = sec("BUSINESS VALUE") + [
        Paragraph(
            "Vendor-branded labels without mixing them into the Amazon Label Station catalog",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph("Warehouse scans FNSKU; office maintains the vendor spreadsheet", S["bullet"]),
        Spacer(1, 4),
        Paragraph("Auto-print or queue modes match existing Label Station habits", S["bullet"]),
        Spacer(1, 4),
        Paragraph("Sharper Zebra prints via native fonts and larger type", S["bullet"]),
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
            "Load the <b>Label Station</b> catalog so FNSKUs resolve to UPCs, then import "
            "the <b>Label Station II</b> spreadsheet (UPC + vendor fields). UPCs missing "
            "from Label Station can be imported into II, but their FNSKU cannot be scanned "
            "until Label Station has them.",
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
            "<b>Label Station catalog</b> \u2014 FNSKU \u2194 UPC mapping (required for "
            "scanning by FNSKU)",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "<b>Label Station II catalog</b> \u2014 vendor label fields keyed by UPC "
            "(import .xlsx / .csv)",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "<b>Printer settings</b> \u2014 saved separately from Label Station "
            "(first use can fall back to Label Station\u2019s printer)",
            S["bullet"],
        ),
    ]
    right_where = sec("WHERE IT APPEARS") + [_where_table(S)]
    story.append(_two_col(left_maint, right_where))
    story.append(NextPageTemplate("Later"))
    story.append(PageBreak())

    story.append(Paragraph("LABEL &amp; PRINT DETAILS", S["section"]))
    story.append(_divider(C_W))
    story.append(Spacer(1, 6))
    story.append(_label_table(S))
    story.append(Spacer(1, 12))
    story.append(_divider(C_W))
    story.append(Spacer(1, 8))

    left_access = sec("WHO HAS ACCESS") + [_access_table(S)]
    right_privacy = sec("PRIVACY &amp; SPEED") + [
        Paragraph(
            "Lives inside MSW Overwatch \u2014 <b>same login</b> as other warehouse tools",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "FNSKU is <b>never stored</b> in the II table; always joined from Label Station",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph(
            "Import capped at <b>15 MB</b>; printer / mode prefs saved separately from Label Station",
            S["bullet"],
        ),
        Spacer(1, 4),
        Paragraph("Lookup and list are read-only; print / import / delete are audited", S["bullet"]),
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
            "Shipped in <b>MSW Overwatch 4.0.4</b> \u2014 new FNSKU scan-and-print station "
            "with its own catalog",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Route: <b>/label-station-2</b> \u00b7 Does not replace classic Label Station",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Catalog table: <b>label_station2_products</b> (UPC unique; no FNSKU column by design)",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Physical barcode on the label is the <b>UPC</b>, not the FNSKU\u2014intentional "
            "for vendor/retail labeling",
            S["bullet"],
        )
    )
    story.append(Spacer(1, 4))
    story.append(
        Paragraph(
            "Existing Label Station workflows, sizes, and Print ID options are unchanged",
            S["bullet"],
        )
    )

    doc.build(story)
    return OUTPUT


if __name__ == "__main__":
    out = build_pdf()
    print(f"Wrote: {out}")
