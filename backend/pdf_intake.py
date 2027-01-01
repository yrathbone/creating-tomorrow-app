"""A reversible, server-enforced pause on PDF intake (pilot setting).

While the pause is in effect, an uploaded PDF is refused before any PDF reader, parser worker, or document fallback to the AI
provider is reached. Word (.docx), plain text (.txt) and manual entry are not affected.

The pause is the default. To turn PDF intake back on, set CT_PDF_INTAKE_ENABLED to 1, true, yes or on. Any other value, or no
value, keeps the pause in effect. The setting is read on every check, so it can change without a code change.

A file counts as a PDF when its name ends in .pdf, its declared type is application/pdf, or the PDF header (%PDF-) appears in its
first 1,024 bytes. The content check means a PDF with its usual header, renamed to .docx or .txt, is refused too. A Word or text
file does not carry that header there. A file whose header sits further in, under a name that is not .pdf, is never given to a
PDF reader: the Word and text paths do not parse PDFs.
"""
import os

PDF_INTAKE_ENV = "CT_PDF_INTAKE_ENABLED"
# Shown on pages that differ: some have a box to paste into, some need a file. So it names only what every upload page accepts;
# pdf-intake.js adds whatever else a particular page offers.
PDF_PAUSED_MESSAGE = (
    "PDF uploads are temporarily unavailable. Choose a Word (.docx) or text (.txt) file instead."
)
_ON_VALUES = frozenset({"1", "true", "yes", "on"})
_HEADER_WINDOW = 1024  # the PDF header is looked for within the first 1,024 bytes (see the module note)
_PDF_HEADER = b"%PDF-"


class PdfIntakePaused(ValueError):
    """A PDF was offered while PDF intake is paused. A ValueError, so routes answer it like any other unreadable file: a friendly 400."""


def pdf_intake_enabled() -> bool:
    return os.environ.get(PDF_INTAKE_ENV, "").strip().lower() in _ON_VALUES


def looks_like_pdf(filename: str | None, content_type: str | None, content: bytes) -> bool:
    name = (filename or "").strip().lower()
    declared = (content_type or "").split(";", 1)[0].strip().lower()
    return name.endswith(".pdf") or declared == "application/pdf" or _PDF_HEADER in content[:_HEADER_WINDOW]


def check_upload(filename: str | None, content_type: str | None, content: bytes) -> None:
    """Refuses a PDF while PDF intake is paused. Every upload path calls this before it reads, parses or forwards a file."""
    if not pdf_intake_enabled() and looks_like_pdf(filename, content_type, content):
        raise PdfIntakePaused(PDF_PAUSED_MESSAGE)


def public_status() -> dict:
    """What the pages need in order to offer only the formats the server will accept. It holds nothing about a member or a file."""
    return {"pdf_intake_enabled": pdf_intake_enabled()}
