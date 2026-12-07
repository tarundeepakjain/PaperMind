import html
import io
import re
from typing import List, Dict, Any, Optional
import fitz  # PyMuPDF


CANONICAL_SECTION_PATTERNS = [
    ("abstract", re.compile(r"^\s*(?:\d+\.?\s*)?abstract\b", re.I)),
    (
        "introduction",
        re.compile(r"^\s*(?:[ivxlcdm]+\.?\s*|\d+\.?\s*)?introduction\b", re.I),
    ),
    (
        "related_work",
        re.compile(
            r"^\s*(?:[ivxlcdm]+\.?\s*|\d+\.?\s*)?(?:related\s+work|literature\s+review|background(?:\s+and\s+related\s+work)?)\b",
            re.I,
        ),
    ),
    (
        "methodology",
        re.compile(
            r"^\s*(?:[ivxlcdm]+\.?\s*|\d+\.?\s*)?(?:methodology|methods?|materials\s+and\s+methods|proposed\s+(?:method|approach|framework)|approach|system\s+design|architecture)\b",
            re.I,
        ),
    ),
    (
        "experiments",
        re.compile(
            r"^\s*(?:[ivxlcdm]+\.?\s*|\d+\.?\s*)?(?:experiments?|experimental\s+setup|evaluation)\b",
            re.I,
        ),
    ),
    (
        "results",
        re.compile(
            r"^\s*(?:[ivxlcdm]+\.?\s*|\d+\.?\s*)?(?:results?(?:\s+and\s+discussion)?|findings)\b",
            re.I,
        ),
    ),
    (
        "discussion",
        re.compile(
            r"^\s*(?:[ivxlcdm]+\.?\s*|\d+\.?\s*)?(?:discussion|limitations?(?:\s+and\s+future\s+work)?)\b",
            re.I,
        ),
    ),
    (
        "conclusion",
        re.compile(
            r"^\s*(?:[ivxlcdm]+\.?\s*|\d+\.?\s*)?(?:conclusions?(?:\s+and\s+future\s+work)?|summary)\b",
            re.I,
        ),
    ),
    (
        "references",
        re.compile(
            r"^\s*(?:[ivxlcdm]+\.?\s*|\d+\.?\s*)?(?:references|bibliography)\b",
            re.I,
        ),
    ),
]


def _classify_section(title: str) -> str:
    clean = " ".join((title or "").split())
    for canonical, pattern in CANONICAL_SECTION_PATTERNS:
        if pattern.match(clean):
            return canonical
    return "other"


class PDFProcessor:
    @staticmethod
    def extract_document_data(
        file_bytes: bytes, chunk_size: int = 800, chunk_overlap: int = 150
    ) -> Dict[str, Any]:
        """
        Extracts total page count and logical overlapping text chunks from PDF bytes.
        """
        doc = fitz.open(stream=file_bytes, filetype="pdf")
        try:
            total_pages = len(doc)
            chunks: List[Dict[str, Any]] = []

            for page_idx in range(total_pages):
                page = doc[page_idx]
                page_num = page_idx + 1
                text = page.get_text("text")

                clean_text = " ".join(text.split())
                if not clean_text:
                    continue

                page_chunks = PDFProcessor.split_text(
                    clean_text, chunk_size, chunk_overlap
                )

                for chunk_text in page_chunks:
                    chunks.append(
                        {
                            "page_number": page_num,
                            "content": chunk_text,
                            "chunk_index": len(chunks),
                        }
                    )

            return {"total_pages": total_pages, "chunks": chunks}
        finally:
            doc.close()

    @staticmethod
    def extract_text_and_chunks(
        file_bytes: bytes, chunk_size: int = 800, chunk_overlap: int = 150
    ) -> List[Dict[str, Any]]:
        """
        Extracts text from a PDF in bytes and splits it into logical, overlapping chunks.
        Preserved for backwards compatibility.
        """
        return PDFProcessor.extract_document_data(
            file_bytes, chunk_size=chunk_size, chunk_overlap=chunk_overlap
        )["chunks"]

    @staticmethod
    def extract_pages_text(file_bytes: bytes) -> List[Dict[str, Any]]:
        """Extracts cleaned text per 1-indexed page."""
        doc = fitz.open(stream=file_bytes, filetype="pdf")
        try:
            pages = []
            for idx in range(len(doc)):
                raw = doc[idx].get_text("text")
                pages.append({"page_number": idx + 1, "text": raw})
            return pages
        finally:
            doc.close()

    @staticmethod
    def extract_basic_metadata(file_bytes: bytes) -> Dict[str, Any]:
        """Extracts PDF embedded metadata and first-page snippet."""
        doc = fitz.open(stream=file_bytes, filetype="pdf")
        try:
            meta = doc.metadata or {}
            first_page = doc[0].get_text("text") if len(doc) > 0 else ""
            year_match = re.search(r"\b(19\d{2}|20[0-3]\d)\b", first_page[:1800])
            doi_match = re.search(
                r"\b(10\.\d{4,9}/[-._;()/:A-Za-z0-9]+)\b", first_page
            )
            authors_raw = (meta.get("author") or "").strip()
            authors = [
                a.strip()
                for a in re.split(r"[,;]| and ", authors_raw)
                if a.strip()
            ]
            return {
                "title": (meta.get("title") or "").strip() or None,
                "authors": authors,
                "publication_year": int(year_match.group(1)) if year_match else None,
                "doi": doi_match.group(1).rstrip(".") if doi_match else None,
                "total_pages": len(doc),
            }
        finally:
            doc.close()

    @staticmethod
    def extract_sections(file_bytes: bytes) -> List[Dict[str, Any]]:
        """
        Extracts document outline / section headings with page numbers and canonical types.
        Uses PDF TOC when available and augments/falls back to line-based academic heading detection.
        """
        doc = fitz.open(stream=file_bytes, filetype="pdf")
        try:
            sections: List[Dict[str, Any]] = []
            toc = doc.get_toc(simple=True) or []
            seen_keys: set[tuple[str, int]] = set()

            for level, title, page_num in toc:
                clean_title = " ".join((title or "").split())
                if not clean_title or page_num < 1:
                    continue
                key = (clean_title.lower(), int(page_num))
                if key in seen_keys:
                    continue
                seen_keys.add(key)
                sections.append(
                    {
                        "title": clean_title,
                        "canonical_type": _classify_section(clean_title),
                        "page_number": int(page_num),
                        "level": int(level),
                    }
                )

            if len(sections) >= 3:
                return sections

            # Heuristic academic heading detection across pages
            for page_idx in range(len(doc)):
                page_num = page_idx + 1
                page_dict = doc[page_idx].get_text("dict")
                for block in page_dict.get("blocks", []):
                    if block.get("type") != 0:
                        continue
                    for line in block.get("lines", []):
                        spans = line.get("spans", [])
                        if not spans:
                            continue
                        line_text = " ".join(
                            "".join(s.get("text", "") for s in spans).split()
                        )
                        if not line_text or len(line_text) > 90:
                            continue
                        canonical = _classify_section(line_text)
                        max_size = max(s.get("size", 0) for s in spans)
                        is_bold = any(
                            "bold" in (s.get("font", "").lower())
                            or (s.get("flags", 0) & 16)
                            for s in spans
                        )
                        is_numbered_heading = bool(
                            re.match(r"^(?:\d+(?:\.\d+)?|[IVX]+)\.?\s+[A-Z]", line_text)
                        )
                        if canonical != "other" or (
                            (is_bold or max_size >= 11.5) and is_numbered_heading
                        ):
                            key = (line_text.lower(), page_num)
                            if key not in seen_keys:
                                seen_keys.add(key)
                                sections.append(
                                    {
                                        "title": line_text,
                                        "canonical_type": canonical,
                                        "page_number": page_num,
                                        "level": 2
                                        if re.match(r"^\d+\.\d+", line_text)
                                        else 1,
                                    }
                                )

            return sections
        finally:
            doc.close()

    @staticmethod
    def extract_references(file_bytes: bytes) -> List[Dict[str, Any]]:
        """
        Extracts reference entries starting from the References/Bibliography section.
        """
        pages = PDFProcessor.extract_pages_text(file_bytes)
        ref_start_idx: Optional[int] = None
        for idx, p in enumerate(pages):
            if re.search(
                r"(?im)^\s*(?:\d+\.?\s*)?(?:references|bibliography)\s*$",
                p["text"],
            ):
                ref_start_idx = idx
                break

        if ref_start_idx is None:
            # Check trailing 30% of document for inline reference markers
            ref_start_idx = max(0, len(pages) - max(1, len(pages) // 3))

        entries: List[Dict[str, Any]] = []
        buffer = ""
        buffer_page = pages[ref_start_idx]["page_number"] if pages else 1

        def flush_entry(raw_text: str, page_num: int):
            cleaned = " ".join(raw_text.split())
            if len(cleaned) < 20:
                return
            year_match = re.search(r"\b(19\d{2}|20[0-3]\d)\b", cleaned)
            # Strip leading [1] or 1. for cleaner display
            body = re.sub(r"^(?:\[\d+\]|\d+\.)\s*", "", cleaned)
            title_guess = body[:140]
            entries.append(
                {
                    "index": len(entries) + 1,
                    "raw": cleaned,
                    "title_guess": title_guess,
                    "year": int(year_match.group(1)) if year_match else None,
                    "page_number": page_num,
                }
            )

        in_refs = False
        for p in pages[ref_start_idx:]:
            lines = p["text"].splitlines()
            for line in lines:
                stripped = line.strip()
                if not stripped:
                    continue
                if re.match(
                    r"^(?:\d+\.?\s*)?(?:references|bibliography)\s*$",
                    stripped,
                    re.I,
                ):
                    in_refs = True
                    continue
                if not in_refs and re.match(r"^(?:\[1\]|1\.)\s+[A-Z]", stripped):
                    in_refs = True
                if not in_refs:
                    continue

                if re.match(r"^(?:\[\d+\]|\d+\.)\s+", stripped):
                    if buffer:
                        flush_entry(buffer, buffer_page)
                    buffer = stripped
                    buffer_page = p["page_number"]
                else:
                    buffer = f"{buffer} {stripped}".strip()

        if buffer:
            flush_entry(buffer, buffer_page)

        return entries[:120]

    @staticmethod
    def render_region_png(
        file_bytes: bytes,
        page_number: int,
        rect: Dict[str, float],
        zoom: float = 2.0,
    ) -> Dict[str, Any]:
        """
        Crops a normalized (0..1) region from a PDF page into PNG bytes for Figure/Table/Equation analysis.
        """
        doc = fitz.open(stream=file_bytes, filetype="pdf")
        try:
            if page_number < 1 or page_number > len(doc):
                raise ValueError(f"Page {page_number} out of range.")
            page = doc[page_number - 1]
            pr = page.rect
            x0 = max(0.0, min(1.0, float(rect.get("x0", 0.0)))) * pr.width
            y0 = max(0.0, min(1.0, float(rect.get("y0", 0.0)))) * pr.height
            x1 = max(0.0, min(1.0, float(rect.get("x1", 1.0)))) * pr.width
            y1 = max(0.0, min(1.0, float(rect.get("y1", 1.0)))) * pr.height

            if x1 - x0 < 8 or y1 - y0 < 8:
                raise ValueError("Selected region is too small.")

            clip = fitz.Rect(x0, y0, x1, y1)
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=clip)
            region_text = " ".join(page.get_text("text", clip=clip).split())
            page_text = " ".join(page.get_text("text").split())
            return {
                "png_bytes": pix.tobytes("png"),
                "region_text": region_text,
                "page_text": page_text[:3000],
            }
        finally:
            doc.close()

    @staticmethod
    def markdown_to_pdf_bytes(title: str, markdown_text: str) -> bytes:
        """
        Renders a clean, printable multi-page PDF document from research notes or literature review text.
        """
        page_width, page_height = 595, 842  # A4
        margin = 48
        content_rect = fitz.Rect(margin, margin, page_width - margin, page_height - margin)

        # Convert basic Markdown into clean HTML for fitz.Story
        lines_html: List[str] = [
            f"<h1>{html.escape(title)}</h1>",
            "<hr/>",
        ]
        for raw_line in (markdown_text or "").splitlines():
            line = raw_line.rstrip()
            if not line:
                lines_html.append("<p></p>")
            elif line.startswith("### "):
                lines_html.append(f"<h3>{html.escape(line[4:])}</h3>")
            elif line.startswith("## "):
                lines_html.append(f"<h2>{html.escape(line[3:])}</h2>")
            elif line.startswith("# "):
                lines_html.append(f"<h2>{html.escape(line[2:])}</h2>")
            elif line.startswith("- ") or line.startswith("* "):
                lines_html.append(f"<p>&bull; {html.escape(line[2:])}</p>")
            else:
                escaped = html.escape(line)
                escaped = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", escaped)
                lines_html.append(f"<p>{escaped}</p>")

        html_doc = f"""
        <html>
        <head>
        <style>
            body {{ font-family: Helvetica, Arial, sans-serif; font-size: 10.5pt; line-height: 1.45; color: #111111; }}
            h1 {{ font-size: 16pt; margin-bottom: 6pt; }}
            h2 {{ font-size: 13pt; margin-top: 12pt; margin-bottom: 4pt; }}
            h3 {{ font-size: 11pt; margin-top: 10pt; margin-bottom: 3pt; }}
            p {{ margin: 3pt 0; }}
            hr {{ border: none; border-top: 1px solid #cccccc; margin-bottom: 10pt; }}
        </style>
        </head>
        <body>{''.join(lines_html)}</body>
        </html>
        """

        story = fitz.Story(html=html_doc)
        buf = io.BytesIO()
        writer = fitz.DocumentWriter(buf)
        mediabox = fitz.Rect(0, 0, page_width, page_height)
        try:
            more = True
            while more:
                dev = writer.begin_page(mediabox)
                more, _ = story.place(content_rect)
                story.draw(dev)
                writer.end_page()
            writer.close()
            return buf.getvalue()
        except Exception:
            try:
                writer.close()
            except Exception:
                pass
            raise

    @staticmethod
    def find_passage_rects(
        file_bytes: bytes, page_number: int, passage: str
    ) -> Dict[str, Any]:
        """
        Locates normalized (0..1) bounding boxes on a specific PDF page for a cited passage.
        Returns {"matched": bool, "page_number": int, "rects": [...]}.
        """
        normalized = " ".join((passage or "").split())
        if not normalized or page_number < 1:
            return {"matched": False, "page_number": page_number, "rects": []}

        doc = fitz.open(stream=file_bytes, filetype="pdf")
        try:
            if page_number > len(doc):
                return {"matched": False, "page_number": page_number, "rects": []}

            page = doc[page_number - 1]
            page_rect = page.rect
            if page_rect.width <= 0 or page_rect.height <= 0:
                return {"matched": False, "page_number": page_number, "rects": []}

            raw_rects: List[fitz.Rect] = []

            if len(normalized) <= 160:
                raw_rects = page.search_for(normalized)

            if not raw_rects:
                words = normalized.split(" ")
                window_size = 7 if len(words) >= 7 else len(words)
                step = 5 if window_size >= 6 else max(1, window_size)
                seen_boxes: set[tuple[float, float, float, float]] = set()

                for i in range(0, len(words), step):
                    phrase = " ".join(words[i : i + window_size]).strip()
                    if len(phrase) < 12 and len(words) > 4:
                        continue
                    matches = page.search_for(phrase)
                    for r in matches:
                        key = (
                            round(r.x0, 1),
                            round(r.y0, 1),
                            round(r.x1, 1),
                            round(r.y1, 1),
                        )
                        if key not in seen_boxes:
                            seen_boxes.add(key)
                            raw_rects.append(r)

            normalized_rects = [
                {
                    "x0": max(0.0, min(1.0, r.x0 / page_rect.width)),
                    "y0": max(0.0, min(1.0, r.y0 / page_rect.height)),
                    "x1": max(0.0, min(1.0, r.x1 / page_rect.width)),
                    "y1": max(0.0, min(1.0, r.y1 / page_rect.height)),
                }
                for r in raw_rects
            ]

            return {
                "matched": len(normalized_rects) > 0,
                "page_number": page_number,
                "rects": normalized_rects,
            }
        finally:
            doc.close()

    @staticmethod
    def split_text(text: str, chunk_size: int, chunk_overlap: int) -> List[str]:
        """
        Splits a single block of text into chunks, attempting to align splitting
        points on sentence boundaries or spaces to maintain semantic coherence.
        """
        if len(text) <= chunk_size:
            return [text]

        chunks = []
        start = 0
        while start < len(text):
            end = start + chunk_size

            if end < len(text):
                boundary = -1
                search_start = start + int(chunk_size * 0.6)

                for punctuation in [". ", "? ", "! "]:
                    pos = text.rfind(punctuation, search_start, end)
                    if pos != -1:
                        boundary = pos + len(punctuation)
                        break

                if boundary == -1:
                    pos = text.rfind(" ", search_start, end)
                    if pos != -1:
                        boundary = pos + 1

                if boundary != -1:
                    end = boundary

            chunk = text[start:end].strip()
            if chunk:
                chunks.append(chunk)

            next_start = end - chunk_overlap

            if next_start <= start:
                start = end
            else:
                start = next_start

        return chunks
