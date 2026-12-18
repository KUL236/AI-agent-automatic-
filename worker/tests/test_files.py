from agent.tools import files_read, files_write


def test_pdf_docx_xlsx_roundtrip():
    md = "# Title\n\nSome **bold** text with [1].\n\n- one\n- two\n\n## Sources\n- [1] Example — https://example.com"
    pdf = files_write.make_pdf("Report", md)
    docx = files_write.make_docx("Report", md)
    xlsx = files_write.make_xlsx({"sheets": [{"name": "Compare", "columns": ["Tool", "Price"], "rows": [["A", 10], ["=HYPERLINK(1)", "x"]]}]})
    for name, data in (("r.pdf", pdf), ("r.docx", docx), ("r.xlsx", xlsx)):
        assert files_write.verify(name, data) is None
    assert "Title" in files_read.read_file("r.pdf", pdf)
    assert "bold" in files_read.read_file("r.docx", docx)
    sheet = files_read.read_file("r.xlsx", xlsx)
    assert "Tool | Price" in sheet and "'=HYPERLINK" in sheet  # formula injection neutralised


def test_verify_detects_corrupt_files():
    assert files_write.verify("bad.pdf", b"not a pdf") is not None
    assert files_write.verify("bad.xlsx", b"nope") is not None


def test_csv_and_text_reading():
    assert "a | b" in files_read.read_file("x.csv", b"a,b\n1,2\n")
    assert files_read.read_file("x.py", b"print(1)") == "print(1)"
