"""Unit tests read uploads in-process for speed; tests/test_upload_security.py switches the isolated child process on for its own cases.

The suite runs with PDF intake enabled so the existing PDF tests exercise the readers. tests/test_pdf_intake_pause.py sets the
pilot pause itself, both ways, and checks the paused path."""
import os

os.environ.setdefault("CT_ISOLATE_PARSING", "0")
os.environ.setdefault("CT_PDF_INTAKE_ENABLED", "1")
