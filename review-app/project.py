"""Read-only bridge to the real production validators and card projection."""
import hashlib
import json
import sys
from copy import deepcopy
from pathlib import Path

upstream = Path(sys.argv[1]).resolve()
abbreviation = sys.argv[2] if len(sys.argv) > 2 else 'DOE'
sys.path.insert(0, str(upstream / 'harvester/src'))
from ce_harvester.validator import validate_source
from ce_harvester.aggregate import SourceInput, SourceProvenance, assemble, validate_aggregate
from ce_harvester.overlay import load_overlay
from ce_harvester.cards import derive_cards

doc = json.load(sys.stdin)
body = json.dumps(doc).encode()
validation = validate_source(body, expected_abbreviation=abbreviation)
errors = [{'path': item.location, 'message': item.message, 'code': item.code} for item in validation.errors]
if errors:
    print(json.dumps({'ok': False, 'errors': errors}))
    sys.exit(0)

provenance = SourceProvenance(
    abbreviation, doc['agency'].get('name', abbreviation),
    'https://example.invalid/local-review.json', '1970-01-01T00:00:00Z',
    hashlib.sha256(body).hexdigest(), doc['schema_version'], authoritative=False,
)
overlay = load_overlay(abbreviation, overlay_dir=upstream / 'harvester/overlay')
assembled = assemble([SourceInput(provenance, body, overlay)], generated_at='1970-01-01T00:00:00Z')
if assembled.excluded:
    print(json.dumps({'ok': False, 'errors': [{'path': '', 'message': f'Source assembly rejected {abbreviation}'}]}))
    sys.exit(0)
errors = validate_aggregate(assembled.feed)
if errors:
    print(json.dumps({'ok': False, 'errors': [{'path': '', 'message': msg} for msg in errors]}))
    sys.exit(0)

# Retired records are reviewable, although the public site omits their pages.
# Temporarily include them in the projection only; neither source nor export changes.
preview_feed = deepcopy(assembled.feed)
statuses = {row['source_exclusion_id']: row.get('status', 'active') for row in doc['categorical_exclusions']['core_exclusions']}
for row in preview_feed['categorical_exclusions']['core_exclusions']:
    row['status'] = 'active'
cards = derive_cards(preview_feed)
for card in cards:
    card['status'] = statuses[card['source_exclusion_id']]
print(json.dumps({'ok': True, 'cards': cards, 'errors': [], 'warnings': [{'path': w.location, 'message': w.message} for w in validation.warnings]}))
