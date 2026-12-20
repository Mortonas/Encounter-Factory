import type { 
  MechanicsData, 
  Difficulty, 
  NPCAlly, 
  PCProfile, 
  GMSetup,
  Job,
  AdviceJob,
  Enemy,
  GMAdviceReport,
  GMAdviceRequest
} from "../server/types";

export type { 
  MechanicsData, 
  Difficulty, 
  NPCAlly, 
  PCProfile, 
  GMSetup,
  Job,
  AdviceJob,
  Enemy,
  GMAdviceReport,
  GMAdviceRequest
};

export interface CreateSessionRequest {
  clientName: string;
  data: GMSetup;
}

export interface QueuedSession {
  id: string;
  sessionType?: "encounter" | "advice";
  title?: string;
  clientName: string;
  createdAt: string;
  updatedAt?: string;
  completedAt?: string;
  status: "new" | "reviewed" | "processing" | "completed" | "archived";
  data?: GMSetup;
  finalState?: any;
  adviceRequest?: GMAdviceRequest;
  adviceReport?: GMAdviceReport;
  jobId?: string;
  ownerId?: string;
}

export interface ForgeLog {
  timestamp: string;
  botId: string;
  botName: string;
  level: "info" | "warn" | "error" | "success" | "system";
  message: string;
  reasoning?: string;
}

export interface ForgeTelemetry {
  partyEHP: number | null;
  partyDPR: number | null;
  novaPotential: number | null;
  killClock: number | null;
  lethality: number | null;
  novaRisk: "flagged" | "clear" | "unknown";
}

export interface PipelineStep {
  id: string;
  name: string;
  bot: string;
  task: string;
  status: "pending" | "processing" | "completed" | "error" | "rate_limited";
  log?: string;
  output?: any;
  telemetry?: Partial<ForgeTelemetry>;
}

export interface EncounterResult {
  combatPlan?: import('../server/combat/schema').CombatPlan;
  id?: string;
  htmlContent: string;
  mathExplanation: string;
  mechanics?: MechanicsData & { 
    target_difficulty: string;
    is_dpr_estimated?: boolean;
    is_ac_estimated?: boolean;
    is_hp_estimated?: boolean;
  };
  validation?: {
    passed: boolean;
    report: string;
    simulation_warnings?: string[];
    phase_duration_audit?: any[];
  };
  phase_breakdown?: Record<string, { id: string, ehp: number }[]>;
}

export { PIPELINE_DEFINITION as PIPELINE_SEQUENCE } from '../server/pipelineDefinition';
