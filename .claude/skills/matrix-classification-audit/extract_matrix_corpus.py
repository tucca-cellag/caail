#!/usr/bin/env python3
"""Extract the matrix-classification audit corpus from Papers.md + Zotero.

Phase 4 of the Zotero⇄CAAIL lifecycle (after scope → sync → dataset-audit).
This script does the *mechanical* half of a matrix re-audit: it parses every
matrix-participating reference out of `Papers.md` (its id, DOI, title, and the
`(method, area)` cells it currently sits in), finds the paper in the caail /
Benji Zotero group libraries by DOI, and pulls the methods-section text from the
PDF's local full-text cache. It emits `matrix-corpus.json` — one record per
matrix reference — which the adversarial classification Workflow then reasons
over (proposer reads the methods text; skeptics try to refute each placement).

Pre-extracting the full text up front (rather than having each Workflow agent
hit the local API mid-fan-out) keeps the Workflow deterministic and resumable.

Reuses the proven Zotero local-API + ft-cache helpers from the sibling
`zotero-collection-scope/scope.py` — no duplicated API plumbing.

Usage:
    extract_matrix_corpus.py [--papers <PATH>] [--out <PATH>]
                             [--group <ID> ...] [--api <URL>]
                             [--zotero-storage <PATH>]

Defaults:
    --papers          = <repo-root>/Papers.md
    --out             = <repo-root>/matrix-corpus.json
    --group           = 6549203 (caail) then 5178481 (Benji) if none given
    --api             = http://localhost:23119/api
    --zotero-storage  = ~/Zotero/storage

Stdlib-only Python 3 — no pip install, no virtual env.
"""
import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

# Reuse scope.py's Zotero helpers (same .claude/skills/ parent).
_SCOPE_DIR = Path(__file__).resolve().parents[1] / "zotero-collection-scope"
sys.path.insert(0, str(_SCOPE_DIR))
import scope  # noqa: E402  (_get, _paginate, resolve_main_pdf, normalize_item)


# ---------------------------------------------------------------------------
# Papers.md parsing
# ---------------------------------------------------------------------------

# Match a markdown link, allowing one level of nested parens in the URL so
# Wikipedia targets like `..._(machine_learning)` don't truncate the label.
LINK_RE = re.compile(r"\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)")
ANCHOR_REF_RE = re.compile(r"\(#(\d+)\)")
REF_ID_RE = re.compile(r'<a id="(\d+)">\1</a>\s*(.*)')
DOI_RE = re.compile(r"https?://doi\.org/(10\.\S+?)(?:\s|$)", re.IGNORECASE)
# Fallback identifier for DOI-less entries (theses, OpenReview posters, etc.).
URL_RE = re.compile(r"(https?://(?!doi\.org/)\S+)")


def strip_md_links(text):
    """`[GAN](u) / [VAE](v)` -> `GAN / VAE`; `[Media Opt](./x)` -> `Media Opt`."""
    return LINK_RE.sub(r"\1", text).strip()


def parse_matrix(md):
    """Parse the matrix table → (area_labels, {refId: [(method, area), ...]}).

    The matrix is the GFM table between the `# Paper matrix` heading and the
    `## References` heading: a header row of area columns, a separator row, then
    one body row per AI/ML method.
    """
    lines = md.splitlines()
    # Bound the table to before "## References".
    end = next((i for i, ln in enumerate(lines)
                if ln.strip().startswith("## References")), len(lines))
    table = [ln for ln in lines[:end]
             if ln.lstrip().startswith("|") and ln.rstrip().endswith("|")]
    if len(table) < 3:
        sys.exit("ERROR: could not locate the matrix table in Papers.md")

    def cells(row):
        # Drop the leading/trailing empty splits from the bounding pipes.
        return [c.strip() for c in row.strip().strip("|").split("|")]

    header = cells(table[0])
    # header[0] is the empty corner cell; the rest are area columns.
    area_labels = [strip_md_links(c) for c in header[1:]]

    cell_map = {}  # refId -> set of (method, area)
    for row in table[2:]:  # skip header + separator
        cols = cells(row)
        if not cols:
            continue
        method = strip_md_links(cols[0])
        if not method:
            continue
        for ci, cell in enumerate(cols[1:]):
            if ci >= len(area_labels):
                break
            area = area_labels[ci]
            for m in ANCHOR_REF_RE.finditer(cell):
                rid = int(m.group(1))
                cell_map.setdefault(rid, set()).add((method, area))
    return area_labels, cell_map


def parse_references(md):
    """Parse `<a id="N">` reference entries → {id: {doi, title, section}}.

    `section` is the nearest preceding `## ` heading ("References" or
    "Reviews & Perspectives"), so the Workflow can tell primary research from
    review/perspective entries.
    """
    refs = {}
    section = None
    for ln in md.splitlines():
        h = re.match(r"##\s+(.*)", ln)
        if h:
            section = h.group(1).strip()
            continue
        m = REF_ID_RE.search(ln)
        if not m:
            continue
        rid = int(m.group(1))
        rest = m.group(2)
        doi_m = DOI_RE.search(ln)
        doi = doi_m.group(1).rstrip(".") if doi_m else ""
        # DOI-less entries (theses, OpenReview/eScholarship posters) carry a
        # plain URL we can fall back to for the Zotero join.
        url = ""
        if not doi:
            url_m = URL_RE.search(ln)
            url = url_m.group(1).rstrip(".") if url_m else ""
        # Title heuristic: APA citation is "Authors (YEAR). Title. *Journal*…".
        # Grab the span between the first "). " and the next ". " — good enough
        # for a human-readable label; the DOI/URL is the real join key.
        title = ""
        tm = re.search(r"\)\.\s+(.*?)\.\s", rest)
        if tm:
            # Trim italic markers and a trailing "* arXiv"/"[annotation]" tail.
            title = tm.group(1).split("* ")[0].strip().strip("*").strip()
            title = re.split(r"\s+\[", title)[0].strip()
        refs[rid] = {"doi": doi, "url": url, "title": title,
                     "citation": rest.strip(), "section": section}
    return refs


# ---------------------------------------------------------------------------
# Methods-section extraction from the ft-cache
# ---------------------------------------------------------------------------

# Headings that mark the start of a methods/approach section, across the
# journal + CS-paper conventions in this corpus.
METHODS_HEAD_RE = re.compile(
    r"(?m)^\s*(?:\d+\.?\s*)?"
    r"(materials\s+and\s+methods|methods?|methodology|experimental(?:\s+"
    r"procedures?| section)?|model\s+architecture|approach|"
    r"the\s+\w+\s+(?:model|framework|architecture)|our\s+(?:method|approach))"
    r"\b",
    re.IGNORECASE)

METHODS_WINDOW = 12000  # chars of methods-region text to carry inline


def file_binary_hash(path):
    """Docling's `DocumentOrigin.binary_hash` for a file, or None.

    Reproduced rather than guessed: checked against the hash Docling 2.121.0
    recorded for a converted file, so the two agree. It identifies a file by
    its CONTENT, which is the only thing that survives a rename.

    No file means no hash. That case is ordinary rather than exceptional: every
    refusal from select_main_pdf leaves a caller with no path, so raising here
    would abort a whole run over a ref that is merely awaiting a curator.
    """
    if not path:
        return None
    try:
        data = Path(path).read_bytes()
    except OSError:
        return None
    return int(hashlib.sha256(data).hexdigest(), 16) % (2 ** 64)


def needs_file_hash(source):
    """Would section_provenance use a hash for this source?

    Asked before reading a PDF, because the hash costs the whole file in
    memory and for the entire current corpus it would be discarded on the next
    line: no stored section records a hash yet, so every one of those ~324
    reads is wasted on a script whose point is that later passes are instant.
    """
    return bool(source) and source.get("via") != "file" \
        and source.get("binary_hash") is not None


def section_provenance(source, pdf_path, pdf_hash=None):
    """Can a stored section's recorded `source` be shown to come from `pdf_path`?

    One verdict of four, and it lives here rather than in docling_ingest so the
    script that SERVES this evidence and the batch that writes it cannot drift:

      "match"           built from the file selected for this ref today
      "mismatch"        built from some other file -- the tucca-cellag/caail-planning#404 defect
      "external-source" built from a file the curator supplied with --file, so
                        the Zotero attachment is not what it should be compared
                        against and rebuilding it would destroy deliberate work
      "unrecorded"      nothing recorded that can prove it either way

    **Identity is content, not a name.** Where both sides carry Docling's
    binary_hash that decides it, because a file name proves nothing here: every
    document in the September corpus records `origin.filename` as "ref-<id>.pdf",
    a name the pipeline of the day minted, so comparing names would call the
    whole corpus wrong. A name is trusted only on a record this code wrote,
    which is what `storage_dir` marks; without that or a hash the answer is
    "unrecorded", because unprovable and disproved are different things.
    """
    if not source:
        return "unrecorded"
    # Both tests for "the curator supplied this" come FIRST, before the hash
    # comparison. `via` is the reliable one; the suffix is the fallback for a
    # record that did not set it, and it has to be checked here rather than
    # after the hash, or it is unreachable: every new-style record carries a
    # binary_hash, so the comparison would already have returned "mismatch"
    # and a JATS section written through convert_file without an explicit
    # via="file" (the default is "batch") would be rebuilt from the Zotero PDF
    # and destroyed. The shared intake calls convert_file directly, so that
    # default is reachable from outside this repo.
    if source.get("via") == "file":
        return "external-source"
    if source.get("filename") \
            and Path(source["filename"]).suffix.lower() != ".pdf":
        return "external-source"
    recorded_hash = source.get("binary_hash")
    if recorded_hash is not None and pdf_hash is not None:
        return "match" if recorded_hash == pdf_hash else "mismatch"
    if not source.get("filename"):
        return "unrecorded"
    recorded_dir = source.get("storage_dir")
    if not pdf_path or not recorded_dir:
        return "unrecorded"
    pdf_path = Path(pdf_path)
    if source["filename"] != pdf_path.name or recorded_dir != pdf_path.parent.name:
        return "mismatch"
    return "match"


def refuse_section(rec):
    """Stop serving a record's Docling section, and return what it came from.

    A section built from another file is the tucca-cellag/caail-planning#404 defect, so it is not
    served as the paper's methods: every field describing it is cleared, and
    the rejected source moves to its own key so the refusal stays inspectable
    rather than just absent. Returns that source (never None) for the caller's
    message.

    Its own function because it is the one path this whole branch exists to
    handle and it had no test: an earlier version read `methods_input` back
    AFTER clearing it, so the first refused ref raised AttributeError and
    killed the extraction run, which writes its output only at the end.
    """
    rejected = rec.get("methods_input") or {}
    rec.update(methods_text="", methods_source="", has_fulltext=False,
               methods_strategy="", methods_heading="", methods_end_heading="",
               methods_end="", methods_pages=None, rejected_methods_input=rec.get("methods_input"),
               methods_input=None,
               # Cleared with the rest, and for the same reason. It describes
               # whether methods_input is the paper's own text, and consumers
               # are told to weigh evidence by it; leaving "mismatch" on a
               # record that goes on to serve sound ft-cache text would have
               # them discard good evidence. rejected_methods_input being set
               # is what records that a stored section was refused.
               methods_provenance="")
    return rejected


def read_docling_section(docling_corpus, rid):
    """Return the Docling-derived methods section for a ref, or None.

    `docling_ingest.py` writes one of these per ref after locating the methods
    section against the paper's real heading structure. Preferred over the
    ft-cache path below whenever it exists, because it has a real end: a heading,
    or where no heading ends it, the end of the document or the start of a
    reference list no heading announced whose entries the rule recognises
    (the section's `methods_end` says which). The
    flat-text extractor has only a start and a fixed window of `METHODS_WINDOW`
    chars. Its `methods_truncated` records only that the window ended before the
    document did, not where the methods section ends, so a record can carry
    Results and Discussion whether or not it is marked truncated.
    `extract_methods` gives the measured defects.

    Absent for any ref the ingest has not reached (it is an opt-in batch job and
    resumable), so callers must handle None -- that is the fallback path, not an
    error.
    """
    if not docling_corpus:
        return None
    path = os.path.join(docling_corpus, "sections", f"ref-{rid}.json")
    if not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            sec = json.load(fh)
    except (OSError, ValueError):
        return None
    text = (sec.get("methods_text") or "").strip()
    # A section barely longer than its own heading is a boundary bug, not a
    # methods section, and preferring it would be strictly worse than the
    # fallback it displaces -- while ALSO labelling it the better evidence.
    # This happened: a weak end heading ("Ethics statement") sitting inside the
    # methods section truncated the span to the heading alone. That rule is
    # fixed in docling_sections, but the check stays, because the failure is
    # silent and the next unanticipated heading convention costs nothing to
    # survive. MIN is deliberately low: it rejects fragments, not short papers.
    MIN_SECTION_CHARS = 400
    if len(text) < MIN_SECTION_CHARS:
        return None
    return sec


def main_pdf_path(zotero_storage, pdf_key):
    """The PDF file inside an attachment's storage directory, or None.

    The same resolution the ingest does, so the two agree about which file a
    key stands for when provenance is compared.
    """
    if not pdf_key:
        return None
    d = Path(zotero_storage) / pdf_key
    pdfs = sorted(d.glob("*.pdf")) if d.is_dir() else []
    return str(pdfs[0]) if pdfs else None


def read_ftcache(zotero_storage, pdf_key):
    """Return the full ft-cache text for a PDF attachment key, or ''."""
    if not pdf_key:
        return ""
    path = os.path.join(zotero_storage, pdf_key, ".zotero-ft-cache")
    if not os.path.isfile(path):
        return ""
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            return fh.read()
    except OSError:
        return ""


def methods_start(fulltext):
    """Where the ft-cache methods window begins → (start, matched_a_heading).

    The single definition of the fallback path's start rule. It exists because
    the rule had been copied to three places -- here, the record builder that
    reports `methods_truncated`, and `measure_extraction_quality.py`, whose
    docstring promised it restated nothing. All three were byte-identical, so
    one edit to the floor or the fallback fraction would have left the other two
    describing a rule nothing used, with nothing failing. That is the defect
    CLAUDE.md names as this repo's most expensive recurring bug.

    Returns `(None, False)` for empty text.
    """
    if not fulltext:
        return None, False
    floor = len(fulltext) // 20  # ignore matches in the first 5%
    match = next((m for m in METHODS_HEAD_RE.finditer(fulltext)
                  if m.start() >= floor), None)
    if match:
        return match.start(), True
    # No heading: start ~10% in, past the abstract and intro, so the caller gets
    # substantive body text rather than front matter.
    return len(fulltext) // 10, False


def extract_methods(fulltext):
    """Pull a methods-region excerpt from raw ft-cache text. FALLBACK PATH.

    Used only where `docling-corpus/sections/ref-<id>.json` is absent. Prefer
    `read_docling_section`: this function is structurally unable to do the job
    well, and its limits are measured rather than suspected.

    Strategy: find the earliest methods-like heading past the first 5% of the
    document (skips a "Methods" word in the abstract/TOC) and take a window from
    there. If none is found, fall back to a slice from ~10% in (past the
    abstract/intro) so the agent still gets substantive body text rather than
    front matter.

    Three defects, each measured over the 222 matrix refs that have full text
    (`measure_extraction_quality.py` prints these):

    * **No end boundary.** The window is a fixed character count, so a short
      methods section silently absorbs Results, Discussion and References.
    * **Truncation.** 213 refs (96%) reach the `METHODS_WINDOW` cap before the end
      of the document, so their text stops wherever the cap falls, which says
      nothing about where the methods section ends. Note the count that
      matters is 213, not the 159 that sit at
      exactly the cap: this function `.strip()`s its return value, so a ref whose
      cut lands next to whitespace ends up a few chars short and an
      `== METHODS_WINDOW` test misses it.
    * **Start detection fails on back-matter methods.** A paper that puts
      `Online Methods` after Discussion (ref 51 is on page 22 of 43) gets a
      window from 10% in that contains none of the methods at all.
    """
    start, _ = methods_start(fulltext)
    if start is None:
        return ""
    return fulltext[start:start + METHODS_WINDOW].strip()


# ---------------------------------------------------------------------------
# Zotero DOI index (across the requested groups)
# ---------------------------------------------------------------------------

def _norm_url(url):
    """Normalize a URL for fuzzy join: lowercase, drop scheme + trailing slash."""
    u = (url or "").strip().lower()
    u = re.sub(r"^https?://", "", u)
    return u.rstrip("/")


def build_indexes(api, groups):
    """Paginate every group's top-level items → DOI and URL indexes.

    Returns (doi_index, url_index), each {key: (group, item)}. Earlier groups
    win, so list caail (6549203) first to prefer its copies.
    """
    doi_index, url_index = {}, {}
    for group in groups:
        items = scope._paginate(f"{api}/groups/{group}/items/top?format=json")
        for it in items:
            data = it.get("data", {})
            if data.get("itemType") in ("attachment", "note"):
                continue
            doi = (data.get("DOI") or "").strip().lower()
            if doi and doi not in doi_index:
                doi_index[doi] = (group, it)
            url = _norm_url(data.get("url"))
            if url and url not in url_index:
                url_index[url] = (group, it)
    return doi_index, url_index


# ---------------------------------------------------------------------------
# The corpus is grounded solely in each paper's own text (title, abstract,
# methods). It carries NO signal derived from the ResearchAreas pages: those are
# AI-assisted and stale, so a "cited in the area page" hit is untrustworthy. The
# audit trusts the paper, not the area page, and Taxonomy.md is the canonical
# definition of what each row/column means.
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def main():
    ap = argparse.ArgumentParser(
        description="Extract the matrix-classification audit corpus.")
    repo_default = Path(__file__).resolve().parents[3]
    ap.add_argument("--papers", default=str(repo_default / "Papers.md"))
    ap.add_argument("--out", default=str(repo_default / "matrix-corpus.json"))
    ap.add_argument("--group", action="append", default=[],
                    help="Zotero group id (repeatable; default 6549203 then 5178481)")
    ap.add_argument("--api", default="http://localhost:23119/api")
    ap.add_argument("--zotero-storage",
                    default=os.path.expanduser("~/Zotero/storage"))
    ap.add_argument("--docling-corpus", default=str(repo_default / "docling-corpus"),
                    help="docling_ingest.py output; sections/ are preferred over "
                         "the ft-cache. Pass '' to force the ft-cache path.")
    args = ap.parse_args()

    groups = args.group or ["6549203", "5178481"]

    md = Path(args.papers).read_text(encoding="utf-8")
    area_labels, cell_map = parse_matrix(md)
    refs = parse_references(md)

    # Matrix-participating refs = those cited in ≥1 cell.
    matrix_ids = sorted(cell_map)
    print(f"Areas: {area_labels}", file=sys.stderr)
    print(f"Matrix-participating refs: {len(matrix_ids)} "
          f"(of {len(refs)} total references)", file=sys.stderr)

    doi_index, url_index = build_indexes(args.api, groups)
    print(f"Zotero index: {len(doi_index)} by DOI / {len(url_index)} by URL "
          f"across groups {groups}", file=sys.stderr)

    # Only the Zotero miss is counted here; everything else in the summary is
    # derived from the records at the end, so it cannot drift from them.
    corpus, n_nozot = [], 0
    for rid in matrix_ids:
        ref = refs.get(rid, {})
        doi = ref.get("doi", "")
        url = ref.get("url", "")
        current_cells = [{"method": m, "area": a}
                         for (m, a) in sorted(cell_map[rid])]
        rec = {
            "id": rid,
            "doi": doi,
            "url": url,
            "title": ref.get("title", ""),
            "citation": ref.get("citation", ""),
            "section": ref.get("section", ""),
            "current_cells": current_cells,
            "abstract": "",
            "methods_text": "",
            # ft-cache length specifically, so the two sources stay separable
            # even though has_fulltext now covers both.
            "fulltext_chars": 0,
            # "usable full-text evidence exists for this ref", from EITHER source.
            # It was ft-cache availability alone, but a Docling section comes from
            # the PDF and so exists for a ref whose ft-cache is missing: leaving
            # this False there would hide a complete methods section from every
            # consumer that filters on it, which is all of them.
            "has_fulltext": False,
            # Why Zotero gave no main-text PDF, from scope.select_main_pdf
            # ("ambiguous-main-pdf" needs a supplement tagged), or "" when it
            # gave one. Without it a refused ref reads the same as a PDF-less one.
            "pdf_reason": "",
            "zotero_group": None,
            # Provenance for methods_text. Consumers that weigh evidence should
            # read these: a "ftcache" section may be truncated and may run past
            # the end of the real methods section. A "docling" one is never cut
            # at a character count, but its end is only as good as methods_end
            # says: one that no heading ends runs to the end of the document
            # unless it stops at a reference list, so it can carry figure
            # captions or back matter, and a cut at a list also drops any
            # methods text a page layout printed after the list.
            "methods_source": "",       # "docling" | "ftcache" | ""
            "methods_strategy": "",     # docling: "explicit" | "positional"
            "methods_heading": "",
            "methods_end_heading": "",
            # How a docling section ended: "heading", "reference-list" or
            # "document-end", copied from the section file; None (null) for a
            # section written before the field existed, which a respan adds; ""
            # with no docling section.
            "methods_end": "",
            "methods_pages": None,      # [first, last] for docling sections
            "methods_truncated": False,
            # The file a docling section was converted from, as the ingest
            # recorded it ({"filename", "mimetype"}), or None. A JATS section
            # has no pages, and this is what says why methods_pages is None.
            "methods_input": None,
            # Whether that file can be shown to be the paper's own text: one of
            # section_provenance's four verdicts. Weigh evidence by this, not by
            # methods_source alone -- a "mismatch" is a section built from some
            # other file while still reading as the highest-trust source.
            "methods_provenance": "",
            # Set only when a stored section was refused: the file it was built
            # from, kept so the refusal is inspectable rather than just absent.
            "rejected_methods_input": None,
        }
        # A Docling section stands on its own: it comes from the PDF, not the
        # ft-cache, so it is available even for a ref whose ft-cache is missing.
        section = read_docling_section(args.docling_corpus, rid)
        if section:
            rec["methods_text"] = section["methods_text"]
            rec["methods_source"] = "docling"
            rec["has_fulltext"] = True
            rec["methods_strategy"] = section.get("strategy", "")
            rec["methods_heading"] = section.get("heading", "")
            rec["methods_end_heading"] = section.get("end_heading", "")
            rec["methods_end"] = section.get("methods_end")
            rec["methods_input"] = section.get("source")
            if section.get("page_start") is not None:
                rec["methods_pages"] = [section.get("page_start"),
                                        section.get("page_end")]

        hit = (doi_index.get(doi.lower()) if doi else None) \
            or (url_index.get(_norm_url(url)) if url else None)
        if not hit:
            if section:
                # Nothing to compare the section against, so say that rather
                # than leaving the field empty, which reads as "not checked".
                rec["methods_provenance"] = section_provenance(
                    section.get("source"), None)
            n_nozot += 1
            corpus.append(rec)
            continue
        group, item = hit
        rec["zotero_group"] = group
        rec["abstract"] = (item.get("data", {}).get("abstractNote") or "").strip()
        pdf_key, rec["pdf_reason"] = scope.resolve_main_pdf(args.api, group, item.get("key"))
        fulltext = read_ftcache(args.zotero_storage, pdf_key)
        if section:
            # The check has to happen HERE, not only in the ingest: this is the
            # script every curation pass reads its evidence from, and a curator
            # may never re-run the batch. A section built from another file is
            # the tucca-cellag/caail-planning#404 defect itself, so it is not served as the paper's
            # methods -- the ft-cache path below is tried instead.
            main_pdf = main_pdf_path(args.zotero_storage, pdf_key)
            src = section.get("source")
            rec["methods_provenance"] = section_provenance(
                src, main_pdf,
                file_binary_hash(main_pdf) if needs_file_hash(src) else None)
            # "unrecorded" would lump this ref in with the ~324 sections that
            # simply predate provenance, and it is not the same risk: Zotero
            # REFUSED to name a main PDF here, so this is precisely the
            # population the tucca-cellag/caail-planning#404 defect lives in -- a section built from
            # the supplement under the old first-listed rule. Say which it is,
            # the way the ingest's log already does, rather than letting the
            # batch and the serving script describe one state two ways.
            if rec["methods_provenance"] == "unrecorded" and rec["pdf_reason"]:
                rec["methods_provenance"] = "unresolved-main-pdf"
            if rec["methods_provenance"] == "mismatch":
                # methods_input is cleared with the rest: its own contract is
                # "the file this methods_text came from", and leaving it naming
                # the rejected PDF beside ft-cache text would describe the new
                # text with the old file's name. The rejected file is kept under
                # its own key so the finding is not lost.
                rejected = refuse_section(rec)
                section = None
                print(f"  WARNING: ref {rid}: the stored section was built from "
                      f'{rejected.get("filename")!r}, not the paper\'s '
                      "current main PDF; not served as its methods. Re-run "
                      "docling_ingest.py to rebuild it.", file=sys.stderr)
        rec["fulltext_chars"] = len(fulltext)
        if fulltext:
            rec["has_fulltext"] = True
            if not section:
                rec["methods_text"] = extract_methods(fulltext)
                rec["methods_source"] = "ftcache"
                # Ask the extractor where it started rather than re-deriving it.
                # Truncation is measured against the pre-strip length, because
                # extract_methods strips: a cut landing next to whitespace lands
                # just under the cap and an `== METHODS_WINDOW` test misses it.
                start, matched = methods_start(fulltext)
                rec["methods_strategy"] = "heading" if matched else "positional"
                rec["methods_truncated"] = (len(fulltext) - start) > METHODS_WINDOW
        corpus.append(rec)

    Path(args.out).write_text(
        json.dumps({"areas": area_labels, "refs": corpus},
                   indent=2, ensure_ascii=False),
        encoding="utf-8")
    # Also split into per-ref files so each Workflow agent reads only its own
    # paper's record (the Workflow sandbox can't read the combined file).
    per_ref_dir = Path(args.out).with_suffix("")  # matrix-corpus.json → matrix-corpus/
    per_ref_dir.mkdir(exist_ok=True)
    for rec in corpus:
        (per_ref_dir / f"ref-{rec['id']}.json").write_text(
            json.dumps(rec, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nWrote {len(corpus)} records → {args.out}", file=sys.stderr)
    print(f"  per-ref files → {per_ref_dir}/ref-<id>.json", file=sys.stderr)
    # Derive the summary from the records rather than from parallel counters, so
    # a printed figure cannot drift from the file it claims to describe.
    def n(pred):
        return sum(1 for r in corpus if pred(r))

    n_docling = n(lambda r: r["methods_source"] == "docling")
    n_ftcache = n(lambda r: r["methods_source"] == "ftcache")
    print(f"  usable full text: {n(lambda r: r['has_fulltext'])}   "
          f"ft-cache present: {n(lambda r: r['fulltext_chars'] > 0)}   "
          f"not-in-Zotero: {n_nozot}", file=sys.stderr)
    print(f"  methods from docling: {n_docling}   from ft-cache: {n_ftcache} "
          f"(of which truncated: {n(lambda r: r['methods_truncated'])})   "
          f"no evidence: {n(lambda r: not r['methods_text'].strip())}",
          file=sys.stderr)
    if n_ftcache:
        print(f"  NOTE: {n_ftcache} refs still read the ft-cache path; "
              f"run docling_ingest.py to cover them.", file=sys.stderr)


if __name__ == "__main__":
    main()
