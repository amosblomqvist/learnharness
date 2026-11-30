"""Extract a PowerPoint deck into material a video can be planned from.

Always (python-pptx): slide titles, bullets with indent level, tables, speaker
notes, embedded pictures. If LibreOffice (`soffice`) is on PATH: also a PNG render of
every slide, so diagrams drawn natively in PowerPoint (charts, SmartArt,
shapes) can be shown. Without it, slides whose diagrams could not be captured
are listed in `uncaptured`.

Install:  pip install python-pptx pymupdf      (pymupdf only needed for renders)
Optional: brew install --cask libreoffice  /  apt install libreoffice

Usage:
    python extract_pptx.py deck.pptx OUT_DIR [--slides 3-9,12] [--no-render]

    from video_utils.extract_pptx import extract_pptx
    res = extract_pptx("deck.pptx", "assets/deck", slides={3, 4, 5})

Writes OUT_DIR/slides.md, OUT_DIR/pictures/slide{N}_{i}.{ext},
OUT_DIR/renders/slide{N}.png (renders only with LibreOffice).
"""
import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE, PP_PLACEHOLDER

# Slide furniture, not content
_FURNITURE = {PP_PLACEHOLDER.SLIDE_NUMBER, PP_PLACEHOLDER.FOOTER, PP_PLACEHOLDER.DATE}

_NATIVE_TYPES = {MSO_SHAPE_TYPE.GROUP, MSO_SHAPE_TYPE.CHART, MSO_SHAPE_TYPE.DIAGRAM,
                 MSO_SHAPE_TYPE.FREEFORM, MSO_SHAPE_TYPE.LINE}


def parse_slide_range(spec: str) -> set[int]:
    """'3-5,9' -> {3, 4, 5, 9}."""
    out = set()
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            lo, hi = part.split("-", 1)
            out.update(range(int(lo), int(hi) + 1))
        else:
            out.add(int(part))
    return out


def _image_ext(image) -> str:
    """python-pptx sniffs the format with PIL, which fails on EMF/WMF etc.; fall back to the filename."""
    try:
        return image.ext
    except Exception:
        return (Path(image.filename or "").suffix.lstrip(".") or "bin").lower()


def _is_native_graphic(shape) -> bool:
    if shape.__class__.__name__ == "GraphicFrame":  # chart, SmartArt, OLE... but tables are text
        return not shape.has_table
    st = shape.shape_type
    if st in _NATIVE_TYPES:
        return True
    if st == MSO_SHAPE_TYPE.AUTO_SHAPE:
        return not (shape.has_text_frame and shape.text_frame.text.strip())
    return False


def _walk(shapes):
    """Yield shapes, descending into groups (the group itself is yielded too)."""
    for sh in shapes:
        yield sh
        if sh.shape_type == MSO_SHAPE_TYPE.GROUP:
            yield from _walk(sh.shapes)


def _slide_record(slide, number: int, pic_dir: Path) -> dict:
    title_shape = slide.shapes.title
    title = title_shape.text_frame.text.strip() if title_shape is not None else ""
    bullets, pictures, tables, native = [], [], [], False

    for sh in _walk(slide.shapes):
        if title_shape is not None and sh.shape_id == title_shape.shape_id:
            continue
        if sh.is_placeholder and sh.placeholder_format.type in _FURNITURE:
            continue
        if _is_native_graphic(sh):
            native = True
        if getattr(sh, "has_table", False):
            tables.append([[cell.text.strip() for cell in row.cells] for row in sh.table.rows])
            continue
        image = None
        try:
            image = sh.image  # Picture and picture placeholders
        except (AttributeError, ValueError):
            pass
        if image is not None:
            pic_dir.mkdir(parents=True, exist_ok=True)
            p = pic_dir / f"slide{number}_{len(pictures) + 1}.{_image_ext(image)}"
            p.write_bytes(image.blob)
            pictures.append(str(p))
            continue
        if getattr(sh, "has_text_frame", False) and sh.has_text_frame:
            for para in sh.text_frame.paragraphs:
                text = para.text.strip()
                if text:
                    bullets.append([para.level, text])

    notes = ""
    if slide.has_notes_slide:
        notes = slide.notes_slide.notes_text_frame.text.strip()

    return {"number": number, "title": title, "bullets": bullets, "tables": tables, "notes": notes,
            "pictures": pictures, "has_native_graphics": native, "render": None}


_PDF_FILTER = 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}'


def _render_slides(pptx_path: Path, numbers: list[int], render_dir: Path,
                   total_slides: int) -> dict[int, str]:
    """Convert via LibreOffice to PDF, then rasterize the requested slides. Returns {number: png}."""
    import fitz  # pymupdf
    render_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        # Hidden slides are skipped by default, which would shift every later page
        subprocess.run(["soffice", "--headless", "--convert-to", _PDF_FILTER, "--outdir", tmp, str(pptx_path)],
                       check=True, capture_output=True, timeout=300)
        pdf = Path(tmp) / (pptx_path.stem + ".pdf")
        doc = fitz.open(pdf)
        if len(doc) != total_slides:
            print(f"  PDF has {len(doc)} pages for {total_slides} slides; renders would not line up, skipping them.")
            return {}
        out = {}
        for n in numbers:
            if 1 <= n <= len(doc):
                png = render_dir / f"slide{n}.png"
                doc[n - 1].get_pixmap(matrix=fitz.Matrix(3, 3), alpha=False).save(str(png))
                out[n] = str(png)
        return out


def _write_md(res: dict, deck_name: str, out_dir: Path) -> None:
    lines = [f"# {deck_name}", ""]
    if not res["renders_available"]:
        lines += ["_No slide renders (LibreOffice not found)._", ""]
    for s in res["slides"]:
        lines.append(f"## Slide {s['number']}: {s['title'] or '(untitled)'}")
        lines += [f"{'  ' * lvl}- {text}" for lvl, text in s["bullets"]]
        for t in s["tables"]:
            lines.append("")
            for i, row in enumerate(t):
                lines.append("| " + " | ".join(c.replace("|", "/").replace("\n", " ") for c in row) + " |")
                if i == 0:
                    lines.append("|" + "---|" * len(row))
            lines.append("")
        if s["notes"]:
            lines.append(f"Notes: {s['notes']}")
        for p in s["pictures"]:
            lines.append(f"Picture: {Path(p).relative_to(out_dir)}")
        if s["render"]:
            lines.append(f"Render: {Path(s['render']).relative_to(out_dir)}")
        if s["has_native_graphics"] and not s["render"]:
            lines.append("⚠ Has charts/diagrams that were not captured.")
        lines.append("")
    (out_dir / "slides.md").write_text("\n".join(lines))


def extract_pptx(pptx_path, out_dir, slides: set[int] | None = None,
                 render: bool | None = None) -> dict:
    """Extract text, notes, pictures (and renders when possible). See module docstring."""
    pptx_path, out_dir = Path(pptx_path), Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    prs = Presentation(str(pptx_path))

    records = [_slide_record(sl, i, out_dir / "pictures")
               for i, sl in enumerate(prs.slides, start=1) if slides is None or i in slides]

    if render is None:
        render = shutil.which("soffice") is not None
    renders = {}
    if render:
        try:
            renders = _render_slides(pptx_path, [r["number"] for r in records], out_dir / "renders",
                                     len(prs.slides))
        except Exception as e:  # LibreOffice or pymupdf problem: degrade to text-only
            print(f"  Slide rendering failed ({e}); continuing without renders.")
    for r in records:
        r["render"] = renders.get(r["number"])

    res = {
        "slides": records,
        "uncaptured": [r["number"] for r in records if r["has_native_graphics"] and not r["render"]],
        "renders_available": bool(renders),
    }
    _write_md(res, pptx_path.name, out_dir)
    return res


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pptx")
    ap.add_argument("out_dir")
    ap.add_argument("--slides", help="e.g. 3-9,12")
    ap.add_argument("--no-render", action="store_true", help="skip LibreOffice slide renders")
    a = ap.parse_args()
    res = extract_pptx(a.pptx, a.out_dir,
                       slides=parse_slide_range(a.slides) if a.slides else None,
                       render=False if a.no_render else None)
    n_pics = sum(len(s["pictures"]) for s in res["slides"])
    print(f"{len(res['slides'])} slides, {n_pics} pictures, "
          f"renders: {'yes' if res['renders_available'] else 'no'} -> {Path(a.out_dir) / 'slides.md'}")
    if res["uncaptured"]:
        print(f"Diagrams not captured on slides {res['uncaptured']} "
              f"(install LibreOffice to render them).")


if __name__ == "__main__":
    main()
