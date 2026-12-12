"""Create and verify PDF / DOCX / XLSX / Markdown / ZIP outputs."""
from __future__ import annotations

import io
import re
import zipfile
from xml.sax.saxutils import escape


def _inline(text: str) -> str:
    t = escape(text)
    t = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", t)
    t = re.sub(r"(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)", r"<i>\1</i>", t)
    t = re.sub(r"`(.+?)`", r"<font face='Courier'>\1</font>", t)
    return t


def make_pdf(title: str, markdown: str) -> bytes:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import ListFlowable, ListItem, Paragraph, SimpleDocTemplate, Spacer

    ss = getSampleStyleSheet()
    body = ParagraphStyle("b", parent=ss["BodyText"], fontSize=10.5, leading=15, spaceAfter=6)
    h1 = ParagraphStyle("h1", parent=ss["Heading1"], fontSize=20, spaceAfter=10)
    h2 = ParagraphStyle("h2", parent=ss["Heading2"], fontSize=14, spaceBefore=10, spaceAfter=6)
    h3 = ParagraphStyle("h3", parent=ss["Heading3"], fontSize=12, spaceBefore=8, spaceAfter=4)
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=18 * mm,
                            bottomMargin=18 * mm, title=title)
    flow = [Paragraph(escape(title), h1), Spacer(1, 4)]
    bullets: list[str] = []

    def flush():
        nonlocal bullets
        if bullets:
            flow.append(ListFlowable([ListItem(Paragraph(_inline(b), body)) for b in bullets], bulletType="bullet", leftIndent=14))
            bullets = []

    for raw in markdown.splitlines():
        line = raw.rstrip()
        if re.match(r"^\s*([-*]|\d+\.)\s+", line):
            bullets.append(re.sub(r"^\s*([-*]|\d+\.)\s+", "", line))
            continue
        flush()
        if not line.strip():
            continue
        if line.startswith("### "):
            flow.append(Paragraph(_inline(line[4:]), h3))
        elif line.startswith("## "):
            flow.append(Paragraph(_inline(line[3:]), h2))
        elif line.startswith("# "):
            flow.append(Paragraph(_inline(line[2:]), h2))
        else:
            flow.append(Paragraph(_inline(line), body))
    flush()
    doc.build(flow)
    return buf.getvalue()


def make_docx(title: str, markdown: str) -> bytes:
    from docx import Document

    doc = Document()
    doc.add_heading(title, 0)
    for raw in markdown.splitlines():
        line = raw.rstrip()
        if not line.strip():
            continue
        if line.startswith("### "):
            doc.add_heading(line[4:], 3)
        elif line.startswith("## "):
            doc.add_heading(line[3:], 2)
        elif line.startswith("# "):
            doc.add_heading(line[2:], 1)
        elif re.match(r"^\s*[-*]\s+", line):
            doc.add_paragraph(re.sub(r"^\s*[-*]\s+", "", line), style="List Bullet")
        elif re.match(r"^\s*\d+\.\s+", line):
            doc.add_paragraph(re.sub(r"^\s*\d+\.\s+", "", line), style="List Number")
        else:
            p = doc.add_paragraph()
            for i, part in enumerate(re.split(r"\*\*(.+?)\*\*", line)):
                p.add_run(part).bold = i % 2 == 1
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def make_xlsx(spec: dict) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    wb.remove(wb.active)
    for sheet in (spec.get("sheets") or [])[:8]:
        ws = wb.create_sheet(re.sub(r"[\[\]\*\?/\\:]", "-", str(sheet.get("name", "Sheet")))[:31] or "Sheet")
        cols = [str(c) for c in sheet.get("columns", [])]
        ws.append(cols)
        for c in ws[1]:
            c.font = Font(bold=True, color="FFFFFF")
            c.fill = PatternFill("solid", fgColor="2B2F3A")
            c.alignment = Alignment(vertical="center")
        for row in (sheet.get("rows") or [])[:2000]:
            ws.append([_cell(v) for v in row])
        for i, col in enumerate(cols, 1):
            width = max([len(col)] + [len(str(r[i - 1])) for r in (sheet.get("rows") or [])[:200] if len(r) >= i])
            ws.column_dimensions[get_column_letter(i)].width = min(60, max(10, width + 2))
        ws.freeze_panes = "A2"
    if not wb.worksheets:
        wb.create_sheet("Sheet")
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _cell(v):
    if isinstance(v, (int, float)) or v is None:
        return v
    s = str(v)
    # prevent spreadsheet formula injection from untrusted web text
    return "'" + s if s[:1] in ("=", "+", "-", "@") and not re.fullmatch(r"-?\d+(\.\d+)?", s) else s


def make_zip(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)
    return buf.getvalue()


def verify(name: str, data: bytes) -> str | None:
    """Return None if the file opens correctly, otherwise a short problem description."""
    ext = name.rsplit(".", 1)[-1].lower()
    try:
        if ext == "pdf":
            from pypdf import PdfReader

            if len(PdfReader(io.BytesIO(data)).pages) < 1:
                return "PDF has no pages"
        elif ext == "docx":
            from docx import Document

            Document(io.BytesIO(data))
        elif ext == "xlsx":
            from openpyxl import load_workbook

            load_workbook(io.BytesIO(data))
        elif ext == "zip":
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                if z.testzip() is not None:
                    return "ZIP is corrupt"
        elif not data:
            return "File is empty"
    except Exception as e:
        return f"Could not open {ext}: {type(e).__name__}"
    return None
