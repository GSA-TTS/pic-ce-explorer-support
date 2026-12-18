# CE content review app

A small web app for reviewing and editing an agency's categorical exclusion
(CE) file. It shows each CE the way [CE Explorer](https://ce.permitting.innovation.gov)
displays it, lets reviewers edit the text and leave comments, and exports a
valid file in the CE catalog format.

Each agency in `agencies.json` gets its own address (`/doe/`, `/dhs/`) and its
own saved review. When hosted, everyone signs in on one page and the username
decides which agency opens. The app never changes the file it started from;
reviewers export their edited copy.

## Run it on your computer

You need Node 22 or newer and Python 3.12 or newer.

```sh
cd review-app
npm ci
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
npm start
```

Open http://127.0.0.1:4317 and choose an agency. The app listens only on your
own computer and asks for no password. Reviews are saved under
`review-app/.local/`.

The app checks every listed file before it starts. To start faster, serve only the agencies you need:

```sh
REVIEW_AGENCIES=doe,epa npm start
```

## What reviewers can do

- Read each CE as CE Explorer shows it, or switch to a view of every field.
- Edit text and links, and add missing titles, headings, conditions and
  extraordinary circumstances.
- Comment on any field, resolve comments and mark a CE as reviewed.
- Undo the latest edit.
- Export the edited CE JSON file. Every edit is checked against the CE catalog
  schema and CE Explorer's rules before it is saved, so the export is always
  valid. This file does not include comments. In a department's workspace,
  reviewers pick one component's file, every component's file in a ZIP, or the
  combined department file.
- Export the comments and edits: a record of the review, not a CE file.

Text shared by several CEs, such as a department's extraordinary
circumstances, is edited once for all of them after the reviewer confirms.

## Add or change an agency

Add an entry to `agencies.json`:

| Field | Meaning |
|---|---|
| `code` | The address segment, lowercase, such as `epa` |
| `abbreviation` | The agency abbreviation; the file must declare the same one |
| `name`, `heading` | Shown on the pages |
| `source.file` | Path to the file, from the repository root |
| `workspace` | Name of the saved review when hosted. Never reuse one |

Most agencies point at their file in [`../ce-data/agencies/`](../ce-data).
A department with several bureaus is reviewed as one combined file kept in
`agencies/`, so the department sees its whole catalog in one place. A bureau
that reviews on its own gets its own entry pointing at its file in
`../ce-data/agencies/`, as the Economic Development Administration
(`/doc-eda/`), the Food and Drug Administration (`/hhs-fda/`), the
Indian Health Service (`/hhs-ihs/`), the National Institutes of Health
(`/hhs-nih/`) and the Federal Aviation Administration (`/dot-faa/`) do. It then signs in separately and sees only its
own CEs. Its saved review is
separate from the department's, so an edit in one does not appear in the other.

Check the files at any time:

```sh
.venv/bin/python validate-data.py
```

## Host it on cloud.gov

The app runs on cloud.gov with the Python and Node.js buildpacks and a
PostgreSQL service for saved reviews.

1. Create a database service and name it in `manifest.yml` (`services` and
   `REVIEW_DB_SERVICE`).
2. Change the app name, route and `REVIEW_PUBLIC_ORIGIN` in `manifest.yml` to
   your own.
3. Build the folder to push and push it without starting:

   ```sh
   npm run package
   cf push -f manifest.yml -p <folder printed by the command above> --no-start
   ```

4. Set a password of at least 20 characters for each agency you want served,
   then start the app. An agency without a password is not served.

   ```sh
   cf set-env ce-content-review REVIEW_PASSWORD_EPA '<password>'
   cf start ce-content-review
   ```

   The username defaults to the agency's code; set `REVIEW_USERNAME_<ABBREVIATION>`
   to change it.

The health check is `/healthz`. When hosted, the app refuses to start without
an HTTPS origin and at least one agency password.

### Letting reviewers look up their sign-in

The sign-in page links to `/access`. A reviewer enters a work email address
there; if it is on file, the page shows the username and password of that
agency's workspace. An address on file for two agencies sees both.

The addresses are kept in the app's database, not in this repository. Keep your
list in a file with one agency per line (code or abbreviation), followed by its
addresses:

```
DOI, first@agency.gov; second@agency.gov
HHS-FDA, third@agency.gov
```

Send the file to the running app to add its lines. Lines already on file are
skipped, so you can add to the same file and send it again. Nothing changes if
any line cannot be read. No restart is needed.

```sh
cf ssh ce-content-review -c 'cd app && PATH=$HOME/deps/1/node/bin:$PATH node access-emails.cjs add' < emails.csv
```

Use `remove` in place of `add` to take addresses off, and `list` (with no
file) to print what is on file.

Anyone who enters an address on file sees that agency's sign-in, so use this
only where the workspaces hold nothing sensitive.

## Settings

| Variable | Default | Purpose |
|---|---|---|
| `REVIEW_PORT` or `PORT` | `4317` | Port to listen on |
| `REVIEW_AGENCIES` | all | Comma-separated codes of the agencies to serve |
| `REVIEW_DATA_DIR` | `.local` | Where local reviews are saved |
| `REVIEW_PYTHON` | `.venv/bin/python`, else `python3` | Python used to check files |
| `REVIEW_SOURCE_ROOT` | `..` | Folder that `source.file` paths start from |
| `REVIEW_HOSTED` | unset | `true` turns on sign-in and the database |
| `REVIEW_PUBLIC_ORIGIN` | unset | The app's HTTPS address when hosted |
| `REVIEW_DB_SERVICE`, `REVIEW_DB_CA_FILE` | unset | Database service name and CA bundle when hosted |
| `REVIEW_USERNAME_<ABBREVIATION>`, `REVIEW_PASSWORD_<ABBREVIATION>` | code, unset | Each agency's sign-in when hosted. Usernames must differ, because the username decides which agency opens |

## What's in `ce-explorer/`

The page template, stylesheet and file checks are copied from CE Explorer so
that a reviewer sees exactly what the public site would show. `ce-explorer/VERSION`
records the CE Explorer commit they were copied from. They are in the public
domain (`ce-explorer/LICENSE.md`).

The file checks accept CE file format 1.3 and agency tags. Tags pass the checks
and reach the preview cards, but the page template doesn't show them until CE
Explorer's site does.

## Tests

```sh
npm test
```
