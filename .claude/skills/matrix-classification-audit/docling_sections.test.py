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

from docling_sections import (END_DOCUMENT, END_HEADING,  # noqa: E402
                              END_REFERENCE_LIST, end_reason_is_current,
                              find_methods_span, methods_paragraph_end)
import extract_matrix_corpus as ex  # noqa: E402

FIXTURES = json.load(open(os.path.join(HERE, "testdata", "headings.json")))

# Regression guards over REAL documents. Every span here was read off the paper
# and confirmed by hand; the synthetic block at the end of this file is the
# readable spec for each behaviour, and this is what holds the actual parses
# still. A Docling upgrade that changes how a real PDF is segmented fails here
# rather than silently changing what the audit reads.
#
# (ref, expected start heading, expected end heading, expected strategy)
# "" as an end heading means no heading ends the section.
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
    # the substantive body; a fixed-window slice from 10% in gave it far less.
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
# span's text items in reading order as (text, Docling label) pairs, the methods
# heading first. Every author, title, journal, tool and supplier below is
# invented.
# ---------------------------------------------------------------------------


def text(*paras):
    """Paragraphs Docling labelled as running text."""
    return [(p, "text") for p in paras]


def items(*paras):
    """Paragraphs Docling labelled as list items, as it sets a reference list."""
    return [(p, "list_item") for p in paras]


HEAD = [("Materials and Methods", "section_header")]

METHODS_PROSE = HEAD + text(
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
)


def reference_list(n, label="list_item"):
    """`n` invented reference entries, rotating through four citation styles.

    Rotating means one unrecognised style caps a run at three, so the cases
    below fail unless every style here is recognised.
    """
    out = []
    for i in range(n):
        year, vol, page = 1998 + i, 11 + i, 100 + 7 * i
        out.append(([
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
            # Surname first joined by "and", year bare after the authors.
            (f"Marchetti, P. and Osei, K. {year}. A fixture title number {i}. "
             f"Fict Rev. {vol}, {page}-{page + 9}."),
        ][i % 4], label))
    return out


# A methods section that cites as densely as a real one does: author-year,
# numbered and narrative citations, and a long run of short list items that
# each name a source. None of it is a reference list, so none of it is cut.
HEAVY_CITING = HEAD + text(
    ("Media design. The base formulation followed Arlington et al. (2014), "
     "with the growth factors replaced by recombinant analogues as in earlier "
     "work (Vessey & Okafor, 2019; Lindqvist, 2020; Marchetti et al., 2021). "
     "Glucose and glutamine were titrated over the ranges used previously "
     "[12-15], and the design space was bounded as in Osei (2018) and Dunlevy "
     "et al. (2022)."),
    ("Arlington, Vessey and Okafor (2016) introduced the scoring function used "
     "here, and its weights were taken unchanged from that study."),
) + items(*[
    f"Stage {i + 1} used the settings of Okafor et al. ({2008 + i}), as "
    f"adapted by Lindqvist ({2010 + i})."
    for i in range(16)
])

# Lists that are entry-SHAPED in all but one respect, eight long each, so a
# run is long enough to cut and only the missing respect stops it.
LETTERS = "ABCDEFGH"
NO_YEAR = items(*[
    f"Q. Arlington, T. Vessey, A fixture title number {i}. "
    f"J. Invented Stud. {11 + i}, {100 + i}-{109 + i}."
    for i in range(8)
])
OVER_LENGTH = items(*[
    f"Q. Arlington, T. Vessey, A fixture title number {i} "
    + "that runs on through clause after clause " * 12
    + f"J. Invented Stud. {11 + i}, {100 + i}-{109 + i} ({1998 + i})."
    for i in range(8)
])
assert all(len(t) > 500 for t, _ in OVER_LENGTH)
MID_PARAGRAPH = items(*[
    f"As set out in Q. Arlington, T. Vessey, A fixture title number {i}. "
    f"J. Invented Stud. {11 + i}, {100 + i}-{109 + i} ({1998 + i}), the cells "
    f"were seeded at low density."
    for i in range(8)
])

# Methods content that is not a bibliography, set as list items, in the shapes
# that looked like entries to the first version of the rule. A cut here deletes
# real methods, which is the failure this rule must never have.
NOT_A_BIBLIOGRAPHY = [
    ("a tool list whose items cite their papers",
     items(*[f"Tool{c}, Q. Arlington et al., {2010 + i}. Version {i}.2 with "
             f"default settings." for i, c in enumerate(LETTERS)])),
    ("a dataset list whose items cite their papers",
     items(*[f"SETX{i}, J. Okafor et al., {2005 + i}: {1000 * (i + 1)} images"
             for i in range(8)])),
    ("a supplier list (a name and its place look like a surname and initials)",
     items(*[f"Halvern NY, basal medium batch {i}, released {2010 + i}."
             for i in range(8)])),
    ("a donor table flattened to rows",
     items(*[f"Donor {c}, Angus steer, slaughtered March {2015 + i}, 18 months, "
             f"540 kg" for i, c in enumerate(LETTERS)])),
    ("an antibody list",
     items(*[f"Target{c} HC, clone {i}, invented supplier, lot {2016 + i}, 1:200"
             for i, c in enumerate(LETTERS)])),
    ("roman-numbered experiments",
     items(*[f"Experiment {r}. Run in {2015 + i} with seed {i}."
             for i, r in enumerate(["I", "II", "III", "IV", "V", "VI", "VII",
                                    "VIII"])])),
    # A reagent list and a numbered cell-line list: a name and its place, or a
    # line and its clone, have the surname-and-bare-initials shape, which is why
    # that shape is not recognised at all.
    ("a reagent and supplier list",
     items(*[f"Halvern BRL, Corvale CA, lot {2010 + i}." for i in range(8)])),
    ("a numbered cell-line list",
     items(*[f"{i + 1}) Line AB, Clone CD, passage {i}, {2010 + i}."
             for i in range(8)])),
    # A year-like quantity is not a year: these are author-shaped on purpose,
    # so only the year rule stands between them and a cut. A unit after the
    # number rules out the speed and the concentration. Each dilution ends
    # where a year could, at a full stop or a closing bracket, so the colon
    # before the number is the only thing ruling it out.
    ("a speed is not a year",
     items(*[f"Q. Arlington, T. Vessey, spun at 2000 rpm for {i + 2} min."
             for i in range(8)])),
    ("a concentration is not a year",
     items(*[f"Q. Arlington, T. Vessey, glucose 2000 mg/L in arm {i}."
             for i in range(8)])),
    ("a dilution ending the item is not a year",
     items(*[f"Q. Arlington, T. Vessey, antibody {i} diluted 1:2000."
             for i in range(8)])),
    ("a dilution in brackets is not a year",
     items(*[f"Q. Arlington, T. Vessey, antibody {i} (1:2000) in arm A."
             for i in range(8)])),
]

# Entries numbered as the rule accepts, "12." and "[12]". Without the entry
# number in the pattern, neither opens with an author, and the list stays.
NUMBERED = items(*[
    (f"{i + 1}. Q. Arlington, T. Vessey, A fixture title number {i}. "
     f"J. Invented Stud. {11 + i}, {100 + i}-{109 + i} ({1998 + i}).")
    if i % 2 == 0 else
    (f"[{i + 1}] Okafor, N., & Lindqvist, R. ({1998 + i}). A fixture title "
     f"number {i}.")
    for i in range(8)
])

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

BACK_MATTER = text("Acknowledgments. We thank an invented core facility for "
                   "imaging time and two anonymous colleagues for comments.")

# (name, span, paragraphs, expected number of paragraphs kept). The run length
# is written as a literal, 7 and 8, not derived from BIBLIOGRAPHY_RUN: a test
# that reads the constant agrees with any value it is given.
BIBLIOGRAPHY_CASES = [
    # The ref 72 shape: methods prose, then a reference list with no heading
    # before it, running to the end of the document.
    ("a headingless reference list ends the span",
     OPEN_SPAN, METHODS_PROSE + reference_list(30), 4),
    # ...including when back matter and a second list follow the first, as in
    # ref 72, where acknowledgements sit between two reference lists.
    ("the span ends at the first list, not after the back matter",
     OPEN_SPAN,
     METHODS_PROSE + reference_list(12) + BACK_MATTER + reference_list(12), 4),
    ("eight entries in a row end the span",
     OPEN_SPAN, METHODS_PROSE + reference_list(8), 4),
    ("numbered entries end the span",
     OPEN_SPAN, METHODS_PROSE + NUMBERED, 4),
    ("seven entries in a row do not",
     OPEN_SPAN, METHODS_PROSE + reference_list(7), 11),
    ("a single trailing entry is not trimmed",
     OPEN_SPAN, METHODS_PROSE + reference_list(1), 5),
    ("a methods section that cites heavily inline is not trimmed",
     OPEN_SPAN, HEAVY_CITING, 19),
    ("entries that give no year are not trimmed",
     OPEN_SPAN, METHODS_PROSE + NO_YEAR, 12),
    ("entries longer than one entry can be are not trimmed",
     OPEN_SPAN, METHODS_PROSE + OVER_LENGTH, 12),
    ("entries Docling set as running text are not trimmed",
     OPEN_SPAN, METHODS_PROSE + reference_list(8, label="text"), 12),
    ("an entry shape in mid-paragraph is not an entry",
     OPEN_SPAN, METHODS_PROSE + MID_PARAGRAPH, 12),
] + [
    (name, OPEN_SPAN, METHODS_PROSE + paras, 12)
    for name, paras in NOT_A_BIBLIOGRAPHY
] + [
    # A span a heading already ends is never touched by this rule.
    ("a span ended by a matched heading is untouched",
     CLOSED_SPAN, METHODS_PROSE + reference_list(30), 34),
]

print("\n=== a reference list with no heading before it ends the span ===")
for name, span, paras, want in BIBLIOGRAPHY_CASES:
    got, reason = methods_paragraph_end(span, paras)
    # The reason it records has to say what happened: a heading ended a closed
    # span, and an open one was either cut at a list or ran to the end.
    want_reason = (END_HEADING if span["end"] is not None
                   else END_REFERENCE_LIST if want < len(paras) else END_DOCUMENT)
    ok = got == want and reason == want_reason
    if not ok:
        fails += 1
    print(f'  [{"PASS" if ok else "FAIL"}] {name}')
    print(f'         kept {got} of {len(paras)} paragraphs, end {reason}')
    if not ok:
        print(f'    want {want}, end {want_reason}')

# A stored end reason is current only if the current rule could have written
# it. Headings settle heading-or-not; the record cannot settle which open
# reason. A record with none predates the field, which matters only where the
# current rule could now cut the span: an open one.
NO_SPAN = find_methods_span(h("A Paper Title", "Abstract", "Results"))
assert not NO_SPAN["found"]
REASON_CASES = [
    ("a heading-ended span recorded as heading-ended", CLOSED_SPAN, END_HEADING, True),
    ("a heading-ended span recorded as running to the end",
     CLOSED_SPAN, END_DOCUMENT, False),
    ("an open span recorded as cut at a list", OPEN_SPAN, END_REFERENCE_LIST, True),
    ("an open span recorded as running to the end", OPEN_SPAN, END_DOCUMENT, True),
    ("an open span recorded as heading-ended", OPEN_SPAN, END_HEADING, False),
    ("a record with no end reason, open span, is stale", OPEN_SPAN, None, False),
    ("a record with no end reason, closed span, is current", CLOSED_SPAN, None, True),
    ("no span, recorded as none", NO_SPAN, "", True),
    ("no span, nothing recorded, is current", NO_SPAN, None, True),
    ("no span, recorded as heading-ended, is stale", NO_SPAN, END_HEADING, False),
]
print("\n=== a stored end reason is checked against the current rule ===")
for name, span, stored, want in REASON_CASES:
    ok = end_reason_is_current(span, stored) is want
    if not ok:
        fails += 1
    print(f'  [{"PASS" if ok else "FAIL"}] {name}')

print(f'\n{"FAILED" if fails else "OK"}: {fails} failure(s)')
sys.exit(1 if fails else 0)
