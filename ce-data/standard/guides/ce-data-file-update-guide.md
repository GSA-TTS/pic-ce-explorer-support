---
title: "Updating CE data files"
subtitle: "How to add and change categorical exclusions, adoptions, conditions and extraordinary circumstances"
date: "November 2026 · Data standard 1.3 · CE file format 1.2"
---

# About this guide

Each agency's categorical exclusions (CEs) live in one **data file**, a JSON file
that follows the categorical exclusion data standard, part of version 1.3 of the
NEPA and Permitting Data and Technology Standard. The file's format version
(`schema_version`) is 1.2. CE Explorer reads agency files in this format. This guide explains how to change a file by hand:

- add, change or retire a CE, including one established by Congress
- record a CE the agency adopted from another agency
- add or change conditions and extraordinary circumstances
- update the other fields: dates, titles, references and so on

All examples use a made-up agency, `EXA`. The IDs are made up but in the same form as
real ones: a CE's ID is a UUID such as `6f1d2c3a-8b4e-4f7a-9c21-5d3e8a7b1c42`, and
condition, circumstance and heading IDs are short labels such as
`condition-exa-trail-width`.

The format is published as the categorical exclusion data standard in
[GSA-TTS/pic-standards](https://github.com/GSA-TTS/pic-standards), in the folder
`src/data-standards-annex/ce-schema/`:

| File | What it is |
|---|---|
| `categorical-exclusions.schema.json` | The schema: the exact rules a data file must follow |
| `nepa_ce_catalog_standard.md` | The full standard, field by field |
| `example-data/categorical-exclusions.json` | A complete made-up file that uses every part of the standard |
| `worked-implementations/` | Short excerpts of real agency files |

The check described in [Check your work](#check-your-work) is
`scripts/check-ce-file.js` in the same repository.

This guide covers the everyday changes. When you need more detail, the standard
document is the reference.

# Before you start

## Know which file to edit

Edit the agency's **master copy**, the file the agency publishes. CE Explorer reads the
published file, so a change only counts once it's in that file.

- **Don't edit other copies,** such as one downloaded from CE Explorer. They're
  overwritten the next time CE Explorer reads the agency's file.
- **If the file is produced by a tool or script,** change what the tool reads and
  produce the file again. Otherwise your edits are lost the next time it runs.

## What you need

- A text editor that understands JSON. It shows mistakes like a missing comma as you
  type. VS Code works well. If you can't install software, its web version at
  [vscode.dev](https://vscode.dev) opens files on your computer in the browser
  without uploading them.
- A copy of the file to work on. Keep the original until your change passes the check.
- The check, in [Check your work](#check-your-work).

# How the file is organized

The file has four lists of CE information, under `categorical_exclusions`, plus a
list of adoptions. Each list is a property of the file whose value is an array of
entries. Every entry that belongs to a CE carries that CE's `source_exclusion_id`.
That ID is what links the entries together.

```text
categorical_exclusions
  core_exclusions                         one entry per CE: its ID, citation and text
  exclusion_details                       at most one entry per CE: titles, headings, link
  exclusion_conditions                    zero or more entries per CE
  exclusion_extraordinary_circumstances   zero or more entries per CE
adopted_categorical_exclusions            one entry per adopted CE
```

A trimmed-down file looks like this:

```json
{
  "schema_version": "1.2",
  "agency": {
    "abbreviation": "EXA",
    "name": "Example Agency",
    "legal_reference": {
      "citation": "Example Agency NEPA Procedures",
      "url": "https://www.example.gov/nepa"
    }
  },
  "published": {
    "version": "2026-11",
    "last_updated": "2026-11-01",
    "current_as_of": "2026-11-16"
  },
  "catalog": {
    "scope": "agency",
    "is_complete_catalog": true
  },
  "categorical_exclusions": {
    "core_exclusions": [],
    "exclusion_details": [],
    "exclusion_conditions": [],
    "exclusion_extraordinary_circumstances": []
  },
  "adopted_categorical_exclusions": []
}
```

All four properties under `categorical_exclusions` must be present, even when
empty (`[]`). A version 1.2 file must also have the `catalog` block (see
[Agency and catalog](#agency-and-catalog)).

# Rules that always apply

1. **Never change an existing CE's `source_exclusion_id`.** The ID is how CE Explorer
   knows a CE is the same CE across updates. Even if the citation or text changes,
   the ID stays.
2. **Never make up an official ID.** CEQ issues official CE IDs. A new CE that has no
   official ID yet gets a new random ID marked `provisional` (see
   [Adding a CE](#adding-a-ce)).
3. **Every entry must point to a CE that exists.** If a condition, detail, extraordinary
   circumstance or adoption entry uses an ID that isn't in `core_exclusions`, the file
   fails.
4. **Don't use the citation as an ID.** Citations change when an agency renumbers.
5. **Use these formats:**
   - dates are `YYYY-MM-DD`, such as `2026-11-16`
   - links start with `https://`
   - the agency abbreviation is uppercase, such as `EXA` or `DOI-BLM`
6. **Keep the JSON valid.** Text goes in double quotes, items in a list are separated
   by commas, and there's no comma after the last item.

# Categorical exclusions

## Adding a CE

A new CE needs one entry in `core_exclusions`. It should also get one entry in
`exclusion_details`, and, if they apply, condition and extraordinary circumstance
entries.

**Step 1. Make a new ID.** Run this in a terminal and copy the result:

```bash
python3 -c "import uuid; print(uuid.uuid4())"
```

**Step 2. Add the core entry** to `core_exclusions`:

```json
{
  "source_exclusion_id": "6f1d2c3a-8b4e-4f7a-9c21-5d3e8a7b1c42",
  "citation": "EXA Procedures, Appendix A, A5",
  "ce_core": "Routine maintenance of existing trails, including clearing brush and repairing tread.",
  "adopted": false,
  "status": "active",
  "identity": { "status": "provisional" },
  "references": [
    {
      "citation": "EXA NEPA Procedures (2026)",
      "url": "https://www.example.gov/nepa",
      "locator": "Appendix A, A5",
      "source_kind": "implementing_procedures",
      "role": "basis"
    }
  ]
}
```

| Field | What to put in it |
|---|---|
| `source_exclusion_id` | The new ID from step 1. Required. |
| `citation` | How the agency cites the CE. Required. |
| `ce_core` | The CE's text, exactly as the agency publishes it. Required. Use `\n` for a line break between list items. |
| `adopted` | `false` for the agency's own CE. See [Adoptions](#adoptions). |
| `status` | `active`, or `deprecated` for a retired CE. |
| `identity.status` | `provisional` for a new CE with no CEQ-issued ID. |
| `references` | Where the CE comes from. See [References](#references). |

**Step 3. Add the detail entry** to `exclusion_details`. It controls how the CE is
titled and grouped on the site:

```json
{
  "source_exclusion_id": "6f1d2c3a-8b4e-4f7a-9c21-5d3e8a7b1c42",
  "display_title": "A5 Trail maintenance",
  "header": "A5 — EXA Procedures, Appendix A",
  "section_header": "Recreation",
  "section_header_id": "header-exa-recreation",
  "source_url": "https://www.example.gov/nepa#a5"
}
```

Only `source_exclusion_id` is required. A CE can have **at most one** detail entry.
CEs that share a `section_header` are grouped together. Use the same
`section_header_id` for all of them, written in lowercase with hyphens.

**Step 4.** Add any conditions and extraordinary circumstances. See
[Conditions](#conditions) and
[Extraordinary circumstances](#extraordinary-circumstances).

## Adding a CE established by Congress

Some CEs are set by law rather than by the agency, for example a statute that says
certain actions "shall be categorically excluded." Add one the same way as any other
CE, with one difference: its `references` **must** include a reference to the statute
with `"source_kind": "statute"` and `"role": "basis"`. That reference is how CE
Explorer and other tools know Congress established the CE. List the agency's
regulation or handbook that repeats the CE as a separate reference with
`"role": "related"`:

```json
{
  "source_exclusion_id": "9b7e5d1c-2f4a-4c8e-b6d3-7a1e0f9c5b28",
  "citation": "16 U.S.C. 6554(d)",
  "ce_core": "Applied silvicultural assessment and research treatments, as described in the Act, on not more than 1,000 acres.",
  "adopted": false,
  "status": "active",
  "identity": { "status": "provisional" },
  "references": [
    {
      "citation": "Healthy Forests Restoration Act of 2003, § 404(d) (Pub. L. 108-148)",
      "locator": "16 U.S.C. 6554(d)",
      "url": "https://www.govinfo.gov/link/uscode/16/6554",
      "source_kind": "statute",
      "role": "basis"
    },
    {
      "citation": "EXA NEPA Procedures (2026)",
      "locator": "Appendix A, A9",
      "source_kind": "implementing_procedures",
      "role": "related"
    }
  ]
}
```

- Use `statute` only when the law itself creates the CE. A CE the agency created
  under its own authority uses `implementing_procedures` or `regulation` as its
  basis, even if the agency's procedures mention a statute.
- Put the reference on the CE's own entry in `core_exclusions`. References on its
  detail, conditions or circumstances don't count.
- If the agency **adopted** a CE that Congress established for another agency,
  record it as an adoption instead (see [Adoptions](#adoptions)) and don't add a
  `statute` basis reference.
- You can also say so to readers, for example with a section heading such as
  "Established by statute" or `intro_text` that begins "Established by Congress".
  Tools don't rely on these, so the `statute` reference is still needed.

The check can't tell whether a law established a CE, so it won't warn you if the
`statute` reference is missing.

## Changing a CE's text or citation

Edit `ce_core` or `citation` in place. **Keep the same `source_exclusion_id`.**

Before:

```json
"ce_core": "Routine maintenance of existing trails."
```

After:

```json
"ce_core": "Routine maintenance of existing trails, including clearing brush and repairing tread."
```

Then update `published.last_updated` (see [Dates](#dates-and-versions)).

> **Struck-through words.** Some CEs have a `ce_core_annotations` list that marks
> words as deleted. Each mark gives the exact position of the words (`start` and
> `end` count characters from the beginning of the text). If you edit text **before**
> or **inside** a marked word, the positions no longer match and the check fails with
> `deletion marks must be ordered, nonoverlapping, in bounds and match the text`. Edits **after** the last marked word are safe. If you must
> edit earlier text, recount `start` and `end`, or ask a developer.

## Retiring a CE

Don't delete a CE that has been published. Mark it retired so the history is kept and
the site hides it:

```json
{
  "source_exclusion_id": "0c9e4a71-6d2b-4b3f-a8e5-19f6d7c2e3a0",
  "citation": "EXA Procedures, Appendix A, A2",
  "ce_core": "Issuance of annual fishing permits.",
  "status": "deprecated",
  "status_note": "Removed in the 2026 revision of the EXA procedures.",
  "effective_to": "2026-10-01"
}
```

Leave its detail, condition and extraordinary circumstance entries as they are.

Delete a CE outright only if it was never published, for example a mistake in a
draft. When you do, also delete **every** entry that uses its ID: the detail entry,
conditions, extraordinary circumstances and any adoption entry.

## Replacing a CE with a new version

If the agency revises a CE but it's still "the same" CE, edit it in place and keep
the ID. If the agency withdraws a CE and creates a different one, retire the old
CE and add the new one with a new ID.

# Adoptions

An agency can adopt another agency's CE under NEPA section 109. An adopted CE needs
**two** things, and the file fails if either is missing:

1. A core entry with `"adopted": true`.
2. An entry in `adopted_categorical_exclusions` with the same `source_exclusion_id`.

## Adding an adopted CE

**Step 1. Find the original CE's ID.** Open the other agency's data file in CE
Explorer and find the CE you're adopting. Copy its `source_exclusion_id`. This is how
CE Explorer links the adoption to the original. Don't use the citation for this.

**Step 2. Add the core entry** with a new ID of its own:

```json
{
  "source_exclusion_id": "d84f3b2e-1a7c-4c6d-b9e0-2e5f8a1d7c64",
  "citation": "EXA adoption of DOE CE B1.3",
  "ce_core": "Routine maintenance activities and custodial services for buildings, structures, rights-of-way, infrastructures, and equipment.",
  "adopted": true,
  "status": "active",
  "identity": { "status": "provisional" }
}
```

**Step 3. Add the adoption entry** to `adopted_categorical_exclusions`:

```json
{
  "source_exclusion_id": "d84f3b2e-1a7c-4c6d-b9e0-2e5f8a1d7c64",
  "adopted_from_agency_abbreviation": "DOE",
  "adopted_from_agency": "U.S. Department of Energy",
  "adopted_from_source_exclusion_id": "9b2c7e1a-4f3d-5a8b-b6c2-e1d0f4a7c385",
  "adopted_from_citation": "10 CFR 1021, Appendix B, B1.3",
  "adopted_text": "Routine maintenance activities and custodial services for buildings, structures, rights-of-way, infrastructures, and equipment.",
  "adoption_scope": "full",
  "adoption_date": "2026-06-12",
  "adoption_notice_url": "https://www.example.gov/nepa/adoption-notice-2026-06.pdf",
  "adoption_authority_citation": "NEPA section 109, 42 U.S.C. 4336c",
  "notes": "Adopted by the EXA Lands Office effective 2026-06-12."
}
```

| Field | What to put in it |
|---|---|
| `source_exclusion_id` | The adopting agency's ID for this CE, the same as the core entry. Required. |
| `adopted_from_agency_abbreviation` | The original agency, in uppercase. Required. |
| `adopted_from_source_exclusion_id` | The original CE's ID from step 1. Required. |
| `adopted_text` | The CE text as the **adopting** agency states it. Required. Copy it even if it's identical to the original, because the original may change later. |
| `adoption_scope` | `full`; `partial` if only part was adopted; `modified` if the wording was changed. Explain partial or modified adoptions in `notes`. A `partial` adoption **must** also have `adopted_from_locator`, saying which part was adopted, such as `"(a)(1)-(3)"`. |
| `adopted_from_locator` | Where the adopted CE sits in the original agency's procedures. Required when the scope is `partial`. |
| `adoption_date` | When the adoption took effect. |
| `adoption_notice_date`, `adoption_notice_url` | The public notice of adoption. |
| `effective_from`, `effective_to` | Optional. If both are given, the start can't be after the end. |

Each adopted CE has **exactly one** adoption entry. If two offices adopted the same CE,
use one entry: put the earliest date in `adoption_date` and describe both in `notes`.

## Changing or ending an adoption

- **The original agency changed its text, but the adopting agency didn't re-adopt it.**
  Leave `adopted_text` alone. It records what was adopted.
- **The adopting agency changed its wording.** Update both `ce_core` and
  `adopted_text`, and set `adoption_scope` to `modified`.
- **The adoption ended.** Retire the core entry (`"status": "deprecated"`, plus a
  `status_note`) and add `effective_to` to the adoption entry. Keep both entries.

# Conditions

Conditions are the requirements and limits that come with a CE. They include
documentation requirements, acreage caps, and steps to follow before using the CE.
A CE can have any number of conditions, each its own entry in `exclusion_conditions`.

## Adding a condition to one CE

```json
{
  "source_exclusion_id": "6f1d2c3a-8b4e-4f7a-9c21-5d3e8a7b1c42",
  "condition_id": "condition-exa-trail-width",
  "condition_text": "Trail work may not widen the existing tread by more than 2 feet.",
  "requirement_type": "application_condition",
  "references": [
    {
      "citation": "EXA NEPA Procedures (2026)",
      "url": "https://www.example.gov/nepa",
      "locator": "Appendix A, A5(b)",
      "source_kind": "implementing_procedures",
      "role": "condition"
    }
  ]
}
```

Choose `requirement_type` from this list:

| Value | Use it for |
|---|---|
| `application_condition` | A limit on when the CE can be used, such as "under 5 acres" |
| `application_procedure` | A step to follow when using it, such as "consult the state historic preservation office" |
| `documentation_requirement` | What must be written down, such as "document in a decision memo" |
| `interpretive_guidance` | Agency guidance on how to read or apply the CE |

## Using the same condition for many CEs

When the same condition applies to several CEs, add **one entry per CE**, each with
the CE's own `source_exclusion_id` and the **same** `condition_id`:

```json
{ "source_exclusion_id": "6f1d2c3a-8b4e-4f7a-9c21-5d3e8a7b1c42", "condition_id": "condition-exa-documentation",
  "condition_text": "Document the use of this CE in the project file.",
  "requirement_type": "documentation_requirement" },
{ "source_exclusion_id": "a2b7e9d4-3c1f-4e8b-8d56-7f0a2c9e4b13", "condition_id": "condition-exa-documentation",
  "condition_text": "Document the use of this CE in the project file.",
  "requirement_type": "documentation_requirement" }
```

> **Shared entries must match exactly.** Entries that share a `condition_id` are treated as
> one condition. Everything except `source_exclusion_id` must be identical: the text,
> the type and the references. If you change the wording of a shared condition, change
> it in **every** entry with that `condition_id`. Otherwise the check fails with
> `condition_id "…" has a different definition elsewhere`. If the wording should differ for one CE, give that entry
> its own `condition_id`.

A CE can't list the same `condition_id` twice. That fails with
`"…" lists condition_id "…" twice`.

## Changing or removing a condition

- **To change the text,** edit `condition_text` in every entry with that `condition_id`.
- **To remove a condition from one CE,** delete that CE's entry. The other CEs keep
  theirs.
- **To remove it everywhere,** delete every entry with that `condition_id`.

# Extraordinary circumstances

Extraordinary circumstances are the situations that mean a CE can't be used without
more review, such as effects on endangered species or historic properties. They work
the same way as conditions, in the list `exclusion_extraordinary_circumstances`.

## Adding extraordinary circumstances

Most agencies have one list of extraordinary circumstances that applies to every CE.
Add one entry per circumstance **for each CE**, reusing the same
`extraordinary_circumstance_id` across CEs:

```json
{
  "source_exclusion_id": "6f1d2c3a-8b4e-4f7a-9c21-5d3e8a7b1c42",
  "extraordinary_circumstance_id": "ec-exa-species",
  "circumstance_text": "Adverse effects on species listed, or proposed to be listed, as threatened or endangered.",
  "references": [
    {
      "citation": "EXA NEPA Procedures (2026)",
      "url": "https://www.example.gov/nepa",
      "locator": "Section 4(c)(1)",
      "source_kind": "implementing_procedures",
      "role": "extraordinary_circumstance"
    }
  ]
}
```

With 8 circumstances and 100 CEs, that's 800 entries. That's normal. This kind of change
is usually made with a short script rather than by hand.

Entries appear on the site in the order they're listed in the file. To put an
introduction above the list, for example the paragraph that says how circumstances
are to be considered, make it the **first** entry for each CE and give it its own
ID.

## Changing or removing circumstances

The rules are the same as for conditions:

- Entries that share an `extraordinary_circumstance_id` must be identical apart from
  `source_exclusion_id`.
- To change the wording, change it in every entry with that ID.
- To stop a circumstance applying to one CE, delete that CE's entry.
- A CE that has no extraordinary circumstances review (some CEs established by statute,
  for example) simply has no entries. Explain why in its detail entry's `intro_text`.

# Other fields

## Dates and versions

The `published` block says how fresh the file is:

| Field | Meaning | When to change it |
|---|---|---|
| `last_updated` | When the CE content last changed | When you change CE text, conditions, circumstances or adoptions |
| `current_as_of` | The date through which the agency says the file is complete and correct | Each time someone confirms the file is up to date, even with no changes |
| `version` | The agency's own label, such as `2026-11` or `2026-02, as amended` | When the agency issues a new version of its procedures |

`effective_from` and `effective_to` on a CE or an adoption are optional. Use them
when a CE starts or stops on a known date. If both are given, the start can't be
after the end.

## References

References say where something comes from. They can go on the whole file, a CE, a
condition, a circumstance or an adoption. Only `citation` is required:

```json
{
  "citation": "EXA NEPA Procedures (2026)",
  "url": "https://www.example.gov/nepa",
  "locator": "Appendix A, A5",
  "document_version": "2026-02",
  "document_date": "2026-02-23",
  "source_kind": "implementing_procedures",
  "role": "basis"
}
```

- **`source_kind`** is one of `implementing_procedures`, `regulation`, `statute`,
  `adoption_notice`, `guidance` or `other`.
- **`role`** is one of the following:
  - `basis`: where the CE itself comes from. A CE established by Congress needs a
    `basis` reference with `source_kind` `statute`; see
    [Adding a CE established by Congress](#adding-a-ce-established-by-congress).
  - `condition`: the source of a condition
  - `extraordinary_circumstance`: the source of a circumstance
  - `adoption`: an adoption notice
  - `related`: other background

## Agency and catalog

- **`agency.abbreviation`** must match the abbreviation CE Explorer has registered for
  the agency. Don't change it. The check script can't verify this; CE Explorer
  rejects the file if it doesn't match.
- **`agency.name`** is the full name.
- **`agency.legal_reference`** is the agency's NEPA procedures, with both `citation`
  and `url`.
- **`catalog.scope`** is `agency`, `bureau` or `program`.
- **`catalog.is_complete_catalog`** is `true` only if the file lists every CE in that
  scope.

## Identity

`identity.status` records where a CE's ID came from:

| Value | Meaning |
|---|---|
| `ceq_issued` | CEQ issued the ID |
| `bootstrap` | The ID came from CE Explorer's original baseline data |
| `provisional` | A temporary ID for a CE that doesn't have an issued one yet |

When a CE moves from one status to another, `legacy_ids` keeps its earlier IDs. Never
remove entries from `legacy_ids`.

## Review

A CE can carry a `review` block recording whether it has been checked:

```json
"review": {
  "status": "reviewed",
  "reviewed_at": "2026-11-16T15:00:00Z",
  "reviewing_organization": "EXA NEPA Office"
}
```

When `status` is `reviewed`, `reviewed_at` and `reviewing_organization` are required.
For a CE that hasn't been checked yet, use `{ "status": "unreviewed" }`.

## Schema version

Leave `schema_version` as `"1.2"`. Struck-through word marks (`*_annotations`) only
work in version 1.2.

# Check your work

Check the file after every change. The check uses the schema and the cross-record
rules of the CE data standard in pic-standards. CE Explorer applies the same rules when
it reads an agency's file.

## One-time setup

You need [Node.js](https://nodejs.org/) 22 or later and Git. Get pic-standards and
install its tools:

```bash
git clone https://github.com/GSA-TTS/pic-standards.git
cd pic-standards
npm ci
```

## Running the check

From the `pic-standards` folder, run this with the path to your file:

```bash
npm run check:ce -- path/to/source.json
```

You can list several files; each gets its own result.

`OK` means the file passes. Otherwise each problem prints on its own `ERROR` line,
followed by `FAILED`.

The check runs in two passes. First it checks each field: names, types, dates, links
and allowed values. Only when those pass does it check how the entries fit together. So
after fixing one batch of errors, run it again: a second batch may appear.

When pic-standards is updated, run `git pull` and `npm ci` in its folder to get the
latest rules.

## Common errors

Field errors start with the location of the problem, such as
`/adopted_categorical_exclusions/0` (the first adoption entry; counting starts at 0).
Errors about how entries fit together name the list and the entry, such as
`exclusion_conditions[2]` (the third condition).

| The message says… | What it means | How to fix it |
|---|---|---|
| `the file is not valid JSON` | The file can't be read as JSON | Look for a missing or extra comma, or a missing quote or bracket, near the position given |
| `must have required property '…'` | A required field is missing | Add it. Check the spelling of the field name too. |
| `must NOT have additional properties` | A field name isn't in the standard, usually a typo | Fix the name, or remove the field |
| `must match format "date"` | A date isn't written `YYYY-MM-DD` | Rewrite it, for example `2026-11-16` |
| `must match pattern "^https://"` | A link doesn't start with `https://` | Use the `https://` address |
| `must be equal to one of the allowed values` | A value isn't in the allowed list | Use one of the values listed in this guide |
| `must match "then" schema` | Always comes with another message about a conditional rule: a 1.2 file without `catalog`, a `partial` adoption without `adopted_from_locator`, or a `reviewed` CE without its date and organization | Fix the error it accompanies |
| `duplicate source_exclusion_id` | Two CEs have the same ID | Give the newer CE a new ID |
| `no core exclusion "…"` | An entry points to a CE ID that doesn't exist | Fix the ID, or add the missing CE |
| `more than one detail for "…"` | A CE has two detail entries | Merge them into one |
| `is adopted but has no adoption record` or `is not marked adopted` | A CE is marked `adopted: true` with no adoption entry, or the reverse | Add the missing adoption entry, or fix the `adopted` flag |
| `more than one adoption record` | A CE has two adoption entries | Merge them into one |
| `has a different definition elsewhere` | Entries sharing a condition or circumstance ID don't match | Make them identical, or give the different one its own ID |
| `lists condition_id "…" twice` (or `extraordinary_circumstance_id`) | A CE lists the same condition or circumstance twice | Delete one of the two entries |
| `deletion marks must be ordered, nonoverlapping, in bounds and match the text` | A struck-through word mark no longer matches the text | See the note in [Changing a CE's text](#changing-a-ces-text-or-citation) |
| `effective_from is after effective_to` | The dates are the wrong way round | Fix the dates |

## Before you hand off a file

- [ ] The check prints `OK`.
- [ ] No existing `source_exclusion_id` changed.
- [ ] Every new CE has a detail entry, and has `"identity": { "status": "provisional" }`
      unless CEQ issued its ID.
- [ ] Every CE established by Congress has a reference with `"source_kind": "statute"`
      and `"role": "basis"`.
- [ ] Every adopted CE has `"adopted": true` **and** an adoption entry with the original
      CE's ID.
- [ ] Shared conditions and circumstances were changed in every entry.
- [ ] `published.last_updated` and `current_as_of` are up to date.
- [ ] Retired CEs are marked `deprecated` with a `status_note`, not deleted.
