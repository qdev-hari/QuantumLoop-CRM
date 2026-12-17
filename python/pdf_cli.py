"""Render a PDF with the unchanged Flask builders (SPEC 11).

    python pdf_cli.py invoice < payload.json > out.pdf
    python pdf_cli.py project-report < payload.json > out.pdf

Reads one JSON object on stdin and writes the PDF bytes to stdout. Exits non-zero with a
message on stderr on failure. A Python process exists only while a PDF is being made.
"""
import json
import os
import sys
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

# invoice_pdf.py looks for static/logo.png next to itself; point it at assets/.
os.makedirs(os.path.join(HERE, "static"), exist_ok=True)
_static_logo = os.path.join(HERE, "static", "logo.png")
_asset_logo = os.path.join(HERE, "assets", "logo.png")
if not os.path.exists(_static_logo) and os.path.exists(_asset_logo):
    try:
        import shutil
        shutil.copyfile(_asset_logo, _static_logo)
    except OSError:
        pass


def _num(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def invoice(payload):
    from invoice_pdf import build_invoice_pdf

    items = [
        {
            "name": i.get("name", ""),
            "code": i.get("code", "") or "",
            "qty": _num(i.get("qty")),
            "rate": _num(i.get("rate")),
            "tax_pct": _num(i.get("tax_pct")),
        }
        for i in payload.get("items", [])
    ]
    buf = build_invoice_pdf(
        payload.get("company") or {"name": ""},
        payload.get("bill_to") or {},
        payload.get("ship_to") or {},
        payload.get("invoice_no", ""),
        payload.get("date_str", ""),
        items,
        payload.get("notes", "") or "",
        [t for t in (payload.get("terms") or []) if isinstance(t, str)],
        payload.get("bank") or {},
        _num(payload.get("cgst_pct")),
        _num(payload.get("sgst_pct")),
        _num(payload.get("received_amount")),
        igst_pct=_num(payload.get("igst_pct")),
        tax_mode=payload.get("tax_mode") or "INTRA",
        ship_state=payload.get("ship_state", "") or "",
        logo=payload.get("logo", True),
    )
    return buf.getvalue()


def project_report(payload):
    from project_report_pdf import build_project_report_pdf

    today = payload.get("today")
    today = date.fromisoformat(today) if today else None
    logo = payload.get("logo", True)
    if not isinstance(logo, str):
        logo = _asset_logo if logo and os.path.exists(_asset_logo) else None
    buf = build_project_report_pdf(
        payload.get("company") or {"name": ""},
        payload.get("project") or {"name": ""},
        payload.get("tasks") or [],
        today=today,
        logo_path=logo,
        statuses=payload.get("statuses"),
    )
    return buf.getvalue()


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in ("invoice", "project-report"):
        sys.stderr.write("usage: pdf_cli.py invoice|project-report < payload.json\n")
        return 2
    try:
        payload = json.load(sys.stdin)
        data = invoice(payload) if sys.argv[1] == "invoice" else project_report(payload)
    except Exception as exc:  # noqa: BLE001 - report every failure to the caller
        sys.stderr.write(f"{type(exc).__name__}: {exc}\n")
        return 1
    sys.stdout.buffer.write(data)
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
