# Encounter Factory Architecture

Compact, factual architecture reference for Encounter Factory (used by visitors reviewing the codebase and engineering tooling).

## Current Stack
- Last updated: 2026-12-20
- Language/runtime: TypeScript ESM on Node.js 22.
- Frontend: React 19, Vite, Tailwind CSS 4, `motion`, `lucide-react`.
- Backend: Express server in `server.ts` with services under `server/`.
- Validation: Zod schemas in `server/types.ts`.
- Tests: Vitest with jsdom, colocated `*.test.ts` / `*.test.tsx`.
- Package manager: npm with `package-lock.json`.
- Deployment: local Node defaults to `127.0.0.1:3000`; the container explicitly listens on `0.0.0.0:3000`, while the only supported container launch path, Docker Compose, publishes exactly `127.0.0.1:3000:3000`. Vite production builds use manual vendor chunks for React, Motion, Lucide, and shared UI utilities.

## Application Shell
- Last updated: 2026-11-06
- Responsibilities: Serve the React app, expose API routes, initialize math/audit settings, initialize pipeline handlers, hydrate/resume jobs, and own the active React shell for dashboard, generation polling, result mapping, and GM Advisor overlays.
- Key files: `server.ts`, `src/main.tsx`, `src/EncounterFactoryShell.tsx`, `src/components/AppRouter.tsx`, `src/index.css`.
- Inputs: HTTP requests, environment variables, local persisted job/session files.
- Outputs: API JSON, generated encounter exports, Vite-served frontend during development.
- External dependencies: Express, Vite, AI provider APIs when explicitly run.
- Existing-job navigation: read live job status before connecting; running/pending/completed jobs attach status polling without resuming, while interrupted/error jobs use the owned resume endpoint. Existing session job IDs never enter new generation. Leaving monitoring aborts local connection/status requests without cancelling the background job; dashboard history refresh resumes immediately and every 30 seconds. Each polling hook owns one interval and ignores responses from aborted connections.
- Operator intake: the dashboard exposes Create Briefing; successful submission returns to a freshly mounted dashboard, while rejection retains the form. Refresh, full-log export, and individual-session exports have independent busy states. Advisor report/error dialogs contain keyboard focus, dismiss on Escape, and restore the opener. Unchanged preview HTML reuses its sanitized value; every changed HTML string is sanitized before rendering.
- Invariants: `src/main.tsx` mounts `EncounterFactoryShell`. Its unauthenticated mode can submit a public briefing but retains the returned session UUID only in component memory. Operator access uses a runtime-entered token held only in browser `sessionStorage`; the server validates it against server-only `OPERATOR_TOKEN` and uses stable UUID `OPERATOR_ID` as the principal. Clear the browser token only on authentication 401. Protected exports compare that principal to persisted ownership; The legacy job HTML endpoint additionally requires reciprocal session/job binding and a completed encounter job. Session HTML export uses persisted encounter output from an owned completed/archived session without requiring the live job; both HTML paths require exportable output and use the standalone HTML engine. All marked or model-produced HTML passes through `src/utils/sanitizeHtml.ts`; HTML/VTT/Obsidian exports do not depend on Puppeteer/Chromium; avoid external network calls without user permission.

## Briefing Terrain Preferences
- Last updated: 2026-12-05
- New Builder briefs default to suggestions off and empty battlefield notes at intake. Persisted fields remain optional. On explicit resumption, unfinished pre-policy records with an absent flag resolve to suggestions on. Completed records retain their saved content.
- Briefing attaches server-owned terrain policy to the MCD and clears the base toy list. Base MathEngine targets, structured actor phases, and Combat Flow do not depend on generated terrain. GM notes provide existing map facts and constraints and are also reproduced in the GM packet. Exact placement stays with the GM.
- Cartographer emits an empty base map for policy-aware jobs. With suggestions on it authors separate optional features and standalone rules. The auditor reviews this material as optional and records the applicability of terrain checks. Code renders the GM setup appendix in saved/styled HTML, VTT, and Obsidian. Suggestions are excluded from base planning and publishing prompts.
- An absent or changed terrain policy on an unfinished checkpoint restarts at Briefing. Existing global audit counts and Flow attempt floors carry forward. GM Advisor is unchanged.

## Terrain And Counterplay Audit Evidence
- Last updated: 2026-12-05
- `server/combat/setupAudit.ts` builds a code-owned, schema-validated evidence inventory stored in `auditor_report.validation_report.setup_audit`; provider output supplies contextual prose, not evidence statuses. Registry constants have no efficiency pass/fail threshold. Unknown or ambiguous blueprint references have no score.
- Mechanical fields present, described counterplay and physical feasibility are separate. Text and timing validation never certify movement, visibility or party capability; feasibility remains `requires_gm_setup`. Phase fields do not establish response costs or deadlines. The six-field checklist identifies missing rules for review without inventing them.
- Disabled suggestions are excluded from applicability; supplied GM notes remain reviewable. HTML, styled output, VTT and Obsidian share the code-authored setup checklist. Completed legacy output remains unchanged; the audit input fingerprint invalidates unfinished pre-evidence audits and dependent output while retaining retry budgets.

## Deliberate Limited Defenses & Phase Persistence
- Last updated: 2026-12-06
- `server/combat/defensePolicy.ts` establishes bounded, deliberate defenses (`calculateDefenseBudget`, `validateBalanceDefenses`, `validateActorDefenses`, `auditMasteryConsistency`, `buildDefenseAudit`) across MathEngine, Balance, Mechanist, Auditor, Publisher, SimulationEngine, TacticalBriefingService, Combat Flow, and VTT/Obsidian exports.
- Anchors select at most 1 limited defense on standard/Medium resilience (at most 2 distinct, non-overlapping limited defenses on High/Mythic resilience; max 1 per non-Anchor). Each declared defense in `actor.defenses` requires explicit `cue`, `cost_or_limitation`, `unavailable_when`, and `persisting_progress`, and prohibits overlapping mandatory counter stacks (e.g., automatic full cleanses + Phase Shift immunity windows, blanket forced-movement immunity + reactive mobility).
- Phase transitions (`SimulationEngine.executePhaseTransition`, `phase_triggers`, and `CombatPlanV2`) preserve spent enemy resources, completed objectives, and resolved consequences across both `CONTINUOUS` and `RESET` shifts.
- `auditMasteryConsistency` and code-owned `auditor_report.validation_report.defense_audit` verify advertised mastery opportunities against actual actor defenses and available targets, flagging any advertised mastery negated across all roster targets. Unfinished pre-Batch-6 checkpoints at Balance, Mechanist, and Auditor invalidate via `defense_policy_version`; completed legacy encounters remain untouched.

## Motives, Social Leverage & Legal Fallbacks
- Last updated: 2026-12-06
- `server/combat/motiveSocialPolicy.ts` enforces Findings F6 and F8 across Balance, Mechanist, Combat Flow, Auditor, Publisher, and VTT/Obsidian exports using existing encounter, combat-flow, and terminal fields without breaking `CombatPlanV2` or legacy saved encounters.
- Social/non-lethal paths anchor negotiation opportunities in what enemies want and what makes continued fighting unacceptable (observable leverage, credible bargains, or HP loss as one optional morale signal), explicitly separating acquiring leverage, attempting negotiation (action cost and check/DC or credible bargain), failed negotiation outcome, and declared terminal exit — never treating an HP percentage or gaining leverage as automatic surrender, and never forcing non-social enemies to be persuadable.
- Bypass/fallback prose and continuing combat must rely strictly on already-authored legal abilities and remaining resources (or declared concession terminals), prohibiting extra actions, restored lost advantages/spent resources/cancelled events, or accelerated consequences past their tell and response window.
- Code-owned `auditor_report.validation_report.motive_social_audit` surfaces motive, social-stage, role-cooperation, and fallback checks deterministically; Publisher's protected Mechanical Appendix and VTT/Obsidian exports share `renderMotiveSocialSummaryMarkdown`. Unfinished pre-Batch-7 checkpoints at Balance, Mechanist, Cartographer, Combat Flow Draft/Reconcile, and Auditor invalidate via `motive_social_policy_version`; completed legacy encounters remain untouched.

## Pipeline Orchestration
- Last updated: 2026-10-24
- Responsibilities: Register bot handlers, execute the encounter pipeline, skip completed step data during resumption, run simulation audits, and export final encounter content.
- Key files: `server/services/orchestrator.ts`, `server/services/botRegistry.ts`, `server/services/handlers/*`, `server/types.ts`.
- Inputs: `GMSetup`, current pipeline state, optional auditor feedback.
- Outputs: `FullPipelineState`, progress events, exported encounter artifacts.
- External dependencies: AI adapters from `server/services/aiProvider.ts`, Cheerio for HTML extraction.
- Invariants: Treat MathEngine outputs as authoritative; use Zod-validated structured outputs; keep bot output JSON clean and schema-aligned; schema-strict steps use Gemini Pro and are not overridden by DeepSeek routing.

## Combat Flow Planning
- Last updated: 2026-10-26
- Responsibilities: draft round-specific branches after Balance, bind them to generated actors/terrain after Cartographer, audit coherence, and deterministically render GM cards. GM Advisor is unchanged; no live combat tracker or regeneration is involved.
- Key files: `server/combat/`, `server/pipelineDefinition.ts`, `server/services/handlers/combatFlowHandler.ts`, `src/components/combat/CombatFlowPanel.tsx`.
- Contracts: new generation uses version-2 combat plans (`contracts.ts`); version 1 remains readable through its frozen validator. Named observations and event-status conjunctions separate persistent consequences from behavior commands. Consequences reference upstream `prepared_rules`; reconciliation hydrates copied bindings in code. Actor rules declare costs, target/prerequisites, attack/check/save/automatic resolution and success/failure; destructible terrain supplies matching named AC/HP objects. Missing or changed bindings block publication/hydration. Provider generation never echoes computed bindings.
- Events: initiation occurs once only after its authored preparation/cost; card selection does not initiate. Initiation and execution costs/windows are separate. Not-started becomes pending, then cancelled or resolved (including failed rolls); explicit pre-initiation disable makes it unavailable. Temporary blockers do not alter not-started status. Cancellation cannot undo resolved effects; reversal requires a prepared rule. Manual records persist across rounds and the planning horizon, with two pending slots; slot reuse requires an explicit final-status dependency. One additional objective counter remains allowed.
- Invariants: declared terminals precede independent blockers/cancellations, command arbitration, legal fallback and next-round reassessment. Primary plus every matching override contribute commands; override numbers order display only. Explicit command priorities arbitrate actor/resource/window conflicts; ambiguous ties fail validation. Fallback cannot displace committed commands, reuse spent resources or restart events. Invalid due attempts cancel rather than silently defer. Major consequences resolve next own turn/next round after initiation/tell, preserving a full response cycle.
- Verification boundary: production validates structured contracts, references, timing, conflicts and budgets; AI auditing reviews tactical/physical coherence. `testing/referenceModel.ts` is a test-only oracle driven by fictional observations, availability, remaining resources and resolution results, never production tracking or a battlefield simulator. Human review/playtesting assess usability and enjoyment.
- Presentation: one primary card and at most two prioritized overrides per round. HTML, Markdown, results and archives share renderers. Cards are inserted after Publisher/Stylist and survive stylist failure. Full graphs are absent from ordinary exports; the app shows a diagram only on request and downloads Mermaid plus expanded instructions using existing authorized result data.
- Render-time inlining: primary cards include conditional event mechanics from their round's invitations (including overrides) and earlier potential pending events. Source preparation/execution costs, prerequisites, resolution, timing and cancellation use shared event sections. Later cards and continuing guidance retain original due windows, prohibit re-initiation, and consult the existing manual record. Reused slots list separate identities conditionally; no live status is inferred, no extra records are created, and no version-2 schema or pipeline contracts change. Reading overages remain warnings without truncation.
- Reading layout (2026-12-06): Version-2 round and actor cards show conditional commands with exact costs, windows and priorities. Due options carry forward from the manual record. One event procedure per round groups preparation, warning, due action and each interruption scope. Matching overrides link back to it. Execution order and event lifecycle are visible under Shared rules, with complete source mechanics in the reference and expanded download.
- Recovery: pipeline version 2 has shared server/client step definitions and stable event IDs alongside historical numeric indices. Checkpoints persist dependency fingerprints, next step, audit feedback/budget and input-specific flow generation attempts before provider calls. Resume validates retained outputs and invalidates dependents; two rejected audits block publication, including after restart. Completed legacy encounters remain unchanged; unfinished legacy jobs upgrade on explicit resume, retaining only validated briefing/profile/balance outputs. Automatic legacy continuation is deferred to operator resumption.
- Contract upgrade: unfinished version-1 flow plans also defer automatic continuation, even with pipeline version 2. Explicit resumption restarts at Flow Draft after validated upstream data and invalidates dependents. `contract-upgrade:STEP:audit` attempt floors preserve consumed flow retries across replacement-input fingerprints. Completed records are untouched. Cards target 100 primary/30 override words; compression retries then internal warnings never truncate essential rules. Shared visible event instructions carry mechanics/status records into all exports without exposing the graph.
- Review hardening: source rules are schema-normalized before binding/content comparison, so JSON key order cannot invalidate unchanged mechanics. Creature attack/save caps apply regardless of whether the rule is stored on an actor or terrain. Creature attacks can target current AC (`ac:null`); attacks against known terrain objects retain actual AC/HP and use zero-HP completion. Same-window event costs cannot compete for one resource. Composed node/command and lifecycle guards must be logically consistent. Contract migration clears downstream outputs even at the draft cursor and honors upstream fingerprints/current numeric event indices.

## Jobs And Persistence
- Last updated: 2026-09-14
- Responsibilities: Manage background encounter/advice jobs, sessions, active-claim concurrency, TTL cleanup, shutdown checkpointing, and resume behavior.
- Key files: `server/services/jobManager.ts`, `server/services/persistenceService.ts`, `storage/`.
- Inputs: API job/session requests and persisted job/session JSON.
- Outputs: job events, resumed jobs, session exports, persisted state.
- External dependencies: local filesystem storage.
- Invariants: Do not run multiple orchestrators for the same job. Public intake creates an ownerless server UUID and never accepts client-supplied owner/client identity. Session-backed generation synchronously claims one reciprocal session/job binding for the authenticated principal before persistence and background execution; a competing owner receives 403, a same-owner duplicate receives 409, and persistence failure rolls back both sides. `QueuedSession` remains the source of truth for queue/history. Protected job and export routes fail closed on owner mismatch. Job-start envelopes are strict and contain no `ownerId` or legacy `clientId`. Persisted records remain Zod-validated and invalid hydration is quarantined.
- Combat plan/checkpoint envelopes are validated during job and session hydration; present plans receive semantic/reference validation. Missing plan fields remain valid for legacy records.

## Combat Flow Integrity Boundaries
- Last updated: 2026-10-24
- Styled output and saved exports preserve the Publisher’s code-authored GM sections outside the style pass. Shared HTML composition removes stale combat and actor-intent elements by parsed source ranges and regenerates authoritative cards. Live and archived results share projection, including Markdown stat-block fallback and support for .stat-block-name in standalone HTML. Existing HTML sanitization applies at display and standalone export.
- Creature commands spend resources on their own actor's turn/window; environment resources belong only to Environment at round boundaries. Ordinary attacks cannot be relabeled as bonus/reaction/legendary/environment actions. Off-turn commands require an explicit cost marker in the existing ability, `reaction_trigger` or `legendary_window` execution, and a visible `execution_trigger`; passive traits do not grant actions.
- Version-2 bound validation checks phase-only abilities against each command's earliest execution round, including fallbacks, event initiation/execution and continuing combat. Timer phases require preceding phases and transition delays to have completed. HP/death/environment activation cannot be inferred from prose guards or runtime placeholder fields; without structured phase evidence, those phase-only abilities fail closed. Differing same-name phase definitions do not bypass gating through a base action.
- Cartographer normalizes toy damage multipliers to dice in copied axes before reconciliation and dependency fingerprints. Auditor reads the normalized terrain without modifying completed upstream inputs.

## Public Release Boundary
- Last updated: 2026-11-04
- Responsibilities: assemble a source-visible preview without importing private history, metadata, generated/runtime files, reports, archives, secrets, or nonapproved assets.
- Key files: `release/public-release-manifest.json`, `scripts/public-release/`, `.github/workflows/ci.yml`, `docs/RIGHTS_REVIEW.md`.
- CI: private commits with the zero provenance sentinel are assembled into a temporary public root before the strict public-tree/Docker audit and npm checks; already assembled public roots are audited directly.
- Invariants: a private RC commit is immutable input; assembly uses `git archive` of its exact 40-character SHA, verifies its tree SHA, selects only manifest-allowed paths, regenerates controlled ignore/package rules, creates one parentless public root, stages explicit files, and audits staged paths plus reachable blobs. The private manifest contains zero provenance sentinels to avoid an impossible self-referential commit hash; assembly replaces them in the public root with the exact RC commit/tree and rights-record digest before committing. `Base/template.html` is the only public `Base/` runtime asset. Build output stays untracked. A release requires Docker context/build verification and Alexander Morton's final rights approval.

## Math And Domain Rules
- Last updated: 2026-12-05
- Responsibilities: Calculate encounter math, HP/DPR targets, lethality, environmental modifiers, action budgets, and resilience scaling.
- Key files: `server/services/mathEngine.ts`, `server/services/math/`, and public tests that pin deterministic calculations.
- Inputs: party profile, encounter setup, actor statistics, tactical constraints.
- Outputs: deterministic math targets, summaries, warnings, and validation signals.
- External dependencies: none identified.
- Invariants: Do not propagate null mechanical driver values; use phase/wave design instead of spongy single HP pools; preserve the deterministic kill-clock benchmarks covered by tests.
- Balance and Mechanist recompute roster HP, effective-action and reaction budgets from the hydrated briefing/profile, reject missing or invalid baselines, and require exact budget agreement after schema hydration. Mechanist also requires the actor HP sum to match the deterministic roster target; cached caller-supplied targets cannot authorize drift.
- Mechanical validation (2026-11-08): both handlers Zod-hydrate briefing/profile before prompts and target generation. New Mechanist rosters require explicit per-round action/reaction/legendary grants bound to base ability indices; alternatives share an allowance and phase-only actions do not add to the baseline. Independent roster totals must match deterministic effective-action and reaction budgets. Legacy stored actors may omit grants; new generation fails closed. Deterministic export text and the protected Publisher appendix retain the grants.
- Pacing-aware durability and complexity (2026-12-05): `calculateHpTargets` scales its ratio floor by requested pacing (`min(1, effectiveTargetRounds / 4)`) and `calculateLethality` neither re-imposes a universal `/0.4` HP floor nor nudges enemy DPR upward from roster HP, keeping party damage, enemy DPR targets, independent enemy ceilings (`max_safe_dpr`), and roster HP distinct. Explicitly justified boss/objective nova-proofing (preserving `target_anchor_hp_min >= nova_dpr` even under depleted attrition or deterministic `safe_victory` scaling), Alternative Objective +1 round buffers, deterministic outcome scaling, and TPK risk buffers remain intact and are surfaced as `pacing_overrides` in `MathEngineTargets`, summaries, Publisher appendices, and VTT exports. `BalanceHandler` validates `damage_per_round_target` directly against authoritative `sustained_dpr` and `max_safe_dpr` instead of an enemy-DPR-to-roster-HP ratio floor. Terrain suggestions/axes and consequential combat-flow events scale from encounter mode and duration (`calculateComplexityBudget`) rather than party level tier.

- Balance and Mechanist recompute roster HP, effective-action and reaction budgets from the hydrated briefing/profile, reject missing or invalid baselines, and require exact budget agreement after schema hydration. Mechanist also requires the actor HP sum to match the deterministic roster target; cached caller-supplied targets cannot authorize drift.
- Mechanical validation (2026-11-08): both handlers Zod-hydrate briefing/profile before prompts and target generation. New Mechanist rosters require explicit per-round action/reaction/legendary grants bound to base ability indices; alternatives share an allowance and phase-only actions do not add to the baseline. Independent roster totals must match deterministic effective-action and reaction budgets. Legacy stored actors may omit grants; new generation fails closed. Deterministic export text and the protected Publisher appendix retain the grants.
- Resuming execution requires the retained party profile and validates retained budgets and actor grants before honoring a cursor or skipping steps. Completed legacy records remain readable/exportable; legacy rosters without explicit grants must be regenerated before further execution. Prose allowance grants are rejected in favor of structured allowances. Raw/final file exports append code-rendered allowances, including Stylist fallback; embedded Obsidian downloads use the same builder as direct exports.

## AI Provider Boundary
- Last updated: 2026-07-04
- Responsibilities: Select Gemini, DeepSeek, or OpenRouter adapters based on environment and pipeline step; map prompt/config formats; normalize SDK-compatible responses.
- Key files: `server/services/aiProvider.ts`, `server/constants/prompts.ts`, `server/services/handlers/*`.
- Inputs: prompt parameters, Zod schemas, environment keys.
- Outputs: raw model text in SDK-compatible response shape.
- External dependencies: `@google/genai`, OpenRouter API, DeepSeek API.
- Invariants: Ask before external network/API calls; include explicit JSON templates for structured outputs; strip or handle non-JSON model wrappers before parsing.

## Offline Evaluation And Evidence Boundaries
- Last updated: 2026-12-06
- Responsibilities: Run deterministic offline checks against fixed existing fixtures across Batches 4-9, produce reproducible F5 damage/hazard/area exposure worksheets, compare pre-Batch-8 and Batch-8 combat card presentations for the same immutable `CombatPlanV2`, and define structured recording contracts for table playtests.
- Key files: `server/combat/evaluationWorksheet.ts`, `server/combat/preBatch8BaselineRenderer.ts`, `server/combat/cardComparisonHarness.ts`, `server/combat/playtestInstrument.ts`, `server/combat/evaluationFixtures.ts`, `server/combat/evaluationSuite.ts`, `server/combat/evaluationBatch9.test.ts`.
- Inputs: Fixed existing software fixtures (`flowState`, `mechanicalBaseline`), `MathEngine` targets, and immutable `CombatPlanV2` payloads.
- Outputs: Zod-validated evaluation reports, F5 worksheets, deterministic old/new structural card comparison reports, and blank `NOT_RUN` table-playtest recording packets.
- External dependencies: none (zero AI provider calls, zero secret reads, no combat simulator).
- Invariants: Every evaluation artifact strictly separates automated correctness, human GM observations, actual table evidence, and live provider generation; unperformed human reviews, playtests, and live generations remain explicitly `NOT_RUN`. F5 worksheets separate declared actor-budget compliance from survival claims and surface damage outside base roster DPR. The pre-Batch-8 baseline renderer is frozen from commit `2eba9c9160e504d77127d8da98cf7a48ec644ee4` (`server/combat/flowPresentation.ts` and `server/combat/presentation.ts`) strictly for offline comparison; production rendering remains in `server/combat/presentation.ts`. `server/combat/testing/referenceModel.ts` remains test-only and is never imported by production or offline evaluation modules.
## Architecture Sources
- Last updated: 2026-09-14
- Public source, tests, this architecture record, and the security-boundary document are the only release-visible architecture sources.
- Public-preview CI runs generation drift, typecheck, scoped ESLint, tests, build, manifest/tree/object/package checks, and mandatory Docker checks.
