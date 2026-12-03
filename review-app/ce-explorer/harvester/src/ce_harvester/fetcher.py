"""Fetcher — retrieve an agency-hosted CE file safely.

Enforces the fetch security posture:

* HTTPS only; TLS certificate validation is always on.
* Redirects are followed manually and refused if they leave the source host —
  the registry host is the allowlist.
* A bounded timeout and a capped response size guard against hung/hostile
  endpoints.
* Every request names the application in its User-Agent, so agency web teams
  can recognize the harvester and allow it through bot protection.

The fetcher does not validate CE content (that is validation's job); it returns
the raw bytes plus provenance for the snapshot store.
"""

import ssl
from dataclasses import dataclass
from datetime import UTC, datetime
from urllib.parse import urlsplit

import requests
from requests.adapters import HTTPAdapter
from urllib3.poolmanager import PoolManager

from ce_harvester import __version__
from ce_harvester.registry import AgencySource

DEFAULT_TIMEOUT = 30  # seconds
DEFAULT_MAX_BYTES = 50 * 1024 * 1024  # 50 MiB
MAX_REDIRECTS = 5
# Sent on every request. It leads with the "ce-explorer-harvester/" product
# token, so agency web teams can see who is calling. USDA's Akamai rule allows
# any User-Agent containing "HarvesterBot" and refuses the product token alone.
# The trailing python-requests token keeps any rule that already matches the
# library's default User-Agent.
USER_AGENT = (
    f"ce-explorer-harvester/{__version__} (+mailto:ce-explorer@gsa.gov) "
    f"HarvesterBot {requests.utils.default_user_agent()}"
)


class FetchError(RuntimeError):
    """Raised when a source cannot be fetched safely.

    Callers catch this per source, log it, and move on — a single bad source
    never aborts the run.
    """


@dataclass(frozen=True)
class FetchResult:
    """A successfully fetched payload plus provenance for the snapshot store."""

    abbreviation: str
    source_url: str
    final_url: str
    fetched_at: str  # ISO 8601 UTC
    status_code: int
    body: bytes


class _TLSAdapter(HTTPAdapter):
    """Pin the minimum TLS version to 1.2."""

    def init_poolmanager(self, connections, maxsize, block=False, **kwargs):
        ctx = ssl.create_default_context()
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        # Certificate + hostname verification stay at their secure defaults.
        self.poolmanager = PoolManager(
            num_pools=connections,
            maxsize=maxsize,
            block=block,
            ssl_context=ctx,
            **kwargs,
        )


def _build_session() -> requests.Session:
    session = requests.Session()
    session.mount("https://", _TLSAdapter())
    return session


def _read_capped(response: requests.Response, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    for chunk in response.iter_content(chunk_size=65536):
        total += len(chunk)
        if total > max_bytes:
            raise FetchError(f"response exceeded max size of {max_bytes} bytes")
        chunks.append(chunk)
    return b"".join(chunks)


def fetch_source(
    source: AgencySource,
    *,
    session: requests.Session | None = None,
    timeout: int = DEFAULT_TIMEOUT,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> FetchResult:
    """Fetch one agency source, enforcing TLS + same-host redirects.

    Raises :class:`FetchError` on any transport failure, non-2xx status, HTTP
    (non-HTTPS) URL, off-host redirect, redirect loop, or oversized body.
    """
    if urlsplit(source.source_url).scheme != "https":
        raise FetchError(f"{source.abbreviation}: refusing non-HTTPS URL {source.source_url!r}")

    allowed_host = source.host
    owns_session = session is None
    session = session or _build_session()

    try:
        url = source.source_url
        for _ in range(MAX_REDIRECTS + 1):
            response = session.get(
                url,
                headers={"User-Agent": USER_AGENT},
                timeout=timeout,
                allow_redirects=False,
                stream=True,
            )

            if response.is_redirect or response.is_permanent_redirect:
                location = response.headers.get("Location")
                if not location:
                    raise FetchError(f"{source.abbreviation}: redirect without a Location header")
                redirect = requests.compat.urljoin(url, location)
                target_host = urlsplit(redirect).hostname
                if urlsplit(redirect).scheme != "https":
                    raise FetchError(
                        f"{source.abbreviation}: refusing redirect to non-HTTPS {redirect!r}"
                    )
                if target_host != allowed_host:
                    raise FetchError(
                        f"{source.abbreviation}: refusing off-allowlist redirect "
                        f"to host {target_host!r} (allowed: {allowed_host!r})"
                    )
                response.close()
                url = redirect
                continue

            if not response.ok:
                raise FetchError(f"{source.abbreviation}: HTTP {response.status_code} from {url}")

            body = _read_capped(response, max_bytes)
            return FetchResult(
                abbreviation=source.abbreviation,
                source_url=source.source_url,
                final_url=url,
                fetched_at=datetime.now(UTC).isoformat(),
                status_code=response.status_code,
                body=body,
            )

        raise FetchError(f"{source.abbreviation}: too many redirects (>{MAX_REDIRECTS})")
    except requests.RequestException as exc:
        raise FetchError(f"{source.abbreviation}: fetch failed: {exc}") from exc
    finally:
        if owns_session:
            session.close()
