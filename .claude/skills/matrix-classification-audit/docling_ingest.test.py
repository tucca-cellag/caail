#!/usr/bin/env python3
"""Guard docling_ingest.py's single-file entry point without running Docling.

The shared intake hands this converter one file at a time (`--file PATH --ref N`,
a PDF or Europe PMC JATS). Docling is deliberately not a repo dependency, so CI
cannot convert anything; what it can check is everything decided before the
converter is called: which suffixes reach it, which argument combinations are
refused, and the provenance each section records. It also drives the
section writer on a stand-in document, and checks that the end reason a section
records reaches its three readers: the matrix-corpus record, the audit and
show_headings.

Run:  python3 .claude/skills/matrix-classification-audit/docling_ingest.test.py

Stdlib only, no Docling, no Zotero and no network.
"""
import contextlib
import importlib
import io
import json
import os
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import docling_ingest as di  # noqa: E402

fails = 0


def check(label, ok):
    global fails
    if not ok:
        fails += 1
    print(f'  [{"PASS" if ok else "FAIL"}] {label}')


def check_call(label, fn):
    """check(), but for an assertion whose evaluation may itself raise.

    An unexpected exception is a FAILURE of this check, not the end of the
    suite. Watched mattering: reintroducing the missing-path defect made
    `file_binary_hash(None)` raise, which aborted the run and silently took
    every later check with it, so two other defects went undemonstrated.
    A suite that crashes reports less than one that fails.
    """
    global fails
    try:
        ok = bool(fn())
    except Exception as exc:                      # noqa: BLE001 - that is the point
        fails += 1
        print(f'  [FAIL] {label} (raised {type(exc).__name__}: {exc})')
        return
    check(label, ok)


class Reached(Exception):
    """Raised by the stub converter: proof the file got past the suffix gate."""


class StubConverter:
    def convert(self, path):
        raise Reached(path)


print("=== which files reach the converter ===")
with tempfile.TemporaryDirectory() as tmp:
    out = Path(tmp)
    for name in ("paper.pdf", "PMC4674093.nxml", "paper.xml", "PAPER.PDF"):
        try:
            di.convert_file(StubConverter(), out / name, 1, out)
            reached = False
        except Reached:
            reached = True
        check(f"{name} is handed to the converter", reached)
    # EPUB is the case tucca-cellag/caail-planning#404 measured failing inside Docling; it and the
    # others are refused before the converter is called (and, from the command
    # line, before it is built: see the next block).
    for name in ("paper.epub", "paper.html", "paper.docx", "paper"):
        try:
            di.convert_file(StubConverter(), out / name, 1, out)
            refused = False
        except ValueError:
            refused = True
        except Reached:
            refused = False
        check(f"{name} is refused before conversion", refused)


print("\n=== argument combinations refused before any work ===")
script = os.path.join(HERE, "docling_ingest.py")
papers = Path(HERE).parents[2] / "Papers.md"
REF = str(min(di.ex.parse_references(papers.read_text(encoding="utf-8"))))
for label, argv, needle, existing in (
    ("--ref without --file does not start the Zotero batch",
     ["--ref", REF], "--only", False),
    ("--file without --ref names the missing id",
     ["--file", "x.nxml"], "--file needs --ref", False),
    # Refused before Docling is imported: CI has no Docling, so reaching the
    # converter here would fail with an ImportError instead of this message.
    ("an unsupported file is refused before the converter is built",
     ["--file", "x.epub", "--ref", REF], "unsupported input", False),
    ("batch flags beside --file are refused, not ignored",
     ["--file", "x.nxml", "--ref", REF, "--respan"], "--respan would be ignored", False),
    ("an id that is not a Papers.md reference is refused",
     ["--file", "x.nxml", "--ref", "-1"], "is not a reference", False),
    ("a ref's existing output is not replaced without --overwrite",
     ["--file", "x.nxml", "--ref", REF], "--overwrite", True),
    ("--overwrite without --file is refused",
     ["--overwrite"], "only applies to --file", False),
    # The commonest typo. It must fail in a sentence, not after a model load.
    ("a --file path that does not exist is refused",
     ["--file", "MISSING.nxml", "--ref", REF], "no such file", False),
):
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "corpus")
        if existing:
            os.makedirs(os.path.join(out, "sections"))
            Path(out, "sections", f"ref-{REF}.json").write_text("{}")
        # A real file, so a case testing a LATER gate is not short-circuited by
        # the existence check. The named-missing case passes its own path.
        real = Path(tmp) / "x.nxml"
        real.write_text("<article/>")
        argv = [str(real) if a == "x.nxml" else a for a in argv]
        run = subprocess.run([sys.executable, script, *argv, "--out", out,
                              "--api", "http://127.0.0.1:9/api"],
                             capture_output=True, text=True, timeout=60)
        # Refused, with a message saying why, and before the output tree is
        # created (or, where it already existed, before anything in it changed).
        untouched = (Path(out, "sections", f"ref-{REF}.json").read_text() == "{}"
                     and not Path(out, "docs").exists()) if existing \
            else not os.path.exists(out)
        check(label, run.returncode != 0 and needle in run.stderr and untouched)
        if run.returncode == 0 or needle not in run.stderr:
            print(f"         exit {run.returncode}: {run.stderr.strip()[-200:]}")


print("\n=== a stored section is checked against the file now selected ===")
# The rule lives in extract_matrix_corpus so the batch that writes sections and
# the script that serves them cannot drift; this exercises it through both.
prov = di.ex.section_provenance
# Content decides it wherever both sides have a hash: a name survives nothing.
check("the same content is a match whatever the file is called",
      prov({"filename": "ref-1.pdf", "binary_hash": 42},
           "/store/KEY/Smith - 2024 - Title.pdf", 42) == "match")
# The tucca-cellag/caail-planning#404 defect in the existing corpus: the section was built from the
# supplement because Zotero listed it first.
check("different content is a mismatch even under the same name",
      prov({"filename": "paper.pdf", "binary_hash": 42},
           "/store/KEY/paper.pdf", 99) == "mismatch")
# The September corpus records every filename as "ref-<id>.pdf", so a
# name-based check would call all 324 sections wrong. Unprovable is not wrong.
check("a recorded name the old pipeline minted is not called a mismatch",
      prov({"filename": "ref-1.pdf"}, "/store/KEY/Smith - 2024 - Title.pdf")
      == "unrecorded")
check("a hash on one side only cannot decide it",
      prov({"filename": "ref-1.pdf", "binary_hash": 42},
           "/store/KEY/paper.pdf", None) == "unrecorded")
# A name is believed only on a record this code wrote, which storage_dir marks.
check("a name and storage key this code wrote are trusted",
      prov({"filename": "paper.pdf", "storage_dir": "MAINKEY1"},
           "/store/MAINKEY1/paper.pdf") == "match")
check("the same name in another storage directory is a mismatch",
      prov({"filename": "paper.pdf", "storage_dir": "SUPPKEY9"},
           "/store/MAINKEY1/paper.pdf") == "mismatch")
# Anything the curator supplied with --file was deliberate, PDF or not.
# Judging it by suffix protected JATS and would have destroyed a publisher PDF.
check("a JATS section supplied with --file is left alone",
      prov({"filename": "PMC1234567.nxml", "via": "file"},
           "/store/KEY/paper.pdf", 7) == "external-source")
# convert_file's `via` defaults to "batch", and the shared intake calls it
# directly, so a JATS section can arrive without the flag. The suffix has to
# settle it BEFORE the hash compare, or that record is rebuilt from the Zotero
# PDF and the curator's JATS section is destroyed.
check("a JATS section is left alone even if nothing recorded how it was made",
      prov({"filename": "PMC1234567.nxml", "binary_hash": 55, "via": "batch"},
           "/store/KEY/paper.pdf", 99) == "external-source")
check("a PDF supplied with --file is left alone too",
      prov({"filename": "downloaded.pdf", "via": "file", "binary_hash": 42},
           "/store/KEY/paper.pdf", 99) == "external-source")
check("a section predating the source field is unrecorded",
      prov(None, "/store/KEY/paper.pdf") == "unrecorded")
check("a ref with no resolved PDF cannot be verified either way",
      prov({"filename": "paper.pdf", "storage_dir": "K"}, None) == "unrecorded")

# The hash must be the one DOCLING records, so this compares against a captured
# real origin rather than recomputing the formula under test. Recomputing it
# would pass even if the formula were wrong, and a wrong formula makes every
# stored section read "mismatch", discarding the whole corpus silently.
fixture = json.loads((Path(HERE) / "testdata" / "origin-fixture.json").read_text())
fixture_file = Path(HERE) / "testdata" / fixture["file"]
check(f'the file hash matches what Docling {fixture["docling_version"]} recorded',
      di.ex.file_binary_hash(fixture_file) == fixture["origin"]["binary_hash"])
check("a different file does not collide with it",
      di.ex.file_binary_hash(Path(__file__)) != fixture["origin"]["binary_hash"])
with tempfile.TemporaryDirectory() as tmp:
    check("an unreadable file has no hash",
          di.ex.file_binary_hash(Path(tmp) / "nope.bin") is None)
# No file at all is the ORDINARY case, not an exceptional one: every refusal
# from select_main_pdf leaves the caller without a path. Raising here aborted
# the whole extraction run on the first ambiguous ref, and six of the live
# refs are ambiguous today.
check_call("no path at all yields no hash rather than raising",
           lambda: di.ex.file_binary_hash(None) is None)
check_call("main_pdf_path yields nothing when no attachment was selected",
           lambda: di.ex.main_pdf_path("/anywhere", None) is None)

# Reading a PDF costs the whole file in memory, so it is only done when the
# comparison would actually use it.
check("a source with a hash needs the file read",
      di.ex.needs_file_hash({"filename": "a.pdf", "binary_hash": 1}) is True)
check("a source with no hash does not",
      di.ex.needs_file_hash({"filename": "a.pdf"}) is False)
check("a curator-supplied section does not",
      di.ex.needs_file_hash({"filename": "a.pdf", "binary_hash": 1,
                             "via": "file"}) is False)
check("no source does not",
      di.ex.needs_file_hash(None) is False)

print("\n=== a refused section stops being served, and says what it was ===")
# The path the whole branch exists to handle, and it had no test: reading the
# cleared field back raised AttributeError on the first refused ref and killed
# the run, which writes its output only after the loop.
# The fields a real record carries at the moment it is refused, including the
# verdict that put it there: a fixture missing one turns a failing check into a
# KeyError, which is how the clearing guard first read as a crash rather than
# as a failure.
rec = {"methods_input": {"filename": "supp.pdf"}, "methods_text": "x",
       "methods_source": "docling", "has_fulltext": True, "methods_strategy": "explicit",
       "methods_heading": "Methods", "methods_end_heading": "Results",
       "methods_end": "heading", "methods_pages": [1, 2],
       "methods_provenance": "mismatch"}
rejected = di.ex.refuse_section(rec)
check("the rejected file is returned for the message",
      rejected.get("filename") == "supp.pdf")
check("it is also kept on the record",
      rec["rejected_methods_input"] == {"filename": "supp.pdf"})
check("nothing still describes the refused section",
      not rec["methods_text"] and not rec["methods_source"]
      and rec["has_fulltext"] is False and rec["methods_input"] is None
      and rec["methods_pages"] is None and not rec["methods_heading"]
      and rec["methods_end"] == "")
check_call("a record with no recorded input refuses without raising",
           lambda: di.ex.refuse_section({"methods_input": None}) == {})
# The verdict goes too: a consumer told to weigh evidence by it, and filtering
# out "mismatch", would otherwise discard the sound ft-cache text this record
# goes on to serve. rejected_methods_input is what records the refusal.
check_call("the refused verdict does not stay on a record that serves other text",
           lambda: rec.get("methods_provenance") == ""
           and rec["rejected_methods_input"] is not None)

with tempfile.TemporaryDirectory() as tmp:
    sec = Path(tmp) / "ref-1.json"
    sec.write_text(json.dumps({"source": {"filename": "paper.pdf"}}))
    check("the stored source is read back off disk",
          di.read_section_source(sec) == {"filename": "paper.pdf"})
    sec.write_text("{not json")
    check_call("an unreadable section proves nothing, so it records no source",
               lambda: di.read_section_source(sec) is None)
    check_call("an absent section records no source",
               lambda: di.read_section_source(Path(tmp) / "nope.json") is None)
    # Valid JSON that is not an object. This is read OUTSIDE the per-ref try
    # that keeps one bad PDF from ending the batch, so raising here aborts the
    # whole run and the log is only fully written afterwards.
    for bad in ("[]", "null", '"a string"', "3"):
        sec.write_text(bad)
        check_call(f"a section file holding {bad} records no source",
                   lambda: di.read_section_source(sec) is None)


print("\n=== each section records what it was converted from ===")
# The origin Docling 2.121.0 recorded for PMC4674093.nxml through the real --file
# path. A PDF's names the PDF type, so the two are told apart.
jats = SimpleNamespace(origin=SimpleNamespace(
    filename="PMC4674093.nxml", mimetype="application/xml", binary_hash=1234))
check("the origin's name, type and content hash are kept",
      di.document_source(jats) == {"filename": "PMC4674093.nxml",
                                   "mimetype": "application/xml",
                                   "binary_hash": 1234})
check("a document with no origin records none",
      di.document_source(SimpleNamespace(origin=None)) is None)
check("the containing directory is recorded, which for Zotero is the storage key",
      di.document_source(jats, "/store/ABCD1234/PMC4674093.nxml").get("storage_dir")
      == "ABCD1234")
check("how the section was made is recorded, not inferred from the suffix",
      di.document_source(jats, "/x/y.nxml", None, "file").get("via") == "file")
# --respan has no path, and dropping either field would quietly turn a verified
# section into an unverifiable one, or a protected one into a rebuildable one.
check("a respan carries the recorded storage key forward",
      di.document_source(jats, None, {"storage_dir": "ABCD1234"}).get("storage_dir")
      == "ABCD1234")
check("a respan carries the recorded origin forward",
      di.document_source(jats, None, {"via": "file"}).get("via") == "file")


print("\n=== the methods span stops at a reference list, through write_section ===")
# The cut is decided in docling_sections, but write_section is what applies it
# to a document: which items it keeps, the pages and tables it counts over them,
# and the end reason it records. That wiring is pinned here on a synthetic
# document, whose every word is invented. CI has no Docling, so the document is
# a stand-in with the interface write_section reads; wherever docling_core IS
# installed, the same checks also run on a real DoclingDocument built from the
# same plan, so the stand-in is held to what Docling does.
ENTRIES = [f"Q. Arlington, T. Vessey, A fixture title number {i}. "
           f"J. Invented Stud. {11 + i}, {100 + i}-{109 + i} ({1998 + i})."
           for i in range(10)]
# (label, text, page) in reading order. A table sits before the list and one
# after it; a picture sits between the last methods paragraph and the list.
PLAN = ([("section_header", "Introduction", 1), ("text", "Intro prose.", 1),
         ("section_header", "Results", 1), ("text", "Results prose.", 1),
         ("section_header", "Materials and Methods", 2),
         ("text", ("Cell culture. Invented myoblasts were expanded in "
                   "serum-free medium."), 2),
         ("table", None, 3),
         ("text", "Statistics. A mixed model was used.", 3),
         ("picture", None, 4)]
        + [("list_item", e, 4 if i < 5 else 5) for i, e in enumerate(ENTRIES)]
        + [("table", None, 5)])


class StandInDoc:
    """What write_section reads of a DoclingDocument, and nothing more."""

    def __init__(self, plan):
        self.items = []
        for label, text, page in plan:
            item = SimpleNamespace(label=label, prov=[SimpleNamespace(page_no=page)],
                                   level=1)
            if text is not None:
                item.text = text
            if label == "table":
                item.export_to_markdown = lambda doc=None: "| invented |"
            self.items.append(item)
        self.pages = max(page for _, _, page in plan)
        self.origin = None

    def iterate_items(self):
        return [(it, 1) for it in self.items]

    def num_pages(self):
        return self.pages


def docling_doc(plan):
    """The same plan as a real DoclingDocument, or None without docling_core.

    Imported by name rather than with an import statement: docling_core is not
    a repo dependency, so a static import is one a type checker cannot resolve.
    """
    try:
        dc = importlib.import_module("docling_core.types.doc")
    except ImportError:
        return None
    doc = dc.DoclingDocument(name="synthetic")
    for n in range(1, max(page for _, _, page in plan) + 1):
        doc.add_page(page_no=n, size=dc.Size(width=600, height=800))
    for label, text, page in plan:
        prov = dc.ProvenanceItem(page_no=page,
                                 bbox=dc.BoundingBox(l=0, t=10, r=10, b=0),
                                 charspan=(0, 1))
        if label == "section_header":
            doc.add_heading(text, prov=prov)
        elif label == "text":
            doc.add_text(dc.DocItemLabel.TEXT, text, prov=prov)
        elif label == "list_item":
            doc.add_list_item(text, prov=prov)
        elif label == "table":
            doc.add_table(data=dc.TableData(num_rows=1, num_cols=1), prov=prov)
        elif label == "picture":
            doc.add_picture(prov=prov)
    return doc


def written(doc):
    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "sections").mkdir()
        di.write_section(Path(tmp), 1, doc)
        return json.loads((Path(tmp) / "sections" / "ref-1.json").read_text())


# The same plan with the list headed, and with no list at all, for the other two
# end reasons.
HEADED = PLAN[:9] + [("section_header", "References", 4)] + PLAN[9:]
NO_LIST = PLAN[:9]
builds: list[tuple[str, Callable[[list], Any]]] = [("stand-in", StandInDoc)]
if docling_doc(PLAN) is not None:
    builds.append(("DoclingDocument", docling_doc))
for kind, build in builds:
    sec = written(build(PLAN))
    check(f"{kind}: the span stops where the list begins",
          "Statistics." in sec["methods_text"]
          and "Arlington" not in sec["methods_text"])
    check(f"{kind}: the cut is recorded as a reference list, not a heading",
          sec["methods_end"] == "reference-list" and sec["end_heading"] == "")
    check(f"{kind}: the table before the list is counted and the one after is not",
          sec["n_tables"] == 1)
    check(f"{kind}: pages are counted over what is kept",
          (sec["page_start"], sec["page_end"]) == (2, 4))
    check(f"{kind}: a list after a matched heading is outside the span already",
          written(build(HEADED))["methods_end"] == "heading")
    check(f"{kind}: with no list the span runs to the end of the document",
          written(build(NO_LIST))["methods_end"] == "document-end")
if len(builds) == 1:
    print("  (docling_core is not installed here, so the same checks against a "
          "real DoclingDocument did not run)")

print("\n=== section_changes, which --respan prints, reports a moved end ===")
OLD = {"strategy": "explicit", "heading": "Methods", "methods_text": "a\nb\nc"}
NEW = {"strategy": "explicit", "heading": "Methods", "methods_text": "a",
       "methods_end": "reference-list"}
check("a section written before end reasons were recorded, now cut, is reported",
      di.section_changes(OLD, NEW) == ["end (unrecorded) -> reference-list",
                                       "methods text 5 -> 1 chars"])
check("an unchanged section written before end reasons is not reported",
      di.section_changes(dict(OLD), dict(OLD, methods_end="document-end")) == [])
check("a recorded end reason that changed is reported even with the same text",
      di.section_changes(dict(NEW, methods_end="document-end"), NEW)
      == ["end document-end -> reference-list"])
check("an unchanged section is not reported", di.section_changes(NEW, dict(NEW)) == [])

print("\n=== the end reason reaches every reader of a section ===")
# The ingest records methods_end; three things read it back. Each is driven
# through its real entry point on invented section files, so a reader that
# stops carrying or checking the field fails here rather than in a curator's
# hands. No Zotero, no network: extract_matrix_corpus is given an empty index.
INVENTED = "Invented methods prose for a synthetic section. " * 12


def heads(*names):
    return [{"text": n, "level": 1, "page": 1} for n in names]


OPEN_HEADS = heads("An Invented Title", "Introduction", "Results", "Discussion",
                   "Materials and Methods")
CLOSED_HEADS = heads("An Invented Title", "Introduction", "Materials and Methods",
                     "Results")
NO_SPAN_HEADS = heads("An Invented Title", "Abstract", "Results")


def section(rid, hs, end_heading, reason, strategy="explicit"):
    """An invented section file; `reason` None leaves methods_end out."""
    rec = {"id": rid, "n_pages": 1, "headings": hs, "strategy": strategy,
           "heading": "" if strategy == "none" else "Materials and Methods",
           "end_heading": end_heading, "page_start": 1, "page_end": 1,
           "n_tables": 0, "methods_text": "" if strategy == "none" else INVENTED}
    if reason is not None:
        rec["methods_end"] = reason
    return rec


def write_sections(root, records):
    (Path(root) / "sections").mkdir(parents=True)
    for rec in records:
        (Path(root) / "sections" / f"ref-{rec['id']}.json").write_text(json.dumps(rec))


def no_exit(fn):
    """Call a reader's main(), turning a sys.exit inside it into an exception.

    check_call reports an exception as a labelled FAIL and carries on; a bare
    SystemExit would instead end this file at the first reader that exits,
    taking every later check with it.
    """
    try:
        return fn()
    except SystemExit as exc:
        raise RuntimeError(f"exited with {exc.code!r}") from exc


# The matrix-corpus record, through extract_matrix_corpus.main(). Its refs come
# from Papers.md, so the invented sections are filed under real matrix ids.
_, CELL_MAP = di.ex.parse_matrix(papers.read_text(encoding="utf-8"))
CUT, UNRECORDED, NO_SECTION = sorted(CELL_MAP)[:3]
records: dict[int, dict] = {}


def build_records():
    with tempfile.TemporaryDirectory() as tmp:
        write_sections(Path(tmp) / "corpus", [
            section(CUT, OPEN_HEADS, "", "reference-list"),
            section(UNRECORDED, OPEN_HEADS, "", None)])
        saved_ex = (sys.argv, di.ex.build_indexes)
        sys.argv = ["extract_matrix_corpus.py", "--papers", str(papers),
                    "--out", str(Path(tmp) / "out.json"),
                    "--docling-corpus", str(Path(tmp) / "corpus"),
                    "--api", "http://127.0.0.1:9/api",
                    "--zotero-storage", str(Path(tmp) / "no-storage")]
        di.ex.build_indexes = lambda api, groups: ({}, {})
        try:
            # Its run summary is not this test's output.
            with contextlib.redirect_stdout(io.StringIO()), \
                    contextlib.redirect_stderr(io.StringIO()):
                no_exit(di.ex.main)
        finally:
            sys.argv, di.ex.build_indexes = saved_ex
        records.update({r["id"]: r for r in
                        json.loads((Path(tmp) / "out.json").read_text())["refs"]})
    return True


check_call("extract_matrix_corpus.main() builds records from invented sections",
           build_records)
check_call("a record carries its section's end reason",
           lambda: records[CUT]["methods_end"] == "reference-list")
check_call("a record whose section predates the field says so (null)",
           lambda: records[UNRECORDED]["methods_end"] is None)
check_call("a record with no section has an empty end reason",
           lambda: records[NO_SECTION]["methods_end"] == "")

# The audit. An open span with no end reason is stale on that account alone;
# a closed span or no span without one, and an open span with one, are not.
with tempfile.TemporaryDirectory() as tmp:
    write_sections(tmp, [
        section(9201, OPEN_HEADS, "", None),
        section(9202, CLOSED_HEADS, "Results", None),
        section(9203, OPEN_HEADS, "", "reference-list"),
        section(9204, NO_SPAN_HEADS, "", None, strategy="none")])
    run = subprocess.run([sys.executable, os.path.join(HERE, "audit_sections.py"),
                          "--corpus", tmp], capture_output=True, text=True,
                         timeout=60, check=False)
stale_lines = [ln for ln in run.stdout.splitlines() if ln.startswith("  ref ")]
check("the audit lists an open span with no end reason as stale, and only it",
      run.returncode == 0
      and "1 section(s) were written under a different rule" in run.stdout
      and len(stale_lines) == 1 and "ref 9201" in stale_lines[0])

# show_headings, for each case a curator can meet: the end line, and whether
# it tells the reader the stored section is stale and to respan.
import show_headings

# (id, record, end-line label, stale)
SHOW_CASES = [
    (9301, section(9301, NO_SPAN_HEADS, "", "", strategy="none"),
     "(no methods section was located)", False),
    (9302, section(9302, OPEN_HEADS, "", "reference-list"),
     "(no end heading; stops where a reference list begins)", False),
    (9303, section(9303, OPEN_HEADS, "", "document-end"),
     "(no end heading; runs to end of document)", False),
    (9304, section(9304, OPEN_HEADS, "", None),
     "(no end heading; how it ended is not recorded)", True),
    (9305, section(9305, OPEN_HEADS, "", "heading"), "so it is stale", True),
]
shown: dict[int, str] = {}


def run_show(rid):
    sys.argv = ["show_headings.py", str(rid)]
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        no_exit(show_headings.main)
    shown[rid] = buf.getvalue()
    return True


def end_line(out):
    return next((ln for ln in out.splitlines() if ln.startswith("end      :")), "")


def stale_note(out):
    return ("NOTE: the stored section" in out
            and "Run docling_ingest.py --respan" in out)


with tempfile.TemporaryDirectory() as tmp:
    write_sections(Path(tmp) / "docling-corpus", [c[1] for c in SHOW_CASES])
    saved_sh = (sys.argv, show_headings.REPO)
    show_headings.REPO = Path(tmp)
    try:
        for rid, _, want, stale in SHOW_CASES:
            check_call(f"show_headings runs on ref {rid}",
                       lambda rid=rid: run_show(rid))
            check_call(f"show_headings labels ref {rid}: {want}",
                       lambda rid=rid, want=want: want in end_line(shown[rid]))
            if stale:
                check_call(f"show_headings tells the reader to respan ref {rid}",
                           lambda rid=rid: stale_note(shown[rid]))
            else:
                check_call(f"show_headings prints no stale note for ref {rid}",
                           lambda rid=rid: "NOTE:" not in shown[rid])
    finally:
        sys.argv, show_headings.REPO = saved_sh

print(f"\n{'OK' if not fails else 'FAILED'}: {fails} failure(s)")
sys.exit(1 if fails else 0)
