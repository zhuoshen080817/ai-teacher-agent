"""PPTX / PDF 课件文本提取。"""

from io import BytesIO
from pathlib import Path

from pptx import Presentation

try:
    import pdfplumber
except ImportError:  # pragma: no cover - 运行时可选回退
    pdfplumber = None  # type: ignore[assignment]

try:
    import PyPDF2
except ImportError:  # pragma: no cover - 运行时可选回退
    PyPDF2 = None  # type: ignore[assignment]


def extract_ppt_text(content: bytes) -> str:
    """提取 PPT 每页文本框、表格与备注中的文字。"""
    presentation = Presentation(BytesIO(content))
    sections: list[str] = []

    for index, slide in enumerate(presentation.slides, start=1):
        lines: list[str] = []

        for shape in slide.shapes:
            if shape.has_text_frame:
                text = shape.text_frame.text.strip()
                if text:
                    lines.append(text)

            if shape.has_table:
                for row in shape.table.rows:
                    cells = [
                        cell.text.strip()
                        for cell in row.cells
                    ]
                    if any(cells):
                        lines.append(" | ".join(cells))

        if slide.has_notes_slide:
            notes = slide.notes_slide.notes_text_frame.text.strip()
            if notes:
                lines.append(f"[备注] {notes}")

        if lines:
            sections.append(
                f"## 第 {index} 页\n" + "\n".join(lines)
            )

    return "\n\n".join(sections).strip()


def extract_pdf_text(content: bytes) -> str:
    """提取 PDF 每页正文与表格中的文字，按与 PPTX 相同的分节格式返回。"""
    sections: list[str] = []

    if pdfplumber is not None:
        with pdfplumber.open(BytesIO(content)) as pdf:
            for index, page in enumerate(pdf.pages, start=1):
                lines: list[str] = []
                text = (page.extract_text() or "").strip()
                if text:
                    lines.append(text)

                for table in page.extract_tables() or []:
                    for row in table or []:
                        cells = [
                            (cell or "").strip()
                            for cell in row
                        ]
                        if any(cells):
                            lines.append(" | ".join(cells))

                if lines:
                    sections.append(
                        f"## 第 {index} 页\n" + "\n".join(lines)
                    )
        return "\n\n".join(sections).strip()

    if PyPDF2 is not None:
        reader = PyPDF2.PdfReader(BytesIO(content))
        for index, page in enumerate(reader.pages, start=1):
            text = (page.extract_text() or "").strip()
            if text:
                sections.append(f"## 第 {index} 页\n{text}")
        return "\n\n".join(sections).strip()

    raise RuntimeError("未安装 PDF 解析库（pdfplumber / PyPDF2）")


def extract_courseware_text(content: bytes, filename: str) -> str:
    """按文件扩展名分派提取 PPTX 或 PDF 课件文字。"""
    suffix = Path(filename or "").suffix.lower()
    if suffix == ".pdf":
        return extract_pdf_text(content)
    if suffix == ".pptx":
        return extract_ppt_text(content)
    raise ValueError("仅支持 .pptx 或 .pdf 格式的课件")
