"""
Generate MSW Overwatch-style implementation summary for the Warehouse1
Label Station missed scans (SKUs that looked missing) and the prints that
never started.

Run:  python docs/generate_warehouse1_label_station_issue_summary.py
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
OUTPUT = (
    ROOT
    / "docs"
    / "Warehouse1 Label Station - Implementation Summary _ MSW Overwatch.pdf"
)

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
            c.setFont("SegoeUI-Bold", 18)
            c.setFillColor(C_TITLE)
            c.drawString(M_L, PAGE_H - 52, "Warehouse1 \u2014 Label Station misses")

            c.setFont("SegoeUI", 11)
            c.setFillColor(C_SUBTITLE)
            c.drawString(M_L, PAGE_H - 71, "Implementation summary \u2014 MSW Overwatch")

            c.setFont("SegoeUI-Bold", 10)
            c.setFillColor(C_META_BOLD)
            c.drawRightString(PAGE_W - M_R, PAGE_H - 46, "MetroShoe Warehouse")

            c.setFont("SegoeUI", 9)
            c.setFillColor(C_SUBTITLE)
            c.drawRightString(PAGE_W - M_R, PAGE_H - 60, "October 2026 \u00b7 App v3.8.5")

            c.setFillColor(C_ACCENT_BAR)
            c.rect(M_L, PAGE_H - 84.25, C_W, 2.25, fill=1, stroke=0)

            badge_y_top = 95.125
            badge_y_bottom = 214.0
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
                Paragraph("STATUS: SHIPPED IN APP v3.8.5", s_status),
                Spacer(1, 6),
                Paragraph(
                    "Warehouse1 looked signed in, but Supabase had already deleted "
                    "that shared session. Scans for UPC, short SKU, and FNSKU returned "
                    "<b>401</b> and Label Station showed <b>Not in catalog</b>, so print "
                    "never started. The same items still resolved on other logins.",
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
            "MSW Overwatch \u2014 Warehouse1 Label Station \u00b7 FastAPI-Keepa-Dashboard",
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
        data.append(
            [Paragraph(cell, S["td"] if i else S["td_b"]) for i, cell in enumerate(row)]
        )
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


def build() -> None:
    _reg_fonts()
    S = _make_styles()
    story: list = []

    story.append(Spacer(1, 140))

    story.append(Paragraph("Problem", S["section"]))
    story.append(
        Paragraph(
            "<b>warehouse1@metroshoewarehouse.com</b> intermittently failed Label Station "
            "search. The same UPC, short SKU, or FNSKU returned a product on one scan and "
            "<b>Not in catalog</b> on the next. Other accounts found those items in the same "
            "catalog. Because print waits on a successful lookup, the station also could not "
            "print those labels. There was no Zebra or ZPL error \u2014 print never started.",
            S["body"],
        )
    )
    story.append(Spacer(1, 10))
    story.append(_divider())
    story.append(Spacer(1, 10))

    left_seen = [
        Paragraph("What the station saw", S["section"]),
        Paragraph("\u2022 Scan or search sometimes finds the item", S["bullet"]),
        Paragraph("\u2022 The next scan of the same code misses", S["bullet"]),
        Paragraph("\u2022 Status shows <b>Not in catalog</b>", S["bullet"]),
        Paragraph("\u2022 Ready to print never appears", S["bullet"]),
        Paragraph("\u2022 The screen still looks signed in", S["bullet"]),
    ]
    right_ruled = [
        Paragraph("What it was not", S["section"]),
        Paragraph("\u2022 Not a missing row in <b>warehouse_products</b>", S["bullet"]),
        Paragraph("\u2022 Not a Warehouse1-only catalog filter", S["bullet"]),
        Paragraph("\u2022 Not UPC vs FNSKU vs short SKU", S["bullet"]),
        Paragraph("\u2022 Not a printer, DPI, or label-size fault", S["bullet"]),
        Paragraph("\u2022 Not limited to one kind of barcode", S["bullet"]),
    ]
    story.append(_two_col(left_seen, right_ruled))
    story.append(Spacer(1, 12))
    story.append(_divider())
    story.append(Spacer(1, 10))

    story.append(Paragraph("How a scan becomes a print", S["section"]))
    story.append(
        Paragraph(
            "The scan box sends one string to <b>GET /api/v1/warehouse-products/lookup</b>. "
            "The server matches <b>upc</b>, then short <b>sku</b>, then <b>fnsku</b> on the "
            "shared table. A hit loads the product and, on Enter, prints or queues it. A miss "
            "clears the product, so the print path is never called.",
            S["body"],
        )
    )

    story.append(NextPageTemplate("later"))
    story.append(PageBreak())

    story.append(Paragraph("Errors encountered", S["section"]))
    story.append(
        Paragraph(
            "Render logs for the Warehouse1 station (client <b>174.77.146.221</b>) showed a "
            "dead login, not a catalog 404. The same token was used for lookups.",
            S["body"],
        )
    )
    story.append(Spacer(1, 6))
    story.append(
        _simple_table(
            S,
            ["Where", "Error", "What it meant"],
            [
                [
                    "Supabase auth",
                    "HTTP <b>403</b> <b>session_not_found</b> \u2014 \u201cSession from session_id claim in JWT does not exist\u201d",
                    "The browser still held a token. Supabase had already deleted that session.",
                ],
                [
                    "API",
                    "HTTP <b>401 Unauthorized</b> on <b>/notifications/unread-count</b> and <b>/auth/presence/heartbeat</b>",
                    "Every call with that token failed the same way, including Label Station lookup.",
                ],
                [
                    "Label Station",
                    "Lookup <b>401</b> shown as <b>Not in catalog</b>",
                    "Any failed lookup was treated like a missing SKU. A real miss is HTTP <b>404</b> only.",
                ],
                [
                    "Print",
                    "No printer error",
                    "Pending print was dropped because the product never loaded.",
                ],
            ],
            col_fracs=[0.18, 0.46, 0.36],
        )
    )
    story.append(Spacer(1, 12))
    story.append(_divider())
    story.append(Spacer(1, 10))

    story.append(Paragraph("Why it came and went", S["section"]))
    story.append(
        Paragraph(
            "Several computers shared one Warehouse1 login. Sign-out used "
            "<b>supabase.auth.signOut()</b> with no scope. In supabase-js v2 that default is "
            "<b>global</b>: it deletes every session for the account. The 1:00 AM Central "
            "station logout, a manual sign-out, or one browser closing the session did this "
            "for every other Warehouse1 screen.",
            S["body"],
        )
    )
    story.append(Spacer(1, 6))
    story.append(
        Paragraph(
            "Those other screens kept the saved token. It had not expired locally, so the UI "
            "still looked signed in. The 401 handler read that same session, retried, and "
            "failed again. While the session was dead, every scan missed. A fresh sign-in on "
            "that computer worked until the next global sign-out.",
            S["body"],
        )
    )
    story.append(Spacer(1, 6))
    story.append(
        Paragraph(
            "A second race could paint the same miss: each keystroke starts a lookup after "
            "200ms, and Enter starts another immediately. Whichever response finished last "
            "used to overwrite the screen, so a late failure could replace a good hit.",
            S["body"],
        )
    )

    story.append(PageBreak())

    story.append(Paragraph("What shipped in 3.8.5", S["section"]))
    story.append(
        _simple_table(
            S,
            ["Change", "Result"],
            [
                [
                    "Sign-out is <b>local</b> to this browser (<b>signOut({ scope: 'local' })</b>)",
                    "Navbar, 1:00 AM logout, MFA, and a failed session no longer delete the other stations\u2019 login.",
                ],
                [
                    "Administrator force-logout stays server-wide",
                    "That path still revokes every session. Each browser only clears its own saved login.",
                ],
                [
                    "Dead token returns to the login page",
                    "On 401 \u201cInvalid authentication credentials,\u201d the app refreshes once. If that fails, this browser signs out and shows \u201cThis station was signed out. Sign in to continue.\u201d",
                ],
                [
                    "<b>Not in catalog</b> only for HTTP 404",
                    "401 says the station was signed out. Any other lookup failure says \u201cLookup failed. Scan again.\u201d",
                ],
                [
                    "Only the latest lookup may update the screen",
                    "A slower, older request cannot clear a newer hit or cancel its print.",
                ],
                [
                    "Label1\u2013Label8 and Pack1\u2013Pack6",
                    "Separate floor logins with the same station access, so one station\u2019s session is not Warehouse1\u2019s session.",
                ],
            ],
            col_fracs=[0.42, 0.58],
        )
    )
    story.append(Spacer(1, 8))
    story.append(
        Paragraph(
            "Desktop clients pick this up as <b>3.8.5</b> (startup, every 4 hours, after sleep, "
            "or Check for Updates). The web app gets it on the next refresh after deploy.",
            S["body"],
        )
    )
    story.append(Spacer(1, 12))
    story.append(_divider())
    story.append(Spacer(1, 10))

    story.append(Paragraph("Lookup result vs what the screen says", S["section"]))
    story.append(
        _simple_table(
            S,
            ["Lookup result", "Before", "After 3.8.5"],
            [
                ["HTTP 200, row found", "Ready to print", "Ready to print (unchanged)"],
                ["HTTP 404, no row", "Not in catalog", "Not in catalog"],
                ["HTTP 401, dead session", "Not in catalog \u2014 no print", "Login page, or \u201cThis station was signed out\u201d"],
                ["Other lookup error", "Not in catalog", "\u201cLookup failed. Scan again.\u201d"],
                ["Older request finishes last", "Could wipe a good hit", "Ignored"],
            ],
            col_fracs=[0.28, 0.34, 0.38],
        )
    )

    story.append(PageBreak())

    story.append(Paragraph("Test plan", S["section"]))
    for line in [
        "\u2022 Scan a known UPC, short SKU, and FNSKU on Warehouse1 \u2192 product loads and status is <b>Ready to print</b>",
        "\u2022 Enter on a hit in Electron \u2192 the label prints; no \u201cPrint failed\u201d when the catalog row exists",
        "\u2022 Same codes on another login still resolve (shared <b>warehouse_products</b> catalog)",
        "\u2022 Sign out on one Warehouse1 browser \u2192 other computers on that account keep scanning",
        "\u2022 After 1:00 AM Central, only that station returns to login; it does not kill the others",
        "\u2022 Force logout from User Management \u2192 every station must sign in again",
        "\u2022 A code that is truly absent \u2192 <b>Not in catalog</b> (404), not a sign-in message",
        "\u2022 Type quickly, then scan a second code before the first lookup returns \u2192 the screen follows the latest code only",
        "\u2022 Label1\u2013Label8 and Pack1\u2013Pack6 open Label Station, FNSKU Labels, FNSKU Pack Station, and Freight Class",
    ]:
        story.append(Paragraph(line, S["bullet"]))
        story.append(Spacer(1, 2))

    story.append(Spacer(1, 10))
    story.append(_divider())
    story.append(Spacer(1, 10))

    left_risk = [
        Paragraph("Risks still open", S["section"]),
        Paragraph(
            "\u2022 A station left on an old desktop build still uses global sign-out until it installs <b>3.8.5</b>",
            S["bullet"],
        ),
        Spacer(1, 3),
        Paragraph(
            "\u2022 A real catalog gap (404) is still <b>Not in catalog</b> and will not print until the row is imported",
            S["bullet"],
        ),
        Spacer(1, 3),
        Paragraph(
            "\u2022 Sharing one login across many PCs is still fragile if any old client signs out globally",
            S["bullet"],
        ),
    ]
    right_success = [
        Paragraph("Success criteria", S["section"]),
        Paragraph(
            "\u2022 A SKU that exists for other users also resolves on Warehouse1",
            S["bullet"],
        ),
        Spacer(1, 3),
        Paragraph(
            "\u2022 A dead session goes to the login page instead of a fake catalog miss",
            S["bullet"],
        ),
        Spacer(1, 3),
        Paragraph(
            "\u2022 One station signing out does not stop printing on the others",
            S["bullet"],
        ),
        Spacer(1, 10),
        Paragraph("Files", S["section"]),
        Paragraph("\u2022 <b>frontend/src/lib/supabase.ts</b> \u2014 local sign-out", S["bullet"]),
        Paragraph("\u2022 <b>frontend/src/services/api.ts</b> \u2014 401 handling", S["bullet"]),
        Paragraph("\u2022 <b>frontend/src/components/scanner/LabelStation.tsx</b>", S["bullet"]),
        Paragraph("\u2022 <b>frontend/src/lib/nightlyStationLogout.ts</b>", S["bullet"]),
    ]
    story.append(_two_col(left_risk, right_success))

    doc = BaseDocTemplate(
        str(OUTPUT),
        pagesize=letter,
        leftMargin=M_L,
        rightMargin=M_R,
        topMargin=M_B,
        bottomMargin=M_B + 12,
    )

    frame1 = Frame(
        M_L,
        M_B + 12,
        C_W,
        PAGE_H - M_B - 12 - 90,
        id="p1",
        leftPadding=0,
        rightPadding=0,
        topPadding=0,
        bottomPadding=0,
    )
    frame_later = Frame(
        M_L,
        M_B + 12,
        C_W,
        PAGE_H - M_B - 12 - 52,
        id="later",
        leftPadding=0,
        rightPadding=0,
        topPadding=0,
        bottomPadding=0,
    )

    doc.addPageTemplates(
        [
            PageTemplate(id="first", frames=[frame1], onPage=_make_page_callback(1)),
            PageTemplate(id="later", frames=[frame_later], onPage=_make_page_callback(2)),
        ]
    )

    doc.build(story)
    print(f"Wrote {OUTPUT}")


if __name__ == "__main__":
    build()
