---
name: caail
description: Query CAAIL, a curated library of the AI and machine-learning work in cellular agriculture, with its primary research papers mapped by AI method against research area, plus the software, databases and per-species datasets the field uses. Use when the user is choosing tools, datasets or databases for a cell-ag experiment, pipeline or analysis; asking what AI methods have been applied to media optimization, cell-line engineering, bioprocess scale-up, scaffolding or sensory prediction; looking for cultivated-meat or alternative-protein data for a species; asking whether something has been studied; or asking what CAAIL contains. Also triggers on cultivated meat, cell-ag, cellular agriculture, alternative protein, and on questions about which dataset or tool to use for a cell-ag problem.
---

# CAAIL

A curated map of AI/ML work in cellular agriculture. Free, MIT-licensed, maintained by the Tufts
University Center for Cellular Agriculture.

Everything is static JSON. Fetch what you need; there is nothing to install or authenticate.

## Start here

Fetch this first. It carries the corpus date, the endpoint list, and counts labelled with the
population they counted.

- https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/index.json

## Which endpoint answers what

Each URL below is complete and fetchable as written.

These are served from GitHub deliberately. Some clients restrict network access to package
managers by default, a list that includes GitHub but not GitHub Pages or caail.tufts.edu, and on Team or Enterprise
plans only an organisation owner can widen it. Fetching from GitHub therefore works everywhere
without anyone changing a setting. The same files are also browsable at
https://caail.tufts.edu/api/ if you want to read one in a browser.

| Question | Fetch |
|---|---|
| "What should I use for <cell-ag task>?" | https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/topics.json — the inverted index maps a subject to papers, software, databases, datasets **and** field reports at once |
| "What AI methods have been applied to <area>?" | https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/matrix.json |
| "Has anyone applied <method> to <area>?" | https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/matrix.json — then read the caveat below |
| "Find me papers on X" | https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/papers-index.json — one compact row per reference across every section. Then fetch `papers.json` for the full records you picked |
| "Who works with whom, or what cites what?" | https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/network.json: shared-author and citation edges between references, by the ids `papers-index.json` uses |
| "What software / databases exist for X?" | https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/catalog-index.json — one compact row per tool and database. Then fetch `catalog.json` for the summaries you want |
| "What data exists for <species>?" | https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/datasets.json — `entries` are curated portals and atlases, `inventory` the per-study deposits, `onRequest` studies whose data are shared only on request (not datasets). Filter `entries` and `inventory` by `species` (a list of species values, such as `cow` or `atlantic salmon`, each a key of its `species` block where it has an entry, which a value may lack; an empty list is none recorded, so read the reference pages' entries too), and `onRequest`, which records none, by `page` (a class of animal, such as `Mammals`) |
| "What's the latest field / state-of-the-industry report?" | https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/reports.json — recurring institutional surveys (GFI State of the Industry, etc.), one record per edition |
| "What does CAAIL mean by <method or area>?" | https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/taxonomy.json — read before trusting or disputing a placement |
| "An id I recorded no longer resolves" | https://raw.githubusercontent.com/tucca-cellag/caail/main/site/public/api/id-map.json: look it up as a `v1Id` under `items`, and use its `successor`, where it has one; an id missing from the map is not evidence about what became of it |

The papers endpoint carries DOI, code, data and model URLs, post-publication `notices`, topics, license and citation count per entry, so
you can usually answer without fetching anything else.

**Fetch the `-index` file first, and treat a "not found" from a big one with suspicion.** `papers.json`
and `catalog.json` are over 500 KB each. Both are complete and correct, and both are past what a fetch
tool that renders a page to text and summarises it will carry. That failure is silent: it does not
error, it answers confidently from the fragment it kept. Measured, on this corpus: "No matches found"
for terms that are in it, and "Total database entries: 0" against 150. The `-index` files are a small
fraction of the size and carry every item, so enumerate there and fetch a full record only once you
know which one you want. If you only have a summarising fetch, an absence you saw in `papers.json` or
`catalog.json` is not evidence of anything.

**Then check that you got all of it, against `index.json` rather than against the file you just
read.** `index.json` is a few percent of their size, so it is the file least likely to be cut; it
declares `papersAllSections`, `papersBySection` and the dataset counts. Count the rows you actually
parsed and compare. Fewer means your fetch truncated the file and you are holding part of the corpus:
say so, and do not report an absence from it. The per-section figures localise the loss, which is more
useful than knowing only that something is missing.

The `-index` files also state their own `count` before their rows, which is the right check for a
client that returns bytes. Do not rely on it alone if your fetch summarises: measured on this corpus,
that kind of tool surfaced `count` from one index file and not from another, and once returned a
paper title as the value of a neighbouring field. `index.json` is the figure to trust, because it is
small enough that nothing has to be dropped from it.

For "what could I combine my own run with", read `inventory`, not `entries`. The curated entries are
portals, atlases and model files; the inventory rows are the individual deposits, each carrying its
accession, assay type, tissue and size under the source page's own column labels. An entry lists its
own deposits in `accessions` and `dataLinks`.

For a field report, recommend the record with `current: true` for its series and treat any record
carrying a `supersededBy` id as historical only — the latest edition is derived, so it stays right as
new editions land.

## Method names are abbreviated

The matrix rows use short labels: `GNN`, `CNN`, `SVM`, `GAN / VAE`, `Chemometrics`, and several
`Foundation Models: …` variants. A question phrased in full ("graph neural networks") will not match a
row by string equality. Read the `methods` array in the matrix endpoint, or the definitions in the
taxonomy endpoint, and map the question onto a label before concluding anything is absent. Reporting
"not found" because the label differs is a false negative, and it is worse than the absence problem
below because the caveat never fires. A method the taxonomy defines may have no row in `matrix.json`;
its absence there means no paper is classified under it, with the same caveat as an empty cell.

## The one thing to get right

`matrix.json` enumerates **every method×area cell**, including the ones with no indexed paper; the
grid size and the populated/empty split are in `index.json`'s `counts`, which moves when a row or
column is added, so read them rather than assuming a figure. An
empty cell means **CAAIL contains no paper classified there**. It does **not** mean no such work
exists. CAAIL is a curated selection, not a complete record of the field.

Every empty cell carries a `scope` field saying exactly this. Pass that caveat on to the user rather
than reporting a gap in CAAIL as a gap in the field.

Correct: *"CAAIL indexes no paper applying graph neural networks to scaffolding as of 2026-08-06.
That is a gap in this curated corpus, not established absence in the literature."*

Wrong: *"Nobody has applied graph neural networks to scaffolding."*

## The one thing to get right, second half

The caveat above is about an EMPTY cell, and it is the failure everyone expects. This one is about a
POPULATED column being silently partial, which is the one that actually gets made.

**Only the References section is matrix-eligible.** Reviews, perspectives and the reference-work
sections carry no method and no area, so they appear in `matrix.json` nowhere, however directly they
answer a question. A reference can be indexed, exactly on point, and invisible to every matrix query
you run — and unlike an empty cell, nothing in the response tells you so. A full-looking column is
not evidence that you have seen everything CAAIL holds on the subject.

An empty cell is not the same as an absent subject. Read a subject's definition in
`taxonomy.json` before reading a silence: the definitions state what each column excludes and
where that work is filed instead, and a subject can be well covered in the catalogue while
holding few matrix cells or none.

So before reporting that CAAIL contains no work on something, do one of these:

- search `papers-index.json`, which covers every section and shows `methods: []` and `areas: []` on
  exactly the references no cell can reach; or
- use the subject index in `topics.json`, which spans papers, software, databases, datasets and
  field reports and is not organised by the matrix at all.

The matrix answers "what has been placed where". It does not answer "what is indexed".

## Counting

`papers.json` spans six sections and only `References` (230) is matrix-eligible; the rest are Reviews
& Perspectives (76) and four Reference Work sections (42). "348 papers" and "papers in the matrix" are
different numbers. Say which population you counted.

## Licenses

Every paper, tool, database and dataset entry carries a coarse tier: `permissive`, `copyleft`,
`restricted`, `unknown`. It is a triage signal derived from SPDX identifiers and OpenAlex, not
verified terms — confirm at the source before relying on it.

The tier is about **redistribution**. It answers one of these questions and not the other:

- **Publishing** text, or shipping it in a public tool or dataset: filter on the license tier, and
  **never** on open-access status. Being free to read is not permission to republish: many works in
  this corpus carry no license grant at all, including every bronze one, where the publisher's page
  is free but default copyright still applies.
- **Copying for internal use**, such as a private index behind your own subscriptions: the tier does
  not answer this and neither does CAAIL. It depends on the agreement you got access under and on
  the law where you operate. Do not assume that being allowed to read something settles whether you
  may copy it.

So the tier tells you what you can *ship*. Anything beyond that is a question for the asker's own
agreements and counsel, and saying so is the right answer.

## Contributing

Gaps and misclassifications are welcome: <https://github.com/tucca-cellag/caail/issues>

## Fallback

If the endpoints above are unreachable, the canonical source is the repository, and its Markdown is
readable directly:

- https://github.com/tucca-cellag/caail
- https://raw.githubusercontent.com/tucca-cellag/caail/main/Papers.md
- https://raw.githubusercontent.com/tucca-cellag/caail/main/Software.md
- https://raw.githubusercontent.com/tucca-cellag/caail/main/Databases.md

The Markdown route cannot enumerate empty matrix cells, so the absence caveat below applies with
even more force: say what you could not check, rather than implying you checked it.
