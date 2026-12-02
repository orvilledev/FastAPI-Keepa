"""
Generate Daily Runs Import Mode and proposed maintenance flow diagrams.

Outputs PNG + SVG into docs/ (same naming style as implementation summaries).

Run:  python docs/generate_flow_diagrams.py
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
FONTS_DIR = Path(r"C:\Windows\Fonts")

C_BG = (255, 255, 255)
C_FG = (17, 24, 39)
C_MUTED = (107, 114, 128)
C_CARD = (249, 250, 251)
C_BORDER = (31, 41, 55)
C_BLUE = (37, 99, 235)
C_ORANGE = (234, 88, 12)
C_GREEN = (22, 163, 74)
C_RED = (220, 38, 38)
C_CYAN = (8, 145, 178)


def _font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    name = "segoeuib.ttf" if bold else "segoeui.ttf"
    path = FONTS_DIR / name
    try:
        return ImageFont.truetype(str(path), size)
    except OSError:
        return ImageFont.load_default()


def _center_text(
    draw: ImageDraw.ImageDraw,
    xy: tuple[int, int, int, int],
    lines: list[str],
    font: ImageFont.ImageFont,
    fill: tuple[int, int, int],
    gap: int = 4,
) -> None:
    x0, y0, x1, y1 = xy
    heights = []
    widths = []
    for line in lines:
        bbox = draw.textbbox((0, 0), line, font=font)
        widths.append(bbox[2] - bbox[0])
        heights.append(bbox[3] - bbox[1])
    total_h = sum(heights) + gap * (len(lines) - 1)
    y = y0 + (y1 - y0 - total_h) // 2
    cx = (x0 + x1) // 2
    for line, h, w in zip(lines, heights, widths):
        draw.text((cx - w // 2, y), line, font=font, fill=fill)
        y += h + gap


def _box(
    draw: ImageDraw.ImageDraw,
    xy: tuple[int, int, int, int],
    lines: list[str],
    accent: tuple[int, int, int],
    font: ImageFont.ImageFont,
    font_sub: ImageFont.ImageFont | None = None,
) -> None:
    x0, y0, x1, y1 = xy
    draw.rounded_rectangle(xy, radius=10, fill=C_CARD, outline=C_BORDER, width=2)
    draw.rectangle((x0, y0, x0 + 6, y1), fill=accent)
    if len(lines) == 1:
        _center_text(draw, xy, lines, font, C_FG)
    else:
        title, *rest = lines
        mid = y0 + (y1 - y0) // 2
        _center_text(draw, (x0 + 8, y0 + 4, x1, mid + 2), [title], font, C_FG)
        _center_text(
            draw,
            (x0 + 8, mid - 2, x1, y1 - 4),
            rest,
            font_sub or font,
            C_MUTED,
        )


def _diamond(
    draw: ImageDraw.ImageDraw,
    cx: int,
    cy: int,
    w: int,
    h: int,
    lines: list[str],
    font: ImageFont.ImageFont,
) -> None:
    pts = [(cx, cy - h // 2), (cx + w // 2, cy), (cx, cy + h // 2), (cx - w // 2, cy)]
    draw.polygon(pts, fill=C_CARD, outline=C_BORDER)
    # thicken outline
    draw.line(pts + [pts[0]], fill=C_BORDER, width=2)
    _center_text(draw, (cx - w // 2 + 8, cy - h // 2 + 8, cx + w // 2 - 8, cy + h // 2 - 8), lines, font, C_FG)


def _arrow(draw: ImageDraw.ImageDraw, x1: int, y1: int, x2: int, y2: int) -> None:
    draw.line((x1, y1, x2, y2), fill=C_FG, width=2)
    # arrow head toward (x2, y2)
    import math

    angle = math.atan2(y2 - y1, x2 - x1)
    size = 8
    left = (
        x2 - size * math.cos(angle - 0.45),
        y2 - size * math.sin(angle - 0.45),
    )
    right = (
        x2 - size * math.cos(angle + 0.45),
        y2 - size * math.sin(angle + 0.45),
    )
    draw.polygon([(x2, y2), left, right], fill=C_FG)


def _label(draw: ImageDraw.ImageDraw, x: int, y: int, text: str, font: ImageFont.ImageFont) -> None:
    draw.text((x, y), text, font=font, fill=C_MUTED)


def generate_import_mode_png(path: Path) -> None:
    w, h = 900, 1480
    img = Image.new("RGB", (w, h), C_BG)
    draw = ImageDraw.Draw(img)
    title_f = _font(22, bold=True)
    box_f = _font(14, bold=True)
    sub_f = _font(12)
    small_f = _font(11)

    draw.text((40, 24), "Daily Runs — Import Mode", font=title_f, fill=C_FG)
    draw.text(
        (40, 56),
        "Uploaded Keepa file  ·  Scope: Manage UPCs  ·  Compare: MAP",
        font=sub_f,
        fill=C_MUTED,
    )

    # legend
    legend_y = 88
    for i, (color, label) in enumerate(
        [(C_BLUE, "Process"), (C_ORANGE, "Decision"), (C_GREEN, "Hit / email"), (C_RED, "Fail / skip")]
    ):
        x = 40 + i * 160
        draw.rounded_rectangle((x, legend_y, x + 18, legend_y + 18), radius=4, fill=color)
        draw.text((x + 26, legend_y), label, font=small_f, fill=C_FG)

    cx = w // 2
    box_w = 420
    box_h = 64
    y = 130

    steps = [
        (C_BLUE, ["1 · Vendor Daily Run", "Import Mode selected"]),
        (C_BLUE, ["2 · Schedule or Trigger Import", "Run Now uses same path"]),
        (C_BLUE, ["3 · Latest uploaded Keepa report", "scheduler_uploaded_reports"]),
    ]
    for accent, lines in steps:
        _box(draw, (cx - box_w // 2, y, cx + box_w // 2, y + box_h), lines, accent, box_f, sub_f)
        _arrow(draw, cx, y + box_h, cx, y + box_h + 28)
        y += box_h + 28

    # parse decision
    _diamond(draw, cx, y + 44, 220, 88, ["Parse ready?", "completed?"], box_f)
    _label(draw, cx - 150, y + 28, "no", small_f)
    _arrow(draw, cx - 110, y + 44, 130, y + 44)
    _box(draw, (40, y + 16, 130, y + 72), ["Wait / skip", "or fail job"], C_RED, small_f, small_f)
    _arrow(draw, cx, y + 88, cx, y + 118)
    _label(draw, cx + 8, y + 96, "yes", small_f)
    y += 118

    mid_steps = [
        (C_BLUE, ["4 · Normalize rows · col H price", "A UPC · F seller · H price"]),
        (C_BLUE, ["5 · Scope = Manage UPCs", "File is comparison input only"]),
        (C_BLUE, ["6 · Load Manage MAP", "Per-vendor UPC MAP values"]),
    ]
    for accent, lines in mid_steps:
        _box(draw, (cx - box_w // 2, y, cx + box_w // 2, y + box_h), lines, accent, box_f, sub_f)
        _arrow(draw, cx, y + box_h, cx, y + box_h + 28)
        y += box_h + 28

    _diamond(draw, cx, y + 48, 250, 96, ["UPC overlap?", "file ∩ Manage UPCs"], box_f)
    _label(draw, cx - 170, y + 32, "no", small_f)
    _arrow(draw, cx - 125, y + 48, 130, y + 48)
    _box(draw, (40, y + 20, 130, y + 76), ["Fail job", "no overlap"], C_RED, small_f, small_f)
    _arrow(draw, cx, y + 96, cx, y + 126)
    _label(draw, cx + 8, y + 104, "yes", small_f)
    y += 126

    _box(
        draw,
        (cx - box_w // 2, y, cx + box_w // 2, y + box_h),
        ["7 · Compare uploaded price to MAP", "First candidate below MAP"],
        C_BLUE,
        box_f,
        sub_f,
    )
    _arrow(draw, cx, y + box_h, cx, y + box_h + 28)
    y += box_h + 28

    _diamond(draw, cx, y + 44, 220, 88, ["Below MAP?", "off-price hit"], box_f)
    _label(draw, cx - 150, y + 28, "no", small_f)
    _arrow(draw, cx - 110, y + 44, 150, y + 44)
    _box(draw, (40, y + 16, 150, y + 72), ["No alert", "keep payload"], C_MUTED, small_f, small_f)
    # rejoin from no-alert
    draw.line((95, y + 72, 95, y + 118), fill=C_FG, width=2)
    draw.line((95, y + 118, cx, y + 118), fill=C_FG, width=2)
    _arrow(draw, cx, y + 88, cx, y + 118)
    _label(draw, cx + 8, y + 96, "yes", small_f)
    y += 118

    end_steps = [
        (C_GREEN, ["8 · Write price_alerts", "Synthetic Keepa payload"]),
        (C_GREEN, ["9 · Excel report + email", "Once per job id"]),
        (C_BLUE, ["10 · Refresh Analytics", "Off-price snapshots"]),
    ]
    for i, (accent, lines) in enumerate(end_steps):
        _box(draw, (cx - box_w // 2, y, cx + box_w // 2, y + box_h), lines, accent, box_f, sub_f)
        if i < len(end_steps) - 1:
            _arrow(draw, cx, y + box_h, cx, y + box_h + 28)
            y += box_h + 28
        else:
            y += box_h + 20

    draw.text(
        (40, h - 36),
        "MSW Overwatch  ·  Daily Runs Import Mode flow",
        font=small_f,
        fill=C_MUTED,
    )
    img.save(path, "PNG")


def generate_maintenance_png(path: Path) -> None:
    w, h = 1000, 1180
    img = Image.new("RGB", (w, h), C_BG)
    draw = ImageDraw.Draw(img)
    title_f = _font(22, bold=True)
    box_f = _font(14, bold=True)
    sub_f = _font(12)
    small_f = _font(11)

    draw.text((40, 24), "Proposed Maintenance — Web vs Electron", font=title_f, fill=C_FG)
    draw.text(
        (40, 56),
        "Independent flags  ·  Routed by X-Client-Type  ·  Bypass still applies",
        font=sub_f,
        fill=C_MUTED,
    )

    legend_y = 88
    for i, (color, label) in enumerate(
        [(C_BLUE, "Web"), (C_CYAN, "Electron"), (C_GREEN, "Allow"), (C_RED, "Block")]
    ):
        x = 40 + i * 150
        draw.rounded_rectangle((x, legend_y, x + 18, legend_y + 18), radius=4, fill=color)
        draw.text((x + 26, legend_y), label, font=small_f, fill=C_FG)

    cx = w // 2
    y = 130
    box_w = 400
    box_h = 60

    _box(
        draw,
        (cx - box_w // 2, y, cx + box_w // 2, y + box_h),
        ["1 · Superadmin sets flags", "User Management"],
        C_BLUE,
        box_f,
        sub_f,
    )
    _arrow(draw, cx, y + box_h, cx, y + box_h + 28)
    y += box_h + 28

    _diamond(draw, cx, y + 48, 260, 96, ["Which clients?", "independent flags"], box_f)
    # left web only
    _label(draw, 70, y + 20, "web only", small_f)
    draw.line((cx - 130, y + 48, 140, y + 48), fill=C_FG, width=2)
    _arrow(draw, 140, y + 48, 140, y + 110)
    _box(draw, (70, y + 110, 210, y + 170), ["Web on", "Electron off"], C_BLUE, box_f, sub_f)
    # right electron only
    _label(draw, w - 160, y + 20, "electron only", small_f)
    draw.line((cx + 130, y + 48, w - 140, y + 48), fill=C_FG, width=2)
    _arrow(draw, w - 140, y + 48, w - 140, y + 110)
    _box(draw, (w - 210, y + 110, w - 70, y + 170), ["Electron on", "Web off"], C_CYAN, box_f, sub_f)
    # center both/neither
    _arrow(draw, cx, y + 96, cx, y + 110)
    _label(draw, cx + 8, y + 100, "both / neither", small_f)
    _box(
        draw,
        (cx - 140, y + 110, cx + 140, y + 170),
        ["Both on or both off", "Same for all clients"],
        C_MUTED,
        box_f,
        sub_f,
    )

    # merge
    merge_y = y + 200
    draw.line((140, y + 170, 140, merge_y), fill=C_FG, width=2)
    draw.line((w - 140, y + 170, w - 140, merge_y), fill=C_FG, width=2)
    draw.line((cx, y + 170, cx, merge_y), fill=C_FG, width=2)
    draw.line((140, merge_y, w - 140, merge_y), fill=C_FG, width=2)
    _arrow(draw, cx, merge_y, cx, merge_y + 24)
    y = merge_y + 24

    _box(
        draw,
        (cx - box_w // 2, y, cx + box_w // 2, y + box_h),
        ["2 · Request · X-Client-Type", "web or electron header"],
        C_BLUE,
        box_f,
        sub_f,
    )
    _arrow(draw, cx, y + box_h, cx, y + box_h + 28)
    y += box_h + 28

    _diamond(draw, cx, y + 44, 240, 88, ["Client type?", "route by header"], box_f)
    left_x, right_x = 220, w - 220
    _label(draw, left_x - 10, y + 20, "web", small_f)
    _label(draw, right_x - 20, y + 20, "electron", small_f)
    draw.line((cx - 120, y + 44, left_x, y + 44), fill=C_FG, width=2)
    draw.line((cx + 120, y + 44, right_x, y + 44), fill=C_FG, width=2)
    _arrow(draw, left_x, y + 44, left_x, y + 100)
    _arrow(draw, right_x, y + 44, right_x, y + 100)

    _diamond(draw, left_x, y + 144, 200, 88, ["Web flag on?", "maintenance_web"], box_f)
    _diamond(draw, right_x, y + 144, 220, 88, ["Electron flag on?", "maintenance_electron"], box_f)

    # no paths to allow
    allow_y = y + 320
    _label(draw, 40, y + 144, "no", small_f)
    _label(draw, w - 50, y + 144, "no", small_f)
    draw.line((left_x - 100, y + 144, 50, y + 144), fill=C_FG, width=2)
    draw.line((50, y + 144, 50, allow_y), fill=C_FG, width=2)
    draw.line((right_x + 110, y + 144, w - 50, y + 144), fill=C_FG, width=2)
    draw.line((w - 50, y + 144, w - 50, allow_y), fill=C_FG, width=2)
    draw.line((50, allow_y, w - 50, allow_y), fill=C_FG, width=2)
    _arrow(draw, cx, allow_y, cx, allow_y + 24)

    # yes -> bypass
    by_y = y + 220
    _arrow(draw, left_x, y + 188, left_x, by_y)
    _arrow(draw, right_x, y + 188, right_x, by_y)
    _label(draw, left_x + 8, y + 196, "yes", small_f)
    _label(draw, right_x + 8, y + 196, "yes", small_f)
    _diamond(draw, left_x, by_y + 40, 180, 80, ["Bypass?", "admin / list"], box_f)
    _diamond(draw, right_x, by_y + 40, 180, 80, ["Bypass?", "admin / list"], box_f)

    # bypass yes joins allow
    draw.line((left_x - 90, by_y + 40, 50, by_y + 40), fill=C_FG, width=2)
    draw.line((right_x + 90, by_y + 40, w - 50, by_y + 40), fill=C_FG, width=2)
    _label(draw, left_x - 120, by_y + 20, "yes", small_f)
    _label(draw, right_x + 96, by_y + 20, "yes", small_f)

    # bypass no -> block
    block_y = by_y + 110
    _arrow(draw, left_x, by_y + 80, left_x, block_y)
    _arrow(draw, right_x, by_y + 80, right_x, block_y)
    _label(draw, left_x + 8, by_y + 88, "no", small_f)
    _label(draw, right_x + 8, by_y + 88, "no", small_f)
    _box(
        draw,
        (left_x - 110, block_y, left_x + 110, block_y + 56),
        ["Maintenance page", "API blocked"],
        C_RED,
        box_f,
        sub_f,
    )
    _box(
        draw,
        (right_x - 110, block_y, right_x + 110, block_y + 56),
        ["Maintenance page", "API blocked"],
        C_RED,
        box_f,
        sub_f,
    )

    allow_box_y = allow_y + 24
    _box(
        draw,
        (cx - 180, allow_box_y, cx + 180, allow_box_y + 60),
        ["App works normally", "Flag off or bypass"],
        C_GREEN,
        box_f,
        sub_f,
    )

    draw.text(
        (40, h - 70),
        "Example: Web on + Electron off → browser blocked, desktop open",
        font=sub_f,
        fill=C_MUTED,
    )
    draw.text(
        (40, h - 46),
        "Today: one global flag  ·  Proposed: two independent flags",
        font=sub_f,
        fill=C_MUTED,
    )
    draw.text(
        (40, h - 24),
        "MSW Overwatch  ·  Proposed maintenance setup",
        font=small_f,
        fill=C_MUTED,
    )
    img.save(path, "PNG")


def main() -> None:
    import_png = DOCS / "Daily Runs Import Mode - Flow Diagram _ MSW Overwatch.png"
    maint_png = DOCS / "Proposed Maintenance Web Electron - Flow Diagram _ MSW Overwatch.png"

    generate_import_mode_png(import_png)
    generate_maintenance_png(maint_png)

    print(f"Wrote {import_png.name}")
    print(f"Wrote {maint_png.name}")
    print("SVG diagrams are maintained as standalone files in docs/.")


if __name__ == "__main__":
    main()
