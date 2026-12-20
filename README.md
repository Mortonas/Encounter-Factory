# Encounter Factory

I'm Alexander Morton, and I built Encounter Factory to turn a tabletop game master's briefing into a mechanically grounded, play-ready encounter package. The game master is the person who runs the game and presents its challenges to the players. Encounter Builder creates the full encounter and export package, while GM Advisor gives the game master a faster tactical review before play.

I didn't want to make another chatbot with a form around it. Code calculates difficulty, pacing, durability, action budgets, and audit inventories. AI handles bounded creative work, and every stage has schemas, validation, retries, checkpoints, and visible job state.

## From a messy idea to structured data

The intake is intentionally detailed. It captures the party, allies, requested enemies, tactical constraints, encounter shape, optional battlefield notes, and the GM's unfiltered intent before generation begins. That gives the system enough structured evidence to calculate targets instead of guessing from a short prompt.

Terrain suggestions default **off** for new Encounter Builder briefs. Base encounter math, enemy phases, and round-by-round combat flow do not depend on invented terrain. Game masters can enter existing map facts or constraints in battlefield notes, and can opt in to separate terrain suggestions when they want extra ideas rendered in a standalone GM setup appendix.

![Encounter intake populated with fictional mock data](docs/assets/briefing-intake.png)

*A fictional portfolio example captured from the preview interface (no client data or real contact information is shown). Newer intake controls, including optional terrain preferences and battlefield notes, have been added since this screenshot was taken.*

## The encounter math is the point

The MathEngine is a deterministic rule pipeline, not a model prompt. It turns the briefing into an auditable set of constraints that the creative stages must follow.

### One of the formulas I use

My survival-window calculation estimates how much combined enemy durability a scenario needs to remain active for the intended number of rounds:

```text
Target Durability Budget = round(
  (First-Round Burst Damage
   + Repeatable Damage per Round × (Intended Rounds − 1))
  × 0.65 expected hit rate
)
```

The first round is modeled separately because players often spend their strongest limited abilities immediately. Later rounds use the amount of damage they can repeat without those limited resources. The `0.65` factor represents an expected 65% chance that an attack succeeds. I compare this result with a pacing-scaled pressure floor (scaled by requested duration so short skirmishes and longer climaxes are not forced onto one flat floor) and keep party damage, enemy damage targets, independent safe enemy damage ceilings, and total roster durability distinct.

Important enemies also receive a separate burst-survival check, so the result is not simply "give every enemy more health." Explicit pacing overrides (such as opening-burst survival for key enemies, alternative-objective round buffers, or TPK risk buffers) are surfaced in the math summary and exports. Complexity budgets for optional terrain suggestions and consequential mid-fight events scale from encounter mode and requested duration rather than party level.

This is custom encounter math I developed after hours of studying encounter-building advice, design discussions, campaign postmortems, and competing rules of thumb shared by experienced game masters. I approached that material like a research review: compare the claims, identify repeated principles, translate them into testable assumptions, and keep the intermediate calculations visible. I am not presenting community advice as peer-reviewed academic research; the point is that I treated it seriously enough to build and test a reproducible model instead of copying a difficulty table.

- It estimates repeatable damage and first-round burst damage from the player group's experience, size, remaining resources, and character strengths.
- It accounts for allied helpers, powerful equipment, earlier resource use, and abilities that move or control enemies.
- It calculates how many meaningful moves the enemies need, how durable the complete enemy group should be, independent safe enemy damage ceilings, and how danger changes from round to round.
- Downstream stages recompute authoritative roster durability and require explicit per-round action, reaction, and legendary grants bound to authored abilities—cached or prose values cannot silently drift from deterministic targets.
- Every rule contributes to an audit trace, so I can explain how an input changed the result instead of presenting a mysterious difficulty score.

## Deliberate defenses, motives, and tactical cards

To keep generated encounters playable at a real table instead of reading like walls of prose, later design passes added strict rules around defenses, non-lethal options, and GM presentation:

- **Deliberate limited defenses & phase persistence:** Enemies have bounded defense budgets with explicit cues, costs or limitations, and unavailability windows—blocking overlapping mandatory counter stacks. Phase transitions preserve spent enemy resources, completed objectives, and resolved consequences, and advertised weapon-mastery opportunities are audited against actual enemy defenses.
- **Motives, social leverage, and legal fallbacks:** Optional negotiation or non-lethal exits are anchored in what enemies want and observable leverage, separating acquiring leverage, attempting negotiation, failed talks, and declared exits rather than treating an HP threshold as automatic surrender. Fallback tactics and continuing combat must rely strictly on already-authored legal abilities and remaining resources.
- **Deterministic tactical cards:** Rather than asking an AI to summarize the fight in freeform prose, code validates round-by-round Combat Flow branches against authored actors and terrain, then deterministically renders concise GM round and actor cards (plus shared rules and an optional on-demand Mermaid diagram and expanded reference download).

## A workflow built to be inspected

```mermaid
flowchart LR
    A[Game master's briefing] --> B[Typed scenario data]
    B --> C[Player-group profiler]
    C --> D[Deterministic MathEngine and balance]
    D --> E[Combat Flow draft]
    E --> F[Enemies and optional terrain]
    F --> G[Combat Flow reconciliation]
    G --> H[Narrative and tells]
    H --> I{Editor and auditor}
    I -- repair with feedback --> D
    I -- validated --> J[Deterministic tactical cards]
    J --> K[Publisher and stylist]
    K --> L[HTML, VTT, and Obsidian exports]
```

This runs as a persistent 12-stage background job rather than one long request. Each step uses a defined data structure, records progress, saves valid intermediate results with dependency fingerprints, and can resume without repeating completed AI calls. The auditor pairs AI coherence review with code-owned audit inventories (setup/counterplay checks, defense/mastery audits, and motive/social audits) and can send a failed design back through the balance stage with structured feedback. Deterministic tactical cards and protected GM appendices are injected in code after publishing and survive styling failures if the stylist step falls back to the validated publisher output.

That workflow is also how I approach data analytics: normalize incomplete qualitative input, calculate reproducible measures, preserve intermediate evidence, validate the result, and make the conclusion traceable to its source data.

## Honest verification boundaries

Automated offline checks verify schemas, deterministic math targets, contract bindings, export parity across HTML/Markdown/VTT/Obsidian/archive surfaces, and reproducible damage/hazard exposure worksheets against fixed synthetic fixtures with zero external AI calls.

Those checks deliberately separate software correctness from real table judgment: physical battlefield feasibility remains flagged for GM setup review, and automated tests do not substitute for human GM path reviews or live table playtests.

## What I focused on

- I built the React and TypeScript interface, Express service, persistent background jobs, recovery flow, and export tools as one system.
- I keep generated content separate from facts calculated by the MathEngine and code-owned audit inventories, so creative output cannot silently change mechanical targets or claim unverified table feasibility.
- I use typed schemas, versioned Combat Flow contracts, validation feedback, and bounded retry/repair steps to make the AI pipeline easier to trust and debug.
- I designed ownership and export checks around server-side identity instead of treating a browser ID as authentication.
- I built the public release from an exact, allowlisted snapshot and verify its Git objects, Docker context, package contents, secrets, rights record, and clean-clone behavior.

![Encounter Builder](docs/assets/encounter-builder.png)

## Preview limits

This release is for personal, non-commercial evaluation on one local machine. It is not approved for public hosting, public-network exposure, redistribution, npm publication, multiple operators, or outside contributions. See [LICENSE.md](LICENSE.md) and [docs/SECURITY_BOUNDARY.md](docs/SECURITY_BOUNDARY.md).

## Local Node setup

Requirements: Node.js 22 and npm.

1. Copy `.env.example` to `.env`.
2. Replace `OPERATOR_ID` with a stable UUID and `OPERATOR_TOKEN` with a private random value of 32–512 visible characters.
3. Add `GEMINI_API_KEY` only if you intentionally plan to run AI generation.
4. Run `npm ci`.
5. Run `npm run dev`.
6. Open `http://127.0.0.1:3000` and enter the operator token when prompted.

The unauthenticated public briefing form creates a queued session. It does not grant ownership, start generation, or provide export authority. The authenticated operator claims a queued session when starting generation.

## Supported container setup

`docker compose up --build` is the only supported container launch path for this preview. Compose binds the host port as `127.0.0.1:3000:3000`.

Do not replace that mapping with `3000:3000`; doing so publishes on all host interfaces and exceeds the preview security boundary. Standalone `docker run -p` is not supported.

## Checks

Run these without external provider calls:

```text
npm run typecheck
npm run lint
npm test
npm run build
npm run release:check
```

The release check validates allowlists and denylists, generated ignore/package rules, the staged Git tree, reachable Git objects, package dry-run output, Compose loopback publishing, and production assets. Docker context/build checks run when Docker is available and are mandatory for an actual release.

## Product paths

- Encounter Builder is the full structured generation, Combat Flow, audit, and export pipeline.
- GM Advisor is the faster diagnostic/reporting path.
- MathEngine results and code-owned audit inventories remain authoritative; model prose cannot override mechanical targets.

![GM Advisor](docs/assets/gm-advisor.png)

The included fictional example is under `examples/fictional-encounter/`. It contains no client submission (note that this curated prose fixture predates Combat Flow v2 tactical cards and optional terrain appendices). Third-party rules material is identified in [NOTICE.md](NOTICE.md), and the sanitized rights record is in [docs/RIGHTS_REVIEW.md](docs/RIGHTS_REVIEW.md).
