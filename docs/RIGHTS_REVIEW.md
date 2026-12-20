# Public Preview Rights Review

Release: `v0.1.0-preview`

Reviewer: Alexander Morton

Approval date: 2026-09-15

Batch 4 supplemental approval: 2026-12-05, Alexander Morton. Scope: Prompts and schemas, Tests and fixtures, and Public documentation at source revision `847c355a3ecc9eb6061cfe010794f708d13ca8a0`. The three digests below reflect this approval; other artifact approvals are unchanged.

Batch 5 supplemental approval: 2026-12-06, Alexander Morton. Scope: Prompts and schemas, Tests and fixtures, and Public documentation at source revision `5a60b4f212e33f78ce81c153249ae39704b57924`. The three digests below reflect this approval; other artifact approvals are unchanged.
Batches 6–8 supplemental approval: 2026-12-06, Alexander Morton. Scope: Application and UI text, Prompts and schemas, Tests and fixtures, and Public documentation at source revision `2f90647af209f693f2875eae7c3888489d01189b`. The corresponding digests below reflect this approval.

Integration & documentation sync supplemental approval: 2026-12-20, Alexander Morton. Scope: Application and UI text, Prompts and schemas, Tests and fixtures, Fictional example, and Public documentation at source revision `db2d38ea27d56e4cfcbadaa99466a62e73d95c79`. The digests below reflect this approval; Runtime template and Screenshots are unchanged.

Approved rules baseline: original material or the official SRD 5.2.1 at <https://www.dndbeyond.com/srd>, under CC BY 4.0.

Prohibited source boundary: non-SRD rulebooks, non-SRD D&D Beyond pages, commercial supplements, third-party reports, private conversations, client submissions, and model output without verified provenance. Uncertain material is replaced with original generic material or excluded. This record intentionally contains no private conversation, client, or machine-path evidence.

| Artifact class | Public paths | Source basis | Prohibited-source check and disposition | SHA-256 |
| --- | --- | --- | --- | --- |
| Application and UI text | `src/**` | Original product interface; ordinary rules terms checked against SRD 5.2.1 | No non-SRD expressive passage retained; `retain-SRD-with-attribution` | `8cf466ac00c961551381e48e790eb7481abf145259f9d307be0791ecd99b3833` |
| Prompts and schemas | `server/constants/prompts.ts`, `server/types.ts`, provider/handler code | Original structured instructions plus SRD-compatible terminology | Private planning/report language excluded; uncertain phrasing replaced; `retain-SRD-with-attribution` | `f7375f67f18c33d144c46361ece76ec128ee84689652354456de0c1ec254ff16` |
| Tests and fixtures | `src/**/*.test.*`, `server/**/*.test.ts` | Original synthetic fixtures and behavioral tests | Names and scenarios checked as fictional; no client fixture retained; `retain-original` | `bbe93563c93fdefc909893017cab385bd7736dce7ead8852106b13144c9654fb` |
| Runtime template | `Base/template.html` | Original export layout and styling | Only the runtime template retained from `Base/`; `retain-original` | `2afb51e86eb04690944255c407cb2205e1bb5dcf8471da361538dbc87763ee32` |
| Fictional example | `examples/fictional-encounter/**` | Original fictional setting, actors, and encounter text | No client or model-derived material; `retain-original` | `07c7893a9d77b74ba0e63e4b5f4624d483f85a4ad1f1e73acb8e8177b42656be` |
| Screenshots | `docs/assets/briefing-intake.png`, `docs/assets/encounter-builder.png`, `docs/assets/gm-advisor.png` | Captured from the sanitized local preview using fictional synthetic/empty state | Reviewed for paths, secrets, submissions, and third-party expressive content; `retain-original` | `8ba5b7deb4ef01cf9212225b1556d20ff2bb95c421cff0b208ac4b534fc614ff` |
| Public documentation | `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE.md`, `NOTICE.md`, `docs/*.md` | Original documentation; official two-sentence SRD attribution in `NOTICE.md` | Private plans/reports excluded; `retain-SRD-with-attribution` | `bc3c11fdc166c623f3c9fddbbb2598532311117ec57b944b5faab5094a3f7402` |

The two sentences in `NOTICE.md` reproduce Wizards’ recommended SRD attribution and link structure. CC BY 4.0 governs retained SRD material; the Encounter Factory evaluation terms do not restrict that material.

## Final assertion

Alexander Morton confirms that “The Bell Beneath Ashfall” briefing and encounter are fictional and original, contain no client material, and are distributed under the same Encounter Factory source-available evaluation terms as the other original portions of this preview.
