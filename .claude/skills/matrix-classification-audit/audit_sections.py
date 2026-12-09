#!/usr/bin/env python3
"""Quality report over the located methods sections, and what still fails.

Answers the two questions worth asking after an ingest: how good is the corpus,
and what is left to fix. Spans are recomputed with the CURRENT rule rather than
read from the stored `strategy`, so a vocabulary change shows up here without a
`--respan` first -- which is how you tell whether a rule change is worth one.

    python3 .claude/skills/matrix-classification-audit/audit_sections.py
    python3 .claude/skills/matrix-classification-audit/audit_sections.py --misses

`--misses` prints the full heading list of every ref that still resolves to
nothing, which is the input to deciding whether a miss is a naming convention
worth adding or a paper whose methods are simply not in the PDF. Both exist:
Science research articles put methods in a supplementary file the library does
not hold, and no vocabulary rule can recover a section that is not there.
"""
import argparse
import json
import sys
import textwrap
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "zotero-collection-scope"))

import extract_matrix_corpus as ex  # noqa: E402
from docling_sections import end_reason_is_current, find_methods_span  # noqa: E402

# Matches read_docling_section's floor in extract_matrix_corpus: below this a
# "section" is a boundary bug, and preferring it would be worse than the
# ft-cache fallback it displaces.
MIN_SECTION_CHARS = 400


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--corpus", default=str(REPO / "docling-corpus"))
    ap.add_argument("--misses", action="store_true",
                    help="print the heading list of every unresolved ref")
    args = ap.parse_args()

    sec_dir = Path(args.corpus) / "sections"
    paths = sorted(sec_dir.glob("ref-*.json"),
                   key=lambda x: int(x.stem.split("-")[1]))
    if not paths:
        sys.exit(f"no sections in {sec_dir}; run docling_ingest.py first")

    # Which refs are expected to HAVE a methods section. A Reviews &
    # Perspectives entry or a Reference Work chapter has none because of what it
    # is, so counting it as a miss overstates the gap and points at work that
    # does not exist. CLAUDE.md's rule is that every count names the population
    # it counted, which is why this script prints the split rather than a total.
    #
    # NO FIGURES IN THIS COMMENT, DELIBERATELY. It used to quote both a corpus-wide
    # total and a matrix-participating one; the second went stale on 2026-08-24 and
    # this line went on asserting it — a stale copy of the very number the README
    # beside it warns about, in the script whose output that README transcribes.
    # Both move with every re-ingest. Run the script for the live ones.
    #
    # The first attempt at this fix removed one figure and left the other, INSIDE a
    # sentence announcing that there are no figures here. curation-page.test.ts now
    # checks, and caught exactly that on its first run.
    md = (REPO / "Papers.md").read_text(encoding="utf-8")
    _, cell_map = ex.parse_matrix(md)
    paper_refs = ex.parse_references(md)
    matrix_ids = set(cell_map)

    rows, misses = [], []
    for p in paths:
        d = json.loads(p.read_text())
        d["in_matrix"] = d["id"] in matrix_ids
        d["papers_section"] = paper_refs.get(d["id"], {}).get("section", "?")
        span = find_methods_span(d.get("headings", []))
        rows.append({
            "id": d["id"],
            "in_matrix": d["in_matrix"],
            "papers_section": d["papers_section"],
            "strategy": span["strategy"] if span["found"] else "none",
            "stored": d.get("strategy", "?"),
            # The END is part of staleness, not just the strategy and start.
            # Ref 334 stored the right strategy and the right start heading and
            # a 24-char section, because the old rule let "2.1. Ethics
            # Statement" terminate it. Comparing strategies alone calls that
            # current.
            "end": span["end_heading"],
            "stored_end": d.get("end_heading", ""),
            # Why the stored span ended. Headings decide whether a heading should
            # have ended it; whether an open span should have stopped at a
            # reference list depends on paragraphs the record does not keep, so
            # that half is --respan's to report (end_reason_is_current says why).
            "stored_reason": d.get("methods_end"),
            "reason_ok": end_reason_is_current(span, d.get("methods_end")),
            "chars": len(d.get("methods_text", "")),
            "n_pages": d.get("n_pages"),
            "n_headings": len(d.get("headings", [])),
        })
        if not span["found"]:
            misses.append(d)

    print(f"sections: {len(rows)}  "
          f"({sum(1 for r in rows if r['in_matrix'])} matrix-participating)")
    print("strategies (current rule):", dict(Counter(r["strategy"] for r in rows)))
    print("  matrix refs only        :",
          dict(Counter(r["strategy"] for r in rows if r["in_matrix"])))

    stale = [r for r in rows
             if r["strategy"] != r["stored"] or r["end"] != r["stored_end"]
             or not r["reason_ok"]]
    if stale:
        print(f"\n{len(stale)} section(s) were written under a different rule than the")
        print("current one. Run docling_ingest.py --respan to bring them up to date.")
        # A record with no end reason predates the field, and a respan can move
        # its end (a reference list the old rule left in the span), so it is
        # stale whatever its headings say. Named in full, not cut at 15: the
        # point of listing them is that a reader can find the ref they care about.
        unrecorded = [r for r in stale if r["stored_reason"] is None]
        if unrecorded:
            print(f"  {len(unrecorded)} record no end reason, so they predate it:")
            ids = ", ".join(str(r["id"]) for r in unrecorded)
            print(textwrap.fill(ids, width=88, initial_indent="    ",
                                subsequent_indent="    "))
        recorded = [r for r in stale if r["stored_reason"] is not None]
        for r in recorded[:15]:
            print(f'  ref {r["id"]:>4}  stored={r["stored"]:<11}-> {r["stored_end"]!r:<28} '
                  f'({r["stored_reason"] or "-"})  current={r["strategy"]} -> {r["end"]!r}')
        if len(recorded) > 15:
            print(f"  ... and {len(recorded) - 15} more")

    usable = [r for r in rows if r["chars"] >= MIN_SECTION_CHARS]
    short = [r for r in rows if r["stored"] != "none" and r["chars"] < MIN_SECTION_CHARS]
    if usable:
        sizes = sorted(r["chars"] for r in usable)
        print(f"\nusable sections (>= {MIN_SECTION_CHARS} chars): {len(usable)}")
        print(f'  median {sizes[len(sizes) // 2]:,}   min {sizes[0]:,}   max {sizes[-1]:,}')
        print(f"  larger than the old 12,000-char window: "
              f"{sum(1 for s in sizes if s > 12000)}")
    if short:
        print(f"\nlocated but under {MIN_SECTION_CHARS} chars (boundary suspects): {len(short)}")
        for r in short:
            print(f'  ref {r["id"]:>4}  {r["chars"]:>6} chars')

    # The number that matters is the one over refs a methods section is expected
    # of. The rest are reviews and reference-work chapters.
    m_miss = [d for d in misses if d["in_matrix"]]
    o_miss = [d for d in misses if not d["in_matrix"]]
    n_matrix = sum(1 for r in rows if r["in_matrix"])

    print(f"\nunresolved, matrix-participating: {len(m_miss)} of {n_matrix}")
    for d in m_miss:
        print(f'  ref {d["id"]:>4}  {len(d.get("headings", [])):>3} headings, '
              f'{d.get("n_pages")} pages')
    print(f"\nunresolved, not in the matrix: {len(o_miss)}"
          f"  (reviews and reference works have no methods section)")
    by_section = Counter(d["papers_section"] for d in o_miss)
    for sec, k in sorted(by_section.items()):
        print(f"  {k:>3}  {sec}")

    if args.misses:
        for d in misses:
            tag = "MATRIX" if d["in_matrix"] else d["papers_section"]
            print(f'\n=== ref {d["id"]}  [{tag}] ===')
            for h in d.get("headings", []):
                page = f'p{h.get("page")}' if h.get("page") else ""
                print(f'   {page:>5}  {(h.get("text") or "")[:88]}')


if __name__ == "__main__":
    main()
