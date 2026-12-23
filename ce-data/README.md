# Categorical exclusion data

Machine-readable lists of the categorical exclusions (CEs) that federal agencies use under the National Environmental Policy Act, one file per agency, in the CE catalog format of the Permitting Innovation Center (PIC) data standard.

- **88 agency files**, 2,662 CEs
- **421 adopted CEs**: CEs an agency adopted from another agency under NEPA section 109 (42 U.S.C. 4336c). Each one links to the CE it was adopted from.
- **29 CEs established by statute**: CEs that Congress wrote into law. Each has a `basis` reference whose `source_kind` is `statute`.

## Status of these files

Only the Department of Energy file is published by the agency itself. Every other file is a draft prepared by PIC from the agency's published NEPA procedures, the Code of Federal Regulations, the Federal Register and the U.S. Code. **A draft has not been confirmed by the agency and is not an official statement of its CEs.** Check the agency's own procedures before relying on one. `index.json` gives each file's status and the date it was current.

## Layout

| Path | What it is |
|---|---|
| `agencies/<ABBREVIATION>/source.json` | One agency's CE file |
| `agencies/<ABBREVIATION>/draft-source.json` | A file for CEs an agency has adopted that are not in effect yet. `source.json` stays the agency's current file until they are. Only the FCC has one, for 47 CFR 1.1306 as revised at 91 FR 74024 (Nov. 17, 2026) |
| `index.json` | Every file with its agency, group, counts, date and status |
| `standard/` | The CE catalog standard, its JSON Schema, example files (one untagged, one with tags) and the guides for agencies |

## The standard

The files follow the CE catalog standard in `standard/`. The source of truth for the standard, the schema and the guides is the PIC standards repository, [GSA-TTS/pic-standards](https://github.com/GSA-TTS/pic-standards). The copies here are for convenience; if they differ, pic-standards governs.

- [`standard/nepa_ce_catalog_standard.md`](standard/nepa_ce_catalog_standard.md): the standard
- [`standard/categorical-exclusions.schema.json`](standard/categorical-exclusions.schema.json): the JSON Schema each file is checked against
- [`standard/guides/ce-data-file-update-guide.md`](standard/guides/ce-data-file-update-guide.md): how an agency updates its file
- [`standard/guides/ce-file-hosting-guide.md`](standard/guides/ce-file-hosting-guide.md): how an agency hosts its file so CE Explorer can collect it

## Agencies

| Group | Agency | File | CEs | Adopted | By statute | Current as of |
|---|---|---|---:|---:|---:|---|
| Advisory Council on Historic Preservation | Advisory Council on Historic Preservation | [`ACHP`](agencies/ACHP/source.json) | 1 | 1 |  | 2026-12-01 |
| Armed Forces Retirement Home | Armed Forces Retirement Home | [`AFRH`](agencies/AFRH/source.json) | 19 |  |  | 2026-12-01 |
| Central Intelligence Agency | Central Intelligence Agency | [`CIA`](agencies/CIA/source.json) | 7 |  |  | 2026-12-22 |
| Consumer Product Safety Commission | U.S. Consumer Product Safety Commission | [`CPSC`](agencies/CPSC/source.json) | 7 |  |  | 2026-12-01 |
| Denali Commission | Denali Commission | [`DC`](agencies/DC/source.json) | 20 | 5 |  | 2026-12-16 |
| Department of Agriculture | U.S. Department of Agriculture | [`USDA`](agencies/USDA/source.json) | 182 | 85 | 10 | 2026-11-05 |
| Department of Commerce | U.S. Department of Commerce | [`DOC`](agencies/DOC/source.json) | 11 |  |  | 2026-12-01 |
| Department of Commerce | Economic Development Administration | [`DOC-EDA`](agencies/DOC-EDA/source.json) | 12 |  |  | 2026-12-18 |
| Department of Commerce | First Responder Network Authority | [`DOC-FIRSTNET`](agencies/DOC-FIRSTNET/source.json) | 19 |  |  | 2026-12-01 |
| Department of Commerce | National Institute of Standards and Technology | [`DOC-NIST`](agencies/DOC-NIST/source.json) | 42 | 11 | 13 | 2026-12-01 |
| Department of Commerce | National Oceanic and Atmospheric Administration | [`DOC-NOAA`](agencies/DOC-NOAA/source.json) | 52 |  |  | 2026-12-01 |
| Department of Commerce | National Telecommunications and Information Administration | [`DOC-NTIA`](agencies/DOC-NTIA/source.json) | 36 | 6 |  | 2026-12-01 |
| Department of Energy | U.S. Department of Energy | [`DOE`](agencies/DOE/source.json) | 132 | 10 |  | 2026-10-26 |
| Department of Health and Human Services | U.S. Department of Health and Human Services | [`HHS`](agencies/HHS/source.json) | 14 |  |  | 2026-12-01 |
| Department of Health and Human Services | Centers for Disease Control and Prevention | [`HHS-CDC`](agencies/HHS-CDC/source.json) | 18 |  |  | 2026-12-01 |
| Department of Health and Human Services | Food and Drug Administration | [`HHS-FDA`](agencies/HHS-FDA/source.json) | 62 |  |  | 2026-12-01 |
| Department of Health and Human Services | Indian Health Service | [`HHS-IHS`](agencies/HHS-IHS/source.json) | 10 |  |  | 2026-12-01 |
| Department of Health and Human Services | National Institutes of Health | [`HHS-NIH`](agencies/HHS-NIH/source.json) | 24 |  |  | 2026-12-01 |
| Department of Homeland Security | U.S. Department of Homeland Security | [`DHS`](agencies/DHS/source.json) | 153 | 86 |  | 2026-12-01 |
| Department of Homeland Security | U.S. Customs and Border Protection | [`DHS-CBP`](agencies/DHS-CBP/source.json) | 3 |  |  | 2026-12-01 |
| Department of Homeland Security | Federal Emergency Management Agency | [`DHS-FEMA`](agencies/DHS-FEMA/source.json) | 19 |  |  | 2026-12-01 |
| Department of Homeland Security | Federal Law Enforcement Training Centers | [`DHS-FLETC`](agencies/DHS-FLETC/source.json) | 3 |  |  | 2026-12-01 |
| Department of Homeland Security | Transportation Security Administration | [`DHS-TSA`](agencies/DHS-TSA/source.json) | 2 |  |  | 2026-12-01 |
| Department of Homeland Security | U.S. Coast Guard | [`DHS-USCG`](agencies/DHS-USCG/source.json) | 70 |  |  | 2026-12-01 |
| Department of Housing and Urban Development | U.S. Department of Housing and Urban Development | [`HUD`](agencies/HUD/source.json) | 36 |  |  | 2026-12-01 |
| Department of Housing and Urban Development | Department of Housing and Urban Development, responsible entities assuming HUD environmental responsibilities (24 CFR part 58) | [`HUD-HUDRE`](agencies/HUD-HUDRE/source.json) | 25 | 11 |  | 2026-12-01 |
| Department of Justice | U.S. Department of Justice | [`DOJ`](agencies/DOJ/source.json) | 1 | 1 |  | 2026-12-01 |
| Department of Justice | Federal Bureau of Prisons | [`DOJ-BOP`](agencies/DOJ-BOP/source.json) | 3 |  |  | 2026-12-01 |
| Department of Justice | Drug Enforcement Administration | [`DOJ-DEA`](agencies/DOJ-DEA/source.json) | 5 |  |  | 2026-12-01 |
| Department of Justice | Federal Bureau of Investigation | [`DOJ-FBI`](agencies/DOJ-FBI/source.json) | 27 |  |  | 2026-12-01 |
| Department of Justice | Office of Justice Programs (in 28 CFR part 61: Office of Justice Assistance, Research, and Statistics) | [`DOJ-OJARS`](agencies/DOJ-OJARS/source.json) | 2 |  |  | 2026-12-01 |
| Department of Justice | U.S. Marshals Service | [`DOJ-USMS`](agencies/DOJ-USMS/source.json) | 11 |  |  | 2026-12-01 |
| Department of Labor | U.S. Department of Labor | [`DOL`](agencies/DOL/source.json) | 20 |  |  | 2026-12-01 |
| Department of State | U.S. Department of State | [`DOS`](agencies/DOS/source.json) | 5 |  |  | 2026-12-01 |
| Department of Transportation | U.S. Department of Transportation | [`DOT`](agencies/DOT/source.json) | 20 | 1 |  | 2026-12-01 |
| Department of Transportation | Federal Aviation Administration | [`DOT-FAA`](agencies/DOT-FAA/source.json) | 95 | 1 | 4 | 2026-12-01 |
| Department of Transportation | Federal Highway Administration | [`DOT-FHWA`](agencies/DOT-FHWA/source.json) | 40 |  |  | 2026-12-01 |
| Department of Transportation | Federal Motor Carrier Safety Administration | [`DOT-FMCSA`](agencies/DOT-FMCSA/source.json) | 51 |  |  | 2026-12-01 |
| Department of Transportation | Federal Railroad Administration | [`DOT-FRA`](agencies/DOT-FRA/source.json) | 22 |  |  | 2026-12-01 |
| Department of Transportation | Federal Transit Administration | [`DOT-FTA`](agencies/DOT-FTA/source.json) | 23 |  |  | 2026-12-01 |
| Department of Transportation | Maritime Administration | [`DOT-MARAD`](agencies/DOT-MARAD/source.json) | 10 |  |  | 2026-12-01 |
| Department of Transportation | Pipeline and Hazardous Materials Safety Administration | [`DOT-PHMSA`](agencies/DOT-PHMSA/source.json) | 6 | 1 |  | 2026-12-01 |
| Department of Transportation | Great Lakes St. Lawrence Seaway Development Corporation | [`DOT-SLSDC`](agencies/DOT-SLSDC/source.json) | 14 | 1 |  | 2026-12-01 |
| Department of Veterans Affairs | U.S. Department of Veterans Affairs | [`VA`](agencies/VA/source.json) | 28 |  |  | 2026-12-01 |
| Department of War | U.S. Department of War (Department of Defense) | [`DOD`](agencies/DOD/source.json) | 35 | 34 | 1 | 2026-12-01 |
| Department of War | U.S. Army | [`DOD-DA`](agencies/DOD-DA/source.json) | 82 |  |  | 2026-12-01 |
| Department of War | U.S. Air Force | [`DOD-DAF`](agencies/DOD-DAF/source.json) | 38 |  |  | 2026-12-01 |
| Department of War | Defense Logistics Agency | [`DOD-DLA`](agencies/DOD-DLA/source.json) | 44 |  |  | 2026-12-01 |
| Department of War | U.S. Navy | [`DOD-DON`](agencies/DOD-DON/source.json) | 49 |  |  | 2026-12-01 |
| Department of War | Defense Threat Reduction Agency | [`DOD-DTRA`](agencies/DOD-DTRA/source.json) | 22 |  |  | 2026-12-01 |
| Department of War | Missile Defense Agency | [`DOD-MDA`](agencies/DOD-MDA/source.json) | 21 |  |  | 2026-12-01 |
| Department of War | U.S. Army Corps of Engineers | [`DOD-USACE`](agencies/DOD-USACE/source.json) | 24 |  | 1 | 2026-12-01 |
| Department of the Interior | U.S. Department of the Interior | [`DOI`](agencies/DOI/source.json) | 102 | 90 |  | 2026-11-04 |
| Department of the Interior | Bureau of Indian Affairs | [`DOI-BIA`](agencies/DOI-BIA/source.json) | 49 |  |  | 2026-11-04 |
| Department of the Interior | Bureau of Land Management | [`DOI-BLM`](agencies/DOI-BLM/source.json) | 87 |  |  | 2026-11-04 |
| Department of the Interior | Bureau of Ocean Energy Management and Bureau of Safety and Environmental Enforcement | [`DOI-BOEM`](agencies/DOI-BOEM/source.json) | 25 |  |  | 2026-11-04 |
| Department of the Interior | Bureau of Reclamation | [`DOI-BOR`](agencies/DOI-BOR/source.json) | 29 |  |  | 2026-11-04 |
| Department of the Interior | National Park Service | [`DOI-NPS`](agencies/DOI-NPS/source.json) | 64 |  |  | 2026-11-04 |
| Department of the Interior | Office of Native Hawaiian Relations | [`DOI-ONHR`](agencies/DOI-ONHR/source.json) | 1 |  |  | 2026-11-04 |
| Department of the Interior | Office of Surface Mining Reclamation and Enforcement | [`DOI-OSM`](agencies/DOI-OSM/source.json) | 37 |  |  | 2026-11-04 |
| Department of the Interior | U.S. Fish and Wildlife Service | [`DOI-USFWS`](agencies/DOI-USFWS/source.json) | 27 |  |  | 2026-11-04 |
| Department of the Interior | U.S. Geological Survey | [`DOI-USGS`](agencies/DOI-USGS/source.json) | 16 |  |  | 2026-11-04 |
| Department of the Treasury | U.S. Department of the Treasury | [`TREAS`](agencies/TREAS/source.json) | 35 |  |  | 2026-12-17 |
| Department of the Treasury | Community Development Financial Institutions Fund | [`TREAS-CDFI`](agencies/TREAS-CDFI/source.json) | 15 |  |  | 2026-12-17 |
| Environmental Protection Agency | U.S. Environmental Protection Agency | [`EPA`](agencies/EPA/source.json) | 22 | 7 |  | 2026-10-29 |
| Export-Import Bank of the United States | Export-Import Bank of the United States | [`EXIM`](agencies/EXIM/source.json) | 10 | 9 |  | 2026-12-01 |
| Federal Communications Commission | Federal Communications Commission | [`FCC`](agencies/FCC/source.json) | 2 |  |  | 2026-12-01 |
| Federal Energy Regulatory Commission | Federal Energy Regulatory Commission | [`FERC`](agencies/FERC/source.json) | 45 | 9 |  | 2026-12-01 |
| Federal Maritime Commission | Federal Maritime Commission | [`FMC`](agencies/FMC/source.json) | 30 |  |  | 2026-12-01 |
| General Services Administration | U.S. General Services Administration | [`GSA`](agencies/GSA/source.json) | 37 | 1 |  | 2026-12-01 |
| Gulf Coast Ecosystem Restoration Council | Gulf Coast Ecosystem Restoration Council | [`RESTORE`](agencies/RESTORE/source.json) | 2 |  |  | 2026-12-01 |
| International Boundary and Water Commission, U.S. Section | International Boundary and Water Commission, United States and Mexico, United States Section | [`IBWC`](agencies/IBWC/source.json) | 14 | 1 |  | 2026-12-01 |
| Marine Mammal Commission | Marine Mammal Commission | [`MMC`](agencies/MMC/source.json) | 2 |  |  | 2026-12-01 |
| National Aeronautics and Space Administration | National Aeronautics and Space Administration | [`NASA`](agencies/NASA/source.json) | 50 | 20 |  | 2026-12-01 |
| National Capital Planning Commission | National Capital Planning Commission | [`NCPC`](agencies/NCPC/source.json) | 13 |  |  | 2026-12-01 |
| National Endowment for the Humanities | National Endowment for the Humanities | [`NEH`](agencies/NEH/source.json) | 11 |  |  | 2026-12-01 |
| National Indian Gaming Commission | National Indian Gaming Commission | [`NIGC`](agencies/NIGC/source.json) | 11 |  |  | 2026-12-01 |
| National Science Foundation | U.S. National Science Foundation | [`NSF`](agencies/NSF/source.json) | 1 |  |  | 2026-12-01 |
| Northern Border Regional Commission | Northern Border Regional Commission | [`NBRC`](agencies/NBRC/source.json) | 35 | 27 |  | 2026-12-01 |
| Nuclear Regulatory Commission | U.S. Nuclear Regulatory Commission | [`NRC`](agencies/NRC/source.json) | 27 |  |  | 2026-12-01 |
| Presidio Trust | Presidio Trust | [`PRESIDIO`](agencies/PRESIDIO/source.json) | 37 |  |  | 2026-12-01 |
| Small Business Administration | U.S. Small Business Administration | [`SBA`](agencies/SBA/source.json) | 14 |  |  | 2026-12-01 |
| Surface Transportation Board | Surface Transportation Board | [`STB`](agencies/STB/source.json) | 6 |  |  | 2026-12-01 |
| Tennessee Valley Authority | Tennessee Valley Authority | [`TVA`](agencies/TVA/source.json) | 52 | 3 |  | 2026-12-01 |
| U.S. AbilityOne Commission | Committee for Purchase From People Who Are Blind or Severely Disabled (U.S. AbilityOne Commission) | [`ABILITYONE`](agencies/ABILITYONE/source.json) | 1 |  |  | 2026-12-01 |
| U.S. Agency for International Development | U.S. Agency for International Development | [`USAID`](agencies/USAID/source.json) | 15 |  |  | 2026-12-01 |
| U.S. Postal Service | United States Postal Service | [`USPS`](agencies/USPS/source.json) | 31 |  |  | 2026-12-01 |
| Utah Reclamation Mitigation and Conservation Commission | Utah Reclamation Mitigation and Conservation Commission | [`URMCC`](agencies/URMCC/source.json) | 30 |  |  | 2026-12-01 |
