---
title: Hosting your CE file for the CE Explorer harvester
---

# Hosting your CE file for the CE Explorer harvester

CE Explorer collects each agency's categorical exclusion (CE) file with an
automated program called the **harvester**. The harvester downloads your file
from your website once a week. This guide lists what your web team needs to set
up so that download works. The file itself must follow the CE data standard; see
the [guide to updating CE data files](ce-data-file-update-guide.md).

**Checked against:** CE Explorer's harvester as of November 2026. The limits below
are the harvester's, not the data standard's, and may change; the CE Explorer team
updates this guide when they do.

Most problems come from security tools that block programs that aren't web
browsers. If the file opens in your browser but the harvester can't download
it, start with [Let the harvester through](#let-the-harvester-through).

## What the harvester needs

| Requirement | Why |
|---|---|
| **A public `https://` address** | The harvester only uses HTTPS and won't send a password, token or cookie. |
| **A valid TLS certificate, TLS 1.2 or newer** | Certificate errors stop the download. |
| **A `200 OK` response with the file itself** | Any other status (`403`, `404`, `500`) counts as a failed download. A web page saying "not found" or "access denied" also fails. |
| **Redirects only within the same host** | A redirect from `www.agency.gov/a` to `www.agency.gov/b` is fine. A redirect to another host, even `agency.gov` without `www` or a CDN or cloud-storage host, is refused. At most 5 redirects. |
| **A response within 30 seconds** | Slower responses count as failed. |
| **A file under 50 MB** | Larger files are refused. CE files are usually 1–3 MB. |
| **UTF-8 JSON without a byte-order mark (BOM)** | A BOM at the start makes the file unreadable. Most tools save without one; check if the file was saved from Windows Notepad or Excel. |

We recommend serving the file as `Content-Type: application/json`. The
harvester doesn't require it, but it helps browsers and other tools.

## Use one permanent address

Publish each new version **at the same address, replacing the old file.** The
harvester only knows the address we register for your agency. A new address,
such as a file name with a date in it, means we have to change our
configuration before the update is picked up.

## Let the harvester through

Many agency sites sit behind a CDN or web application firewall (for example
Akamai, Cloudflare or AWS WAF) that blocks programs it doesn't recognize. If
yours does, add an allow rule for the harvester.

**Match on the User-Agent.** Every request from the harvester sends a
User-Agent that starts with `ce-explorer-harvester/`, for example:

```
ce-explorer-harvester/0.0.0 (+mailto:ce-explorer@gsa.gov) python-requests/2.33.0
```

Match on the `ce-explorer-harvester/` prefix only. The version numbers change
over time.

**Don't rely on IP addresses.** The harvester runs on GitHub Actions hosted
machines, whose IP addresses change from run to run. An IP allowlist will block
it sooner or later.

**Limit the rule to your CE file** if you like. The harvester only ever
requests the address registered for your agency, plus any same-host redirect
from it. It doesn't crawl your site.

**What to expect:** one request per scheduled run (currently weekly, Mondays at
06:00 UTC), plus an occasional manual run by the CE Explorer team.

## Test it

Run this from any computer, using your file's address. It sends the same
User-Agent as the harvester and prints the status code:

```
curl -s -o /dev/null -w '%{http_code}\n' -A 'ce-explorer-harvester/0.0.0 (+mailto:ce-explorer@gsa.gov) python-requests/2.33.0' https://www.agency.gov/path/to/ce-source.json
```

- **`200`**: the harvester can reach the file.
- **`403`**: a security tool is blocking it. See
  [Let the harvester through](#let-the-harvester-through).
- **`404`**: nothing is at that address. Check the address and that the file is
  published.
- **`301` or `302`**: the address redirects. This is fine if it stays on the
  same host. To see where it goes, run the command again with `-L -w '%{url_effective}\n'`.

A security tool may treat your computer differently from GitHub's machines. A
`200` from your desk is a strong sign, but the first scheduled harvest is the
real test. We'll tell you if it fails.

## If a download fails

Nothing is lost. CE Explorer keeps showing the last version of your CEs it
accepted, and the CE Explorer team gets an alert. We'll contact you with the
status code and the time of the failed request so your web team can find it in
their logs.

## Before you tell us the file is ready

- [ ] The file is at its permanent `https://` address.
- [ ] The test command above prints `200`.
- [ ] Any CDN or firewall rule matches the `ce-explorer-harvester/` User-Agent, not IP addresses.
- [ ] Any redirect stays on the same host.
- [ ] The file is UTF-8 JSON without a BOM, under 50 MB.

Send the address to **ce-explorer@gsa.gov**.
