#!/usr/bin/env python3
"""Exercise find_methods_span against real heading lists from the corpus.

Every case is a paper in the CAAIL matrix, and every expectation was read off
the paper's actual structure. The fixtures in testdata/headings.json are
generated from the DoclingDocument JSON (see make_fixtures.py), so they cannot
drift from what Docling produced.

Run:  python3 .claude/skills/matrix-classification-audit/docling_sections.test.py

The second block is the part that matters for tucca-cellag/caail-planning#189: it shows the OLD
`METHODS_HEAD_RE` failing on the same headings the new code handles. A guard
nobody has watched fail on the defect it guards is not evidence of anything.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "zotero-collection-scope"))

from docling_sections import (BIBLIOGRAPHY_RUN, find_methods_span,  # noqa: E402
                              methods_paragraph_end)
import extract_matrix_corpus as ex  # noqa: E402

FIXTURES = json.load(open(os.path.join(HERE, "testdata", "headings.json")))

# Regression guards over REAL documents. Every span here was read off the paper
# and confirmed by hand; the synthetic block at the end of this file is the
# readable spec for each behaviour, and this is what holds the actual parses
# still. A Docling upgrade that changes how a real PDF is segmented fails here
# rather than silently changing what the audit reads.
#
# (ref, expected start heading, expected end heading, expected strategy)
# "" as an end heading means the section runs to the end of the document.
CASES = [
    # --- publisher conventions, one real paper each ------------------------
    # Wiley separates the section number with a pipe.
    ("3",   "2 | METHODS",              "3 | RESULTS",     "explicit"),
    # ACS prefixes every section heading with a black square.
    ("105", "MATERIALS AND METHODS",    "RESULTS",         "explicit"),
    # Cell Press "STAR + METHODS", printed twice: a pointer on the summary page
    # and the real section further on. The real one runs to the end.
    ("115", "STAR + METHODS",           "",                "explicit"),
    # PDF layout runs the following heading onto the methods heading's line.
    ("92",  "Materials and methods summary Data curation and processing",
     "REFERENCES AND NOTES", "explicit"),
    ("259", "Methods Materials",        "References",      "explicit"),
    # The only methods heading is a summary.
    ("56",  "Methods Summary",          "Acknowledgments", "explicit"),
    # Nature names the architecture section after the system it describes.
    ("70",  "Coscientist system architecture", "Discussion", "explicit"),
    # A dissertation: every chapter has a methods section, and the first wins.
    # Choosing by span size instead picks a chapter arbitrarily.
    ("18",  "2.2. Methods",             "2.3. Results",    "explicit"),
    # "2.1. Ethics Statement" used to terminate this section after 24 chars.
    # Its real methods run 2.1 through 2.8, across pages 2-5.
    ("334", "2. Materials and Methods", "3. Results",      "explicit"),
    # Back-matter methods whose subsections include Data availability: the
    # section must run past it to the first strong heading.
    ("104", "Methods",                  "Acknowledgements", "explicit"),
    ("24",  "Materials and Methods",    "Acknowledgments", "explicit"),
    ("98",  "4 Methods",                "Declarations",    "explicit"),
    ("93",  "4 METHOD",                 "6 CONCLUSION",    "explicit"),

    # --- the original evaluation sample ------------------------------------
    # Straightforward: numbered Methods followed by numbered Results. The one
    # ref in the sample the old extractor did NOT truncate -- and it still
    # over-collected, running past Results to the end of the document.
    ("43",  "2. MATERIALS AND METHODS", "3. RESULTS",   "explicit"),

    # Back-matter methods. `Online Methods` sits on page 22 of 43, AFTER
    # Discussion. The old extractor's positional fallback starts 10% into the
    # document and captures none of it.
    #
    # The 43 is NOT verifiable from the fixture beside this file, and reading it
    # off there is how the figure was wrong (34) in five places for weeks.
    # headings.json holds HEADINGS: ref 51's last one, `References`, is on page
    # 34, and the document runs to 43. The total lives only in the gitignored
    # converted corpus, so measure it with docling_ingest.py rather than
    # inferring it. curation-page.test.ts checks the five copies agree.
    ("51",  "Online Methods",           "References",   "explicit"),

    # Non-standard section name: the methods section is called "Implementation".
    ("220", "2 Implementation",         "4 Conclusion", "explicit"),

    # Non-standard section name: "Experiment", which the old regex missed
    # because it required the adjective "experimental".
    ("333", "Experiment",               "Results",      "explicit"),

    # Roman-numbered sections, and the methods section is named after the
    # method itself. The old regex missed it on both counts: it matched only
    # arabic numbering, and its vocabulary had no entry for a section named
    # after an algorithm.
    ("34",  "II. GENETIC ALGORITHM",    "III. RESULTS", "explicit"),

    # A systems paper with no methods section of any name. Nothing matches the
    # methods vocabulary, so the positional strategy takes the body between the
    # introduction and the conclusion. Deliberately over-inclusive: it collects
    # sections 2 through 6 rather than pretending to a precision the document
    # does not support. The consumer is classification grounding, which wants
    # the substantive body; a 12,000-char slice from 10% in gave it far less.
    ("162", "2. SciAtlas",              "7. Conclusion", "positional"),
]

# Refs where the OLD flat-text regex found no methods heading at all and fell
# back to slicing from 10% into the document.
OLD_REGEX_FAILURES = [k for k, v in FIXTURES.items() if not v["regex_found_methods"]]

fails = 0

print("=== find_methods_span locates the real section ===")
for ref, want_start, want_end, want_strategy in CASES:
    heads = FIXTURES[ref]["headings"]
    got = find_methods_span(heads)
    start = got["heading"]
    end = got["end_heading"]
    ok = (start == want_start and end == want_end
          and got["strategy"] == want_strategy)
    if not ok:
        fails += 1
    print(f'  [{"PASS" if ok else "FAIL"}] ref {ref:>4} '
          f'{got["strategy"]:>10}  {start!r} -> {end!r}')
    if not ok:
        print(f'         want {want_strategy:>10}  {want_start!r} -> {want_end!r}')

print("\n=== every sampled ref now resolves to a section ===")
for ref in sorted(FIXTURES, key=int):
    got = find_methods_span(FIXTURES[ref]["headings"])
    ok = got["found"]
    if not ok:
        fails += 1
    print(f'  [{"PASS" if ok else "FAIL"}] ref {ref:>4} '
          f'{got["strategy"]:>10}  {got["heading"]!r}')

print("\n=== the defect this guards: the OLD regex fails these headings ===")
print("    (each of these is a ref where extract_methods fell back to a")
print("     positional slice; the new code resolves all of them)")
for ref in sorted(OLD_REGEX_FAILURES, key=int):
    heads = FIXTURES[ref]["headings"]
    # Does ANY heading match the old vocabulary? This is the old regex given
    # the best possible input -- a clean heading list rather than raw text --
    # and it still misses, which is why the fix is not "run the old regex on
    # better text".
    old_hit = next((h["text"] for h in heads
                    if ex.METHODS_HEAD_RE.match(h["text"].strip())), None)
    new = find_methods_span(heads)
    # The guard is meaningful only if old misses AND new finds.
    ok = old_hit is None and new["found"]
    if not ok and old_hit is not None:
        # Not a failure of the new code; the old regex happened to match a
        # heading even though it missed in flat text. Report, don't fail.
        print(f'  [note] ref {ref:>4} old regex matched {old_hit!r} on the '
              f'heading list (it missed in flat text)')
        continue
    if not ok:
        fails += 1
    print(f'  [{"PASS" if ok else "FAIL"}] ref {ref:>4} '
          f'old=MISS  new={new["strategy"]} {new["heading"]!r}')


# ---------------------------------------------------------------------------
# Synthetic structures. Real papers cover the conventions we have met; these
# cover the ones that broke the first implementation, each reduced to the
# smallest heading list that reproduces it.
# ---------------------------------------------------------------------------

def h(*names):
    return [{"text": n, "level": 1, "page": i + 1} for i, n in enumerate(names)]


# (name, headings, expected start heading, expected end heading)
SYNTHETIC = [
    # A methods section routinely contains an "Ethics statement" or a "Data
    # availability" subsection. When those ended a section unconditionally, the
    # span collapsed to the methods heading alone -- and because
    # read_docling_section only rejected an EMPTY section, that ~22-char
    # fragment beat the ft-cache and was labelled the better evidence.
    ("ethics subsection does not end methods",
     h("A Paper Title", "Abstract", "Introduction", "Materials and Methods",
       "Ethics statement", "Cell culture", "Statistical analysis",
       "Results", "Discussion", "References"),
     "Materials and Methods", "Results"),
    ("data availability subsection does not end methods",
     h("A Paper Title", "Introduction", "Methods", "Data availability",
       "Cell lines", "Results", "References"),
     "Methods", "Results"),

    # ...but the same heading legitimately ends a BACK-MATTER methods section,
    # where no strong heading follows. Both behaviours come from one rule:
    # strong wins wherever it appears, weak only when no strong one follows.
    ("data availability does end a back-matter methods section",
     h("A Paper Title", "Introduction", "Results", "Discussion",
       "Online Methods", "Cell lines", "Data availability"),
     "Online Methods", "Data availability"),

    # A contents block lists section names before the introduction. Taking the
    # first vocabulary match picked the table-of-contents entry over the real
    # section further down.
    ("a contents entry does not beat the real section",
     h("A Paper Title", "Contents", "Methods", "Results", "Introduction",
       "Materials and Methods", "Cell culture", "Results", "Discussion"),
     "Materials and Methods", "Results"),

    # Heading 0 is usually the title, but not always: skipping it by index threw
    # away the only evidence on a PDF whose first section_header is the methods
    # heading. Three of the ten committed fixtures start with journal furniture
    # ("RESEARCH", "OPENACCESS", "Databases and ontologies"), not a title.
    ("a methods heading at index 0 is not discarded",
     h("Materials and Methods", "Cell culture", "Results", "Discussion"),
     "Materials and Methods", "Results"),

    # Publisher house styles, each found in a real ref that resolved to nothing.
    # ACS prints a black square before every section heading (ref 105).
    ("ACS glyph-prefixed headings",
     h("A Paper Title", "■ INTRODUCTION", "■ MATERIALS AND METHODS",
       "■ RESULTS", "■ DISCUSSION", "■ REFERENCES"),
     "MATERIALS AND METHODS", "RESULTS"),
    # Wiley separates the section number with a pipe (ref 3). Numbering is kept
    # in the returned text -- only decoration is stripped -- so the expected
    # heading carries its "2 | ", exactly as ref 43 carries its "2. ".
    ("Wiley pipe-separated section numbers",
     h("A Paper Title", "1 | INTRODUCTION", "2 | METHODS",
       "2.1 | Cells and media components", "3 | RESULTS",
       "4 | DISCUSSION AND CONCLUSION"),
     "2 | METHODS", "3 | RESULTS"),
    # A preprint whose only methods heading is a summary (ref 56).
    ("Methods Summary is a methods heading",
     h("A Paper Title", "1. Introduction", "2. Results", "3. Discussion",
       "Methods Summary", "Acknowledgments", "References"),
     "Methods Summary", "Acknowledgments"),

    # PDF layout runs the next heading onto the methods heading's line: ref 92
    # prints "Materials and methods summary Data curation and processing", ref
    # 259 prints "Methods Materials". An end-anchored pattern loses both.
    ("a heading with the next one run onto it still matches",
     h("A Paper Title", "Introduction", "Results",
       "Materials and methods summary Data curation and processing",
       "Modeling framework", "REFERENCES AND NOTES"),
     "Materials and methods summary Data curation and processing",
     "REFERENCES AND NOTES"),

    # Cell Press prints "STAR + METHODS" twice: once on the summary page as a
    # cross-reference, once as the real section further on (ref 115). Taking the
    # first gives a stub, so a nearly empty first span defers to a much larger
    # later one.
    ("a pointer defers to the section it points at",
     h("A Paper Title", "INTRODUCTION", "RESULTS", "DISCUSSION",
       "STAR + METHODS", "SUPPLEMENTAL INFORMATION", "ACKNOWLEDGMENTS",
       "REFERENCES",
       "STAR + METHODS", "KEY RESOURCES TABLE", "RESOURCE AVAILABILITY",
       "EXPERIMENTAL MODEL AND SUBJECT DETAILS", "METHOD DETAILS",
       "Input preprocessing"),
     "STAR + METHODS", ""),

    # ...but a document with SEVERAL legitimate methods sections keeps the
    # first. Ref 18 is a dissertation whose every chapter has one, and choosing
    # by span size picks a chapter arbitrarily. This is why the override above
    # is narrow rather than "prefer the biggest".
    ("a thesis keeps the first of several methods sections",
     h("A Thesis Title", "Introduction and Literature Review",
       "2.1. Introduction", "2.2. Methods", "2.3. Results", "2.4. Discussion",
       "3.1. Introduction", "3.2. Materials and Methods", "3.3. Results",
       "3.4. Discussion", "Bibliography"),
     "2.2. Methods", "2.3. Results"),
]

print("\n=== synthetic structures that broke the first implementation ===")
for name, heads, want_start, want_end in SYNTHETIC:
    got = find_methods_span(heads)
    ok = got["heading"] == want_start and got["end_heading"] == want_end
    if not ok:
        fails += 1
    print(f'  [{"PASS" if ok else "FAIL"}] {name}')
    print(f'         {got["heading"]!r} -> {got["end_heading"]!r}')
    if not ok:
        print(f'    want {want_start!r} -> {want_end!r}')


# ---------------------------------------------------------------------------
# A reference list no heading announces. When no end heading matches, a span
# runs to the end of the document, and if Docling detected no References
# heading the bibliography arrives inside the methods text: other papers' method
# names, quotable as if this paper used them. These are paragraph lists, the
# span's text items in reading order with the methods heading first. Every
# author, title and journal below is invented.
# ---------------------------------------------------------------------------

METHODS_PROSE = [
    "Materials and Methods",
    ("Cell culture. Primary myoblasts from an invented donor line were expanded "
     "on gelatin-coated flasks in a serum-free medium and passaged at 70% "
     "confluence. Each culture was split into four arms and sampled daily for "
     "nine days, and the medium was replaced every second day."),
    ("Model fitting. A gradient-boosted regressor and a Gaussian process were "
     "trained on the daily cell counts with five-fold cross-validation repeated "
     "ten times. Hyperparameters were chosen on the training folds only, and "
     "the held-out fold was scored by root mean squared error."),
    ("Statistics. Arms were compared with a mixed model holding donor as a "
     "random effect, and p-values were adjusted for multiple comparisons."),
]


def reference_list(n):
    """`n` invented reference entries, rotating through four citation styles.

    Rotating means one unrecognised style caps a run at three, so the cases
    below fail unless every style here is recognised.
    """
    out = []
    for i in range(n):
        year, vol, page = 1998 + i, 11 + i, 100 + 7 * i
        out.append([
            # Initials first, year last in parentheses (the shape ref 72 has).
            (f"Q. Arlington, T. Vessey, A fixture title number {i}. "
             f"J. Invented Stud. {vol}, {page}-{page + 9} ({year})."),
            # The same with "et al." after the first author, which is how most
            # of ref 72's entries read and which the first version missed.
            (f"L. Brennagh et al., A fixture title number {i}. "
             f"Proc. Imag. Soc. {vol}, {page} ({year})."),
            # Surname first, year after the authors.
            (f"Okafor, N., & Lindqvist, R. ({year}). A fixture title number {i}. "
             f"Journal of Made-up Results, {vol}({i + 1}), {page}-{page + 9}."),
            # Surname then bare initials, year before the volume.
            (f"Marchetti P, Osei K, Dunlevy A. A fixture title number {i}. "
             f"Fict Rev. {year};{vol}:{page}-{page + 9}."),
        ][i % 4])
    return out


# A methods section that cites as densely as a real one does: author-year,
# numbered and narrative citations, and a long run of short paragraphs that
# each name a source. None of it is a reference list, so none of it is cut.
HEAVY_CITING = [
    "Materials and Methods",
    ("Media design. The base formulation followed Arlington et al. (2014), "
     "with the growth factors replaced by recombinant analogues as in earlier "
     "work (Vessey & Okafor, 2019; Lindqvist, 2020; Marchetti et al., 2021). "
     "Glucose and glutamine were titrated over the ranges used previously "
     "[12-15], and the design space was bounded as in Osei (2018) and Dunlevy "
     "et al. (2022)."),
    ("Arlington, Vessey and Okafor (2016) introduced the scoring function used "
     "here, and its weights were taken unchanged from that study."),
] + [
    f"Stage {i + 1} used the settings of Okafor et al. ({2008 + i}), as "
    f"adapted by Lindqvist ({2010 + i})."
    for i in range(2 * BIBLIOGRAPHY_RUN)
]

# The span find_methods_span returns when nothing ends the section: a
# back-matter methods heading with no strong or weak heading after it.
OPEN_SPAN = find_methods_span(
    h("A Paper Title", "Introduction", "Results", "Discussion",
      "Materials and Methods"))
# ...and one a matched end heading bounds.
CLOSED_SPAN = find_methods_span(
    h("A Paper Title", "Introduction", "Materials and Methods", "Results",
      "Discussion", "References"))
assert OPEN_SPAN["end"] is None and CLOSED_SPAN["end"] is not None

BACK_MATTER = [("Acknowledgments. We thank an invented core facility for "
                "imaging time and two anonymous colleagues for comments.")]

# (name, span, paragraphs, expected number of paragraphs kept)
BIBLIOGRAPHY_CASES = [
    # (a) The ref 72 shape: methods prose, then a reference list with no
    # heading before it, running to the end of the document.
    ("a headingless reference list ends the span",
     OPEN_SPAN, METHODS_PROSE + reference_list(30), len(METHODS_PROSE)),
    # ...including when back matter and a second list follow the first, as in
    # ref 72, where acknowledgements sit between two reference lists.
    ("the span ends at the first list, not after the back matter",
     OPEN_SPAN,
     METHODS_PROSE + reference_list(12) + BACK_MATTER + reference_list(12),
     len(METHODS_PROSE)),
    # (b) Dense inline citation is not a reference list.
    ("a methods section that cites heavily inline is not trimmed",
     OPEN_SPAN, HEAVY_CITING, len(HEAVY_CITING)),
    # (c) One entry, or a run one short of the threshold, is not sustained.
    ("a single trailing entry is not trimmed",
     OPEN_SPAN, METHODS_PROSE + reference_list(1), len(METHODS_PROSE) + 1),
    ("a run one short of the threshold is not trimmed",
     OPEN_SPAN, METHODS_PROSE + reference_list(BIBLIOGRAPHY_RUN - 1),
     len(METHODS_PROSE) + BIBLIOGRAPHY_RUN - 1),
    # (d) A span a heading already ends is never touched by this rule.
    ("a span ended by a matched heading is untouched",
     CLOSED_SPAN, METHODS_PROSE + reference_list(30),
     len(METHODS_PROSE) + 30),
]

print("\n=== a reference list with no heading before it ends the span ===")
for name, span, paras, want in BIBLIOGRAPHY_CASES:
    got = methods_paragraph_end(span, paras)
    ok = got == want
    if not ok:
        fails += 1
    print(f'  [{"PASS" if ok else "FAIL"}] {name}')
    print(f'         kept {got} of {len(paras)} paragraphs')
    if not ok:
        print(f'    want {want}')

print(f'\n{"FAILED" if fails else "OK"}: {fails} failure(s)')
sys.exit(1 if fails else 0)
