import { z } from 'zod';
import { GeneratedCombatPlanSchema, PreparedRuleSchema, EVENT_RULES } from './contracts.js';
import { COMBAT_PRECEDENCE_V2 } from './schema.js';

export const PREPARED_RULE_GUIDANCE = `When combat_flow_draft is present, prepare the source mechanics required by its command references.
Supply prepared_rules on the exact actors/terrain axes identified by source.owner; use stable rule IDs, exact existing ability names, targets, prerequisites, resource costs, and complete resolution rules.
Include separate preparation rules if preparation spends a custom action. Basic Dodge/Dash/Move/Help/Disengage/Interact tactics need no source unless they implement custom mechanics.
An attack against an object declares AC, HP, attack bonus, concrete damage and completion at_zero_hp; damage alone does not destroy. Cartographer supplies matching named objects [{name,ac,hp}] on the actual terrain axis. Preserve these source values during reconciliation. Creature-target attacks may use ac:null to mean the target's current AC; never invent a fixed AC for an unknown player target.
Checks/saves declare the roll and DC; automatic rules explicitly authorize automatic completion. Supply success AND failure outcomes. Never invent free actions or silently change MathEngine/GM constraints.
Place these same mechanics in the actor/map encounter sections; legacy prose remains supported.
Explicit prepared rule JSON schema: ${JSON.stringify(z.toJSONSchema(PreparedRuleSchema))}`;

export const COMBAT_FLOW_PROMPT = `Design version-2 branching combat preparation, not a scripted player plot or live tracker.
Use exactly MCD target_rounds. MathEngine targets, allies, locked actors and GM constraints remain authoritative.
Scale consequential events to complexity_budget.maxConsequentialEvents (driven by encounter mode and requested duration, never party level tier; zero events is valid for a brisk skirmish).
Draft actor/terrain requirements using source references; reconciliation uses exact actual actors, abilities, axes and prepared rule IDs. Missing mechanics require upstream repair; never invent a rule during reconciliation.
Do not generate bindings: backend hydrates authoritative prepared rules from actor/map data.
Separate routine commands from consequential events. Nodes list initiation invitations, not automatic event starts. All consequential executions belong to events with a source rule; a generic Interact cannot supply missing mechanics.
Events declare separate initiation and execution commands/costs/windows; initiation without a cost requires an explicit no_cost_reason. Tell occurs at actual initiation.
Same-window initiation and execution cannot both spend the same competing resource. Combine a single cost into execution with explicitly cost-free initiation, or use distinct legal resources/windows.
Major consequences require next_actor_turn by the SAME actor from on_turn to on_turn, or Environment start_round to next_round start_round. Ordinary same_window events must expressly use that identical window. Round-start announcements alone do not guarantee response opportunities.
Use named observable observations and conjunction guards (facts and event statuses). Code does not interpret prose, infer reachability, or simulate movement. Put every decision condition in structured guards as well as readable instructions.
Event cancellations are independent: prevent_initiation temporarily blocks not_started; cancel_pending stops only pending; disable_before_initiation permanently makes an unstarted event unavailable. Never undo established effects, completed objectives, or spent resources across phase shifts or enemy defenses; any defensive reaction or one-time defense must reflect its explicit cost and unavailability window.
Assign events pending slot 1 or 2. Reuse a slot only when the later event's guard requires a final status of the prior event. Do not add hidden progress counters; objective_counter is null or one visible counter.
Each event has exactly one authored initiation location. New attempts require distinct IDs and fresh tells/costs. Never restore old attempts in a fallback.
Each command has a globally unique ID, actor, exact ability, resource amount, own window, prerequisites via guard, and priority. Lower numbers win only commands competing for the same actor/resource/window. Independent actor/resources coexist.
Potentially competing commands, INCLUDING fallback and pending events, require distinct priorities unless structured guards prove mutual exclusion. Fallback cannot displace committed commands or spend resources again; if none is legal, give no extra instruction.
Use ordinary basic resources faithfully; reaction/legendary commands need the actual ability's trigger and existing explicit resource definition. Environment resources belong only to Environment.
One primary card and up to two display-ordered overrides per round. Commands from every matching node participate; command priority, not override display number, arbitrates conflicts. Merge truly equivalent behavior. Every round offers a decision, pressure or payoff; never force remaining rounds or add HP/reinforcements to meet duration.
In enemy_objective, state concisely what the enemies value, what makes continued fighting unacceptable, and which already-authored legal tactic they fall back to if their plan is bypassed. Where enemy role cooperation matters (such as a guard protecting artillery or a skirmisher exposing a target), note how disrupting that pairing shifts existing tactics; do not require a bespoke combo in every skirmish.
When social resolution or leverage applies, separate acquiring observable leverage (allowing multiple characters/roles to contribute where supported; HP loss may be one signal, never the sole default gate), attempting negotiation (explicit action cost, check/DC or credible bargain terms in objectives/prepared_rules), failed negotiation outcome (what failure concretely changes without granting extra enemy actions), and declared terminal exits in terminals[] (never equate gaining leverage or opening negotiation with automatic surrender, and do not force every enemy to be persuadable).
Cover disruption, unexpected bypass, early victory/retreat and prolonged combat as relevant. Terminal conditions explicitly determine whether objective completion ends combat. Unexpected bypasses and failed negotiations MUST use only already-authored legal abilities and remaining resources (or declared concession terminals): never grant extra actions, regain lost advantages/spent resources, or accelerate a consequential event past its tell and due window.
Continuing commands sustain existing legal tactics; pending events retain their original due windows beyond the horizon.
Primary card target <=100 words; overrides target <=30. Compress prose without omitting essential timing/cancellation/resolution. Details retain expanded explanations. Private quality checks remain internal; output no model reasoning.
Lifecycle: ${EVENT_RULES.join(' ')}
Execution: ${COMBAT_PRECEDENCE_V2.join(' ')}
Return JSON ONLY: {"chain_of_thought_scratchpad":"Prepared combat flow.","plan":<object matching schema>}. Brief status <=200 characters; no private reasoning.
Explicit plan schema: ${JSON.stringify(z.toJSONSchema(GeneratedCombatPlanSchema))}`;

