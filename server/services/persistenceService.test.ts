import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZodGMSetupSchema, type GMSetup, type Job, type QueuedSession } from "../types.js";
import { branchingState } from '../combat/fixture.js';
import { flowState } from '../combat/flowFixture.js';

const validSetup: GMSetup = {
  sessionName: "Moon Gate",
  setting: "A ruined observatory",
  tone: "Heroic",
  targetExperience: "Heroic",
  partyArchetype: "Balanced Group",
  difficulty: "Hard",
  encounterStructure: "Wave",
  objective: "Seal the gate",
  oneFightDay: false,
  pcs: [
    {
      id: "pc-1",
      name: "Thane",
      className: "Fighter",
      level: 5,
      weaponMasteries: "Push"
    }
  ],
  allies: [],
  enemies: [],
  socialOut: false,
  targetRounds: 4,
  encounterCount: 1,
  entryCondition: "fresh",
  targetOutcome: "heavy_tax",
  letDiceFall: false,
  allowExtraMinions: true,
  combatStyle: "Standard Brawl",
  failureConsequence: "narrative_setback",
  inspirationVelocity: "low",
  toyList: [],
  primaryMaterial: "Stone",
  licensingMode: "None",
  exportPriority: "Standard"
};

describe("PersistenceService job hydration validation", () => {
  const originalCwd = process.cwd();
  let tempRoot: string;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    vi.doMock("../db/schemaMigration.js", () => ({
      SchemaMigration: {
        run: vi.fn().mockResolvedValue(undefined)
      }
    }));

    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "encounter-persistence-"));
    process.chdir(tempRoot);
    consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(originalCwd);
    consoleErrorSpy.mockRestore();
    vi.doUnmock("../db/schemaMigration.js");
    vi.resetModules();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it.each([
    {},
    { generateTerrainSuggestions: false, existingBattlefieldNotes: "" },
    { generateTerrainSuggestions: false, existingBattlefieldNotes: "Bridge stays.\nNo added hazards." },
    { generateTerrainSuggestions: true, existingBattlefieldNotes: "Keep the north exit open." }
  ])("round-trips terrain preferences and legacy briefs through sessions and interrupted jobs: %j", async preferences => {
    const { PersistenceService } = await import("./persistenceService.js");
    const setup = { ...validSetup, ...preferences };
    expect(ZodGMSetupSchema.parse(setup)).toEqual(setup);
    const id = "12345678-1234-4234-8234-1234567890ab";
    const job: Job = {
      id, type: "encounter", status: "interrupted", createdAt: Date.now(),
      updatedAt: Date.now(), setup, events: []
    };
    await PersistenceService.saveJob(id, job);
    PersistenceService.saveSessions([{
      id, sessionType: "encounter", clientName: "Mira", status: "completed",
      createdAt: new Date().toISOString(), data: setup,
      finalState: { publisher_output: "<p>Keep the original authored battlefield.</p>" }
    }]);
    expect(PersistenceService.loadAllJobs().get(id)?.setup).toEqual(setup);
    const [session] = PersistenceService.loadSessions();
    expect(session?.data).toEqual(setup);
    expect(session?.finalState?.publisher_output).toBe("<p>Keep the original authored battlefield.</p>");
  });

  it.each([
    { generateTerrainSuggestions: "false" },
    { generateTerrainSuggestions: null },
    { existingBattlefieldNotes: ["bridge"] }
  ])("rejects malformed terrain preferences: %j", preferences => {
    expect(ZodGMSetupSchema.safeParse({ ...validSetup, ...preferences }).success).toBe(false);
  });

  it("quarantines invalid persisted jobs and hydrates valid jobs", async () => {
    const { PersistenceService } = await import("./persistenceService.js");
    const jobsDir = path.join(tempRoot, "storage", "jobs");
    const validJobId = "12345678-1234-4234-8234-1234567890ab";
    const validJob: Job = {
      id: validJobId,
      type: "encounter",
      status: "running",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ownerId: "operator",
      setup: validSetup,
      events: [{ index: 0, status: "running" }]
    };

    fs.writeFileSync(path.join(jobsDir, `${validJobId}.json`), JSON.stringify(validJob, null, 2));
    fs.writeFileSync(path.join(jobsDir, "invalid.json"), JSON.stringify({
      id: "not-a-uuid",
      status: "running",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      setup: { sessionName: "broken" },
      events: []
    }, null, 2));

    const jobs = PersistenceService.loadAllJobs();

    expect(jobs.size).toBe(1);
    expect(jobs.get(validJobId)).toMatchObject({ id: validJobId, ownerId: "operator" });
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Quarantined invalid job file invalid.json:"),
      expect.any(String)
    );
  });
  it('quarantines invalid plan transitions during job and archive hydration', async () => {
    const { PersistenceService } = await import('./persistenceService.js');
    const state = branchingState(); state.combat_plan!.rounds[0].primary.transitions[0].target = 'missing';
    const id = '12345678-1234-4234-8234-1234567890ab';
    fs.writeFileSync(path.join(tempRoot, 'storage', 'jobs', `${id}.json`), JSON.stringify({ id, type: 'encounter', pipelineVersion: 2, status: 'interrupted', createdAt: Date.now(), updatedAt: Date.now(), setup: validSetup, events: [], finalState: state }));
    fs.writeFileSync(path.join(tempRoot, 'storage', 'sessions.json'), JSON.stringify([{ id, sessionType: 'encounter', clientName: 'Fixture', status: 'completed', createdAt: new Date().toISOString(), finalState: state }]));
    expect(PersistenceService.loadAllJobs().size).toBe(0);
    expect(PersistenceService.loadSessions()).toEqual([]);
  });
  it('hydrates complete v2 contracts and quarantines missing bindings in both jobs and archives', async () => {
    const { PersistenceService } = await import('./persistenceService.js');
    const state = flowState(); const invalid = structuredClone(state); invalid.combat_plan.bindings = [];
    const id = '12345678-1234-4234-8234-1234567890ab'; const badId = '12345678-1234-4234-8234-1234567890ac';
    const record = (jobId: string, finalState: unknown) => ({ id: jobId, type: 'encounter', pipelineVersion: 2, status: 'interrupted', createdAt: Date.now(), updatedAt: Date.now(), setup: validSetup, events: [], finalState });
    fs.writeFileSync(path.join(tempRoot, 'storage', 'jobs', `${id}.json`), JSON.stringify(record(id, state)));
    fs.writeFileSync(path.join(tempRoot, 'storage', 'jobs', `${badId}.json`), JSON.stringify(record(badId, invalid)));
    fs.writeFileSync(path.join(tempRoot, 'storage', 'sessions.json'), JSON.stringify([
      { id, sessionType: 'encounter', clientName: 'Fixture', status: 'completed', createdAt: new Date().toISOString(), finalState: state },
      { id: badId, sessionType: 'encounter', clientName: 'Broken', status: 'completed', createdAt: new Date().toISOString(), finalState: invalid },
    ]));
    expect([...PersistenceService.loadAllJobs().keys()]).toEqual([id]);
    const sessions = PersistenceService.loadSessions(); expect(sessions).toHaveLength(1);
    expect(sessions[0].finalState?.combat_plan).toMatchObject({ version: 2, events: [{ id: 'cut_chain' }] });
  });

  it("quarantines invalid persisted sessions and hydrates valid sessions", async () => {
    const { PersistenceService } = await import("./persistenceService.js");
    const sessionsFile = path.join(tempRoot, "storage", "sessions.json");
    const validSession: QueuedSession = {
      id: "12345678-1234-4234-8234-1234567890ab",
      sessionType: "encounter",
      clientName: "Mira Vale",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: "new",
      data: validSetup
    };

    fs.writeFileSync(sessionsFile, JSON.stringify([
      validSession,
      {
        id: "not-a-uuid",
        clientName: "",
        createdAt: "not-a-date",
        status: "new",
        data: { sessionName: "broken" }
      }
    ], null, 2));

    const sessions = PersistenceService.loadSessions();

    expect(sessions).toEqual([validSession]);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Quarantined invalid session not-a-uuid:"),
      expect.any(String)
    );
  });
});
