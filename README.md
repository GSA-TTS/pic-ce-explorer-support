# CE Explorer support

Data and tools that support [CE Explorer](https://ce.permitting.innovation.gov), the public catalog of categorical exclusions (CEs) under the National Environmental Policy Act.

- [`ce-data/`](ce-data): machine-readable CE files for federal agencies, one per agency, with the CE catalog standard and the guides for agencies.
- [`review-app/`](review-app): the web app agencies use to review and edit their files. Anyone can run their own copy.

The source of truth for the CE catalog standard, its schema and its guides is the Permitting Innovation Center standards repository, [GSA-TTS/pic-standards](https://github.com/GSA-TTS/pic-standards). The copies in `ce-data/standard/` are for convenience.

Most agency files here are drafts that the agency has not confirmed. See [`ce-data/README.md`](ce-data/README.md) for each file's status.
