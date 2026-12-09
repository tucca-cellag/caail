#!/usr/bin/env python3
"""Batch-convert the CAAIL corpus PDFs to DoclingDocument JSON. Opt-in, manual.

This is a batch job in the same family as `fetch:citations` and
`fetch:awesome-lists`: it is never run by a build, it is run by hand when the
corpus changes, and it writes a gitignored artifact that everything downstream
reads offline. Nothing in `pnpm parse` or `pnpm build` touches it.

    python3 .claude/skills/matrix-classification-audit/docling_ingest.py

Requires docling, which is deliberately NOT a repo dependency -- run it in a
throwaway environment so nothing lands in the base interpreter:

    uv run --python 3.12 --with docling \\
        python .claude/skills/matrix-classification-audit/docling_ingest.py

Outputs, all under `docling-corpus/` (gitignored):

    docs/ref-<id>.json       the full DoclingDocument
    sections/ref-<id>.json   headings + the located methods span + its text
    ingest-log.json          per-ref status, timing, and failures

`sections/` is what `extract_matrix_corpus.py` reads. It is small (headings and
one section, not the whole paper), so the expensive conversion happens once and
every later curation pass is instant.

Licensing note: this artifact contains full text of works CAAIL may read but may
not redistribute, so it is gitignored and stays local. Per tucca-cellag/caail-planning#137 the shipped
tier -- anything reaching the agent API, the chat widget or a public index --
must filter on `licenseTier` in {permissive, copyleft}, never on `is_oa`. This
script produces the LOCAL CURATION TIER only and publishes nothing.

Resumable: a ref whose outputs already exist is skipped, so an interrupted run
is restarted by re-running the same command.
"""
import argparse
import json
import os
import sys
import time
import traceback
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "zotero-collection-scope"))

import extract_matrix_corpus as ex  # noqa: E402
import scope  # noqa: E402
from docling_sections import (AVAILABILITY_HEADING_RE, find_labeled_spans,  # noqa: E402
                              find_methods_span, methods_paragraph_end)


def build_converter():
    """Docling converter tuned for born-digital publisher PDFs.

    OCR is off: these PDFs carry a real text layer, and OCR nearly tripled the
    per-document time in the tucca-cellag/caail-planning#175 smoke test (119s -> 43s with it off) for
    no gain. Table structure stays on -- it is what makes data-availability and
    accession extraction possible, which is half the point of the ingest.
    """
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions
    from docling.document_converter import DocumentConverter, PdfFormatOption

    opts = PdfPipelineOptions()
    opts.do_ocr = False
    opts.do_table_structure = True
    # JATS is the structured full text Europe PMC serves for open-access papers
    # (tucca-cellag/caail-planning#404). Restricting the formats matters: `.xml` is also claimed by
    # Docling's XBRL and USPTO backends, so an unrestricted converter could read
    # a JATS file as something else. Anything outside these two is refused.
    return DocumentConverter(
        allowed_formats=[InputFormat.PDF, InputFormat.XML_JATS],
        format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=opts)})


# The input formats convert_file accepts, by suffix. `.nxml` is PMC's own
# extension for JATS; `.xml` is accepted too, and the converter's allowed
# formats keep a non-JATS XML file from being read as one.
INPUT_SUFFIXES = frozenset({".pdf", ".nxml", ".xml"})


def check_input(path):
    """Raise ValueError unless the file's suffix is one convert_file accepts."""
    path = Path(path)
    if path.suffix.lower() not in INPUT_SUFFIXES:
        raise ValueError(f"unsupported input {path.name}: expected one of "
                         f"{sorted(INPUT_SUFFIXES)}")


def convert_file(converter, path, rid, out, via="batch"):
    """Convert one PDF or JATS file to docs/ref-<rid>.json and sections/.

    The single-file entry point: the Zotero batch below calls it per ref, and
    the shared intake pipeline calls it on a file it fetched itself (JATS from
    Europe PMC), so both produce the same DoclingDocument JSON. A JATS document
    has no pages, so its page fields are None.
    """
    check_input(path)
    doc = converter.convert(str(path)).document
    (out / "docs" / f"ref-{rid}.json").write_text(
        json.dumps(doc.export_to_dict(), ensure_ascii=False))
    span, n_chars = write_section(out, rid, doc, path=path, via=via)
    return doc, span, n_chars


# Docling's labels, compared by value. DocItemLabel is a string enum, so these
# equal its members; comparing strings keeps this module importable, and its
# section logic testable, without docling installed.
SECTION_HEADER, TABLE = "section_header", "table"


def item_label(item):
    """An item's Docling label as a plain string ("text", "list_item", ...)."""
    label = getattr(item, "label", None)
    return str(getattr(label, "value", label))


def collect_headings(doc):
    """Ordered section headings with page numbers, for find_methods_span."""
    out = []
    for item, _ in doc.iterate_items():
        if item_label(item) != SECTION_HEADER:
            continue
        prov = getattr(item, "prov", None) or []
        out.append({
            "text": (getattr(item, "text", "") or "").strip(),
            "level": getattr(item, "level", None),
            "page": prov[0].page_no if prov else None,
        })
    return out


def section_text(doc, span, methods=False):
    """Text of the methods span, resolved against document reading order.

    The span indexes the HEADING list, so walk the full item list and collect
    everything from the start heading up to (not including) the end heading.
    For the methods span (`methods=True`), one that no heading ends also stops
    where a reference list begins (`methods_paragraph_end`), and its pages and
    tables are counted over what is kept.

    Returns (text, first page, last page, tables, end reason). The end reason
    is `methods_paragraph_end`'s, and None unless `methods` is set.
    """
    items = [it for it, _ in doc.iterate_items()]
    headers = [i for i, it in enumerate(items) if item_label(it) == SECTION_HEADER]
    if span["start"] is None or span["start"] >= len(headers):
        return "", None, None, 0, None

    start_item = headers[span["start"]]
    end_item = headers[span["end"]] if (
        span["end"] is not None and span["end"] < len(headers)) else len(items)

    span_items, end = items[start_item:end_item], None
    if methods:
        texts = [(getattr(it, "text", "") or "").strip() for it in span_items]
        with_text = [i for i, t in enumerate(texts) if t]
        keep, end = methods_paragraph_end(
            span, [(texts[i], item_label(span_items[i])) for i in with_text])
        if keep < len(with_text):
            span_items = span_items[:with_text[keep]]

    parts, pages, n_tables = [], [], 0
    for it in span_items:
        if item_label(it) == TABLE:
            n_tables += 1
        text = (getattr(it, "text", "") or "").strip()
        if text:
            parts.append(text)
        prov = getattr(it, "prov", None) or []
        if prov:
            pages.append(prov[0].page_no)
    return ("\n".join(parts),
            min(pages) if pages else None,
            max(pages) if pages else None,
            n_tables,
            end)


def collect_tables(doc):
    """Every table in the document as markdown, with its page number.

    The flat full-text cache destroys tables, and a Cell Press KEY RESOURCES
    TABLE is exactly where a paper lists its deposits (tucca-cellag/caail-planning#227). Keeping them
    as markdown means the accession extractor never has to re-open the PDF.
    """
    out = []
    for item, _ in doc.iterate_items():
        if item_label(item) != TABLE:
            continue
        prov = getattr(item, "prov", None) or []
        try:
            md = item.export_to_markdown(doc)
        except (TypeError, AttributeError):
            try:
                md = item.export_to_markdown()
            except Exception:  # noqa: BLE001 - a bad table must not end the batch
                md = ""
        if md:
            out.append({"page": prov[0].page_no if prov else None, "markdown": md})
    return out


def write_section(out, rid, doc, path=None, prior_source=None, via=None):
    """Locate the methods and availability spans, and write sections/ref-<id>.json.

    `path` is the file converted, when it is known (it is not during --respan,
    which reads stored documents); `prior_source` is what the section being
    replaced recorded, so a respan carries provenance forward instead of
    discarding the one part of it Docling does not store.
    """
    headings = collect_headings(doc)
    span = find_methods_span(headings)
    text, p0, p1, n_tables, end = (section_text(doc, span, methods=True)
                                   if span["found"] else ("", None, None, 0, ""))

    # Data- and code-availability statements, each kept separately with its own
    # heading and page, so an accession can be attributed to the statement that
    # named it rather than to the paper as a whole.
    availability = []
    for a in find_labeled_spans(headings, AVAILABILITY_HEADING_RE):
        a_text, a0, a1, _, _ = section_text(doc, a)
        if a_text.strip():
            availability.append({
                "heading": a["heading"],
                "page_start": a0,
                "page_end": a1,
                "text": a_text,
            })

    (out / "sections" / f"ref-{rid}.json").write_text(json.dumps({
        "id": rid,
        "n_pages": doc.num_pages(),
        "headings": headings,
        "strategy": span["strategy"],
        "heading": span["heading"],
        "end_heading": span["end_heading"],
        # Why the methods span ended: "heading", "reference-list" or
        # "document-end" (docling_sections.END_*), and "" with no span.
        "methods_end": end or "",
        "page_start": p0,
        "page_end": p1,
        "n_tables": n_tables,
        "methods_text": text,
        "availability": availability,
        "tables": collect_tables(doc),
        "source": document_source(doc, path, prior_source, via),
    }, ensure_ascii=False, indent=2))
    return span, len(text)


def read_section(sec_path):
    """A stored section as a dict, or None if it is absent, unreadable or not one."""
    try:
        stored = json.loads(sec_path.read_text())
    except (OSError, ValueError):
        return None
    # A file that parses to a list, a string or null is not a section. Checked
    # rather than caught: this runs OUTSIDE the per-ref try that keeps one bad
    # PDF from ending the batch, so an AttributeError here would abort the run
    # and ingest-log.json is only fully written afterwards.
    return stored if isinstance(stored, dict) else None


def read_section_source(sec_path):
    """The `source` a stored section recorded, or None if it has none.

    Unreadable counts as none: the question provenance answers is whether the
    section can be PROVEN to come from a given file, and a corrupt file proves
    nothing either way.
    """
    stored = read_section(sec_path)
    return stored.get("source") if stored else None


def section_changes(prior, new):
    """What rewriting one section changed, as short phrases; [] for nothing.

    Strategy alone is not enough to report: a span can keep its strategy and
    its start while its end moves, which is what the reference-list cut does.
    A prior section with no `methods_end` predates the field, so its end reason
    is shown as unrecorded, and only beside another change.
    """
    out = []
    if prior.get("strategy", new["strategy"]) != new["strategy"]:
        out.append(f'strategy {prior["strategy"]} -> {new["strategy"]} '
                   f'{new["heading"]!r}')
    old_text, new_text = prior.get("methods_text", ""), new["methods_text"]
    if "methods_end" in prior:
        if prior["methods_end"] != new["methods_end"]:
            out.append(f'end {prior["methods_end"] or "-"} -> '
                       f'{new["methods_end"] or "-"}')
    elif old_text != new_text:
        out.append(f'end (unrecorded) -> {new["methods_end"] or "-"}')
    if old_text != new_text:
        out.append(f"methods text {len(old_text):,} -> {len(new_text):,} chars")
    return out


def document_source(doc, path=None, prior_source=None, via=None):
    """What a section was built from, in terms that survive a rename.

    `binary_hash` is the load-bearing field: Docling computes it from the file's
    bytes, so it identifies the file itself. The names here do not -- every
    document in the September corpus records `origin.filename` as
    "ref-<id>.pdf" -- which is why provenance is decided by hash wherever both
    sides have one.

    `storage_dir` (a Zotero attachment's storage key) and `via` ("batch" or
    "file") are the parts Docling does not know. `via` records HOW the section
    was made, so a file the curator supplied is left alone whatever its format;
    inferring that from the suffix protected JATS and not a publisher PDF.
    Everything available is carried forward when re-spanning, which has no path
    of its own, so a respan cannot quietly make a verified section unverifiable.
    """
    origin = getattr(doc, "origin", None)
    if origin is None:
        return None
    src = {"filename": getattr(origin, "filename", None),
           "mimetype": getattr(origin, "mimetype", None),
           "binary_hash": getattr(origin, "binary_hash", None)}
    prior = prior_source or {}
    if path is not None:
        src["storage_dir"] = Path(path).parent.name
    elif prior.get("storage_dir"):
        src["storage_dir"] = prior["storage_dir"]
    resolved_via = via or prior.get("via")
    if resolved_via:
        src["via"] = resolved_via
    return src


def respan(out):
    """Recompute every section from the stored documents. No PDF conversion.

    The section rule is not finished and will not be: every few papers turn up a
    heading convention nobody anticipated (`Online Methods` in the back matter,
    `Main` for the introduction, a section named after the algorithm). Improving
    it must not cost another full conversion pass, because conversion is the
    expensive half and the DoclingDocument already on disk is all the rule needs.

    So `docs/` is the durable artifact and `sections/` is derived from it.
    """
    from docling_core.types.doc import DoclingDocument

    docs = sorted((out / "docs").glob("ref-*.json"),
                  key=lambda p: int(p.stem.split("-")[1]))
    if not docs:
        sys.exit(f"no documents in {out / 'docs'}; run the ingest first")

    strategies, ends, changed, unrecorded = {}, {}, 0, 0
    for p in docs:
        rid = int(p.stem.split("-")[1])
        sec_path = out / "sections" / f"ref-{rid}.json"
        prior = read_section(sec_path)
        doc = DoclingDocument.model_validate(json.loads(p.read_text()))
        # The stored document knows its file name but not which directory it
        # came from, so carry that forward from the section being replaced.
        span, _ = write_section(out, rid, doc,
                                prior_source=prior.get("source") if prior else None)
        new = read_section(sec_path)
        strategies[span["strategy"]] = strategies.get(span["strategy"], 0) + 1
        ends[new["methods_end"]] = ends.get(new["methods_end"], 0) + 1
        if prior is None:
            continue
        if "methods_end" not in prior:
            unrecorded += 1
        diffs = section_changes(prior, new)
        if diffs:
            changed += 1
            print(f"[{rid}] " + "; ".join(diffs), flush=True)
    print(f"\nrespanned {len(docs)} documents, {changed} changed "
          "(strategy, end reason or methods text)")
    if unrecorded:
        print(f"{unrecorded} recorded no end reason before this run; each does now")
    print("strategies:", json.dumps(strategies))
    print("end reasons:", json.dumps(ends))


def resolve_pdfs(api, groups, storage, papers_md):
    """Every Papers.md ref -> its PDF path, matrix-participating refs first.

    Matrix refs are ordered first so an interrupted run still delivers the
    population that `extract_matrix_corpus.py` actually reads.
    """
    md = Path(papers_md).read_text(encoding="utf-8")
    _, cell_map = ex.parse_matrix(md)
    refs = ex.parse_references(md)
    matrix_ids = set(cell_map)

    doi_index, url_index = ex.build_indexes(api, groups)
    ordered = sorted(refs, key=lambda r: (r not in matrix_ids, r))

    out = []
    for rid in ordered:
        ref = refs[rid]
        hit = (doi_index.get(ref["doi"].lower()) if ref["doi"] else None) \
            or (url_index.get(ex._norm_url(ref["url"])) if ref["url"] else None)
        if not hit:
            out.append({"id": rid, "pdf": "", "why": "not-in-zotero",
                        "in_matrix": rid in matrix_ids})
            continue
        group, item = hit
        # A supplement tagged in Zotero is never taken for the paper, and an
        # item with two untagged PDFs is skipped with its reason rather than
        # converted from whichever one Zotero happens to list first (tucca-cellag/caail-planning#404).
        pdf_key, why = scope.resolve_main_pdf(api, group, item.get("key"))
        d = Path(storage) / pdf_key if pdf_key else None
        pdfs = sorted(d.glob("*.pdf")) if d and d.is_dir() else []
        out.append({
            "id": rid,
            "pdf": str(pdfs[0]) if pdfs else "",
            "why": "" if pdfs else (why or "pdf-not-in-storage"),
            "in_matrix": rid in matrix_ids,
        })
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--papers", default=str(REPO / "Papers.md"))
    ap.add_argument("--out", default=str(REPO / "docling-corpus"))
    ap.add_argument("--api", default="http://localhost:23119/api")
    ap.add_argument("--zotero-storage", default=os.path.expanduser("~/Zotero/storage"))
    ap.add_argument("--group", action="append", default=[])
    ap.add_argument("--limit", type=int, default=0,
                    help="stop after N conversions (0 = no limit)")
    ap.add_argument("--only", type=int, action="append", default=[],
                    help="convert only these ref ids (repeatable)")
    ap.add_argument("--matrix-only", action="store_true",
                    help="skip refs that participate in no matrix cell")
    ap.add_argument("--file",
                    help="convert this one PDF or JATS (.nxml/.xml) file instead "
                         "of resolving refs through Zotero; needs --ref")
    ap.add_argument("--ref", type=int,
                    help="the ref id the --file output is written under; must "
                         "be a Papers.md reference")
    ap.add_argument("--overwrite", action="store_true",
                    help="let --file replace a ref's existing docs/ and "
                         "sections/ output, which it otherwise refuses")
    ap.add_argument("--respan", action="store_true",
                    help="recompute sections/ from the stored docs/ without "
                         "reconverting any PDF. Run after changing the section "
                         "rule in docling_sections.py.")
    args = ap.parse_args()
    # Refused before anything runs: a bare --ref would otherwise fall through to
    # the full Zotero batch, hours of conversion nobody asked for.
    if args.file and args.ref is None:
        sys.exit("--file needs --ref, the id to write the output under")
    if args.ref is not None and not args.file:
        sys.exit("--ref only names the output of --file; to convert chosen refs "
                 "from Zotero, use --only")
    if args.overwrite and not args.file:
        sys.exit("--overwrite only applies to --file; the batch never overwrites")
    if args.file:
        # A flag that would change WHAT gets converted is refused rather than
        # ignored: --respan in particular would run a full respan and never
        # convert the file. The Zotero connection flags (--api, --group,
        # --zotero-storage) are simply unused here, which surprises nobody, so
        # they are left alone -- a harness that passes them everywhere should
        # not have to special-case this mode.
        given = sorted(f"--{d}".replace("_", "-")
                       for d in ("respan", "only", "matrix_only", "limit")
                       if getattr(args, d))
        if given:
            sys.exit(f"--file converts one local file; {', '.join(given)} "
                     "would be ignored, so drop them")
        try:
            check_input(args.file)
        except ValueError as exc:
            sys.exit(str(exc))
        # Checked here so the commonest typo fails in a sentence rather than
        # after a slow model load, which is what "refused before any work" means.
        if not Path(args.file).is_file():
            sys.exit(f"--file {args.file}: no such file")
        # The output is keyed by ref id and read back only for Papers.md refs,
        # so an id outside Papers.md writes a section nothing reads, and a
        # negative one breaks --respan's file-name parsing.
        refs = ex.parse_references(Path(args.papers).read_text(encoding="utf-8"))
        if args.ref not in refs:
            sys.exit(f"--ref {args.ref} is not a reference in {args.papers}")
        existing = [p for p in (Path(args.out) / "docs" / f"ref-{args.ref}.json",
                                Path(args.out) / "sections" / f"ref-{args.ref}.json")
                    if p.exists()]
        if existing and not args.overwrite:
            sys.exit(f"ref {args.ref} already has output ({existing[0]}); pass "
                     "--overwrite to replace it")

    groups = args.group or ["6549203", "5178481"]
    out = Path(args.out)
    (out / "docs").mkdir(parents=True, exist_ok=True)
    (out / "sections").mkdir(parents=True, exist_ok=True)

    if args.respan:
        respan(out)
        return

    if args.file:
        t0 = time.time()
        _, span, n_chars = convert_file(build_converter(), args.file, args.ref,
                                        out, via="file")
        written = json.loads((out / "sections" / f"ref-{args.ref}.json").read_text())
        print(json.dumps({"id": args.ref, "file": args.file, "strategy": span["strategy"],
                          "heading": span["heading"], "chars": n_chars,
                          "n_headings": len(written["headings"]),
                          "seconds": round(time.time() - t0, 1)}))
        return

    targets = resolve_pdfs(args.api, groups, args.zotero_storage, args.papers)
    if args.only:
        targets = [t for t in targets if t["id"] in set(args.only)]
    if args.matrix_only:
        targets = [t for t in targets if t["in_matrix"]]

    have_pdf = [t for t in targets if t["pdf"]]
    print(f"refs: {len(targets)}   with PDF: {len(have_pdf)}   "
          f"without: {len(targets) - len(have_pdf)}", flush=True)

    log, converted, failed, skipped = [], 0, 0, 0
    # Four distinct states, four counters. Reporting them through one figure
    # would print "reconverted" for a ref nothing was converted for.
    reconverted = unverified = external = unresolved_with_section = 0
    converter = None
    t_start = time.time()

    for t in targets:
        rid = t["id"]
        sec_path = out / "sections" / f"ref-{rid}.json"
        rec = {"id": rid, "in_matrix": t["in_matrix"], "pdf": t["pdf"],
               "ok": False, "skipped": False, "error": t["why"], "seconds": 0.0}
        rebuilding = False

        if not t["pdf"]:
            # Zotero gave no main text, but a section may still be on disk: one
            # converted with --file, or one from before the ref became ambiguous.
            # Say so, or the log reads as "no text" for a ref that has some.
            rec["sections_on_disk"] = sec_path.exists()
            if sec_path.exists():
                rec["provenance"] = "unresolved-main-pdf"
                unresolved_with_section += 1
            log.append(rec)
            continue
        if sec_path.exists():
            # Resumable, so the expensive conversion happens once. But "a file
            # exists" is not "it came from this paper": before tucca-cellag/caail-planning#404 the
            # rule took the first PDF Zotero listed, so a section on disk may
            # have been built from a supplement. Compare what it recorded
            # against the file now selected, and reconvert only on a provable
            # mismatch -- a section written before provenance was recorded
            # cannot be checked either way, so it is reported, never silently
            # trusted and never silently redone.
            stored = read_section_source(sec_path)
            rec["provenance"] = ex.section_provenance(
                stored, t["pdf"],
                # Gated like the other two consumers: without this, resuming a
                # ~324-ref ingest reads the whole PDF corpus into memory only
                # to discard every hash, where it used to just stat a file.
                ex.file_binary_hash(t["pdf"]) if ex.needs_file_hash(stored) else None)
            if rec["provenance"] in ("match", "external-source", "unrecorded"):
                # "external-source" is a section the curator converted from a
                # file they supplied with --file. The Zotero attachment is not
                # what it should be compared against, and rebuilding would
                # destroy work done on purpose, so the batch leaves it alone;
                # `--file --overwrite` is how to replace it.
                rec.update(ok=True, skipped=True, error="")
                skipped += 1
                if rec["provenance"] == "unrecorded":
                    unverified += 1
                elif rec["provenance"] == "external-source":
                    external += 1
                log.append(rec)
                continue
            # "mismatch": fall through and rebuild from the right file. Counted
            # after the conversion succeeds, not here: a failed conversion
            # writes nothing, so counting it now would report a rebuild that
            # did not happen while the old section is still on disk.
            rebuilding = True

        if converter is None:          # defer model load until real work exists
            converter = build_converter()

        t0 = time.time()
        try:
            doc, span, n_chars = convert_file(converter, t["pdf"], rid, out)
            rec.update(ok=True, error="", strategy=span["strategy"],
                       chars=n_chars, n_pages=doc.num_pages())
            converted += 1
            if rebuilding:
                reconverted += 1
                # The log's per-ref field describes the section that is now on
                # disk, so it cannot keep saying "mismatch" once the right file
                # has replaced it: a consumer tallying the log by provenance
                # would then disagree with the summary this same run prints.
                rec["provenance"] = "rebuilt"
        except Exception as exc:  # noqa: BLE001 - one bad PDF must not end the batch
            rec["error"] = f"{type(exc).__name__}: {exc}"
            failed += 1
            traceback.print_exc()
        rec["seconds"] = round(time.time() - t0, 1)
        log.append(rec)

        done = converted + failed
        rate = (time.time() - t_start) / done if done else 0
        remaining = len([x for x in have_pdf
                         if not (out / "sections" / f"ref-{x['id']}.json").exists()])
        print(f'[{rid}] ok={rec["ok"]} {rec["seconds"]}s '
              f'{rec.get("strategy", "-")} chars={rec.get("chars", 0)} '
              f'| done={done} skip={skipped} fail={failed} '
              f'eta={remaining * rate / 60:.0f}min', flush=True)
        (out / "ingest-log.json").write_text(json.dumps(log, indent=2))

        if args.limit and converted >= args.limit:
            print(f"reached --limit {args.limit}", flush=True)
            break

    (out / "ingest-log.json").write_text(json.dumps(log, indent=2))
    print(f"\nconverted={converted} skipped={skipped} failed={failed} "
          f"elapsed={(time.time() - t_start) / 60:.1f}min")
    # Provenance is reported, not left in the log, because an unverifiable
    # section is the tucca-cellag/caail-planning#404 defect's hiding place: it reads as covered.
    if reconverted or unverified or external or unresolved_with_section:
        print(f"provenance: rebuilt-from-a-different-file={reconverted} "
              f"unverifiable={unverified} supplied-with---file={external} "
              f"kept-but-main-pdf-unresolved={unresolved_with_section}")
    if unverified:
        print(f"  {unverified} section(s) carry nothing that can prove which file "
              "they were built from.\n"
              "  `--respan` rewrites each from its stored document, which already "
              "carries the content hash,\n"
              "  reconverting no PDF; re-run this afterwards for a real verdict "
              "per ref.")
    strategies = {}
    for r in log:
        if r.get("ok") and not r.get("skipped"):
            strategies[r.get("strategy", "?")] = strategies.get(r.get("strategy", "?"), 0) + 1
    print("strategies:", json.dumps(strategies))


if __name__ == "__main__":
    main()
