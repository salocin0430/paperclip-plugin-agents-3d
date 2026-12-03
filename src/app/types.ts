// Data contract between the data sources (real Paperclip REST API or demo) and the 3D scene.
// Only what the scene needs: never adapter config, env, tokens or full ticket bodies.

export type Stage = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'blocked' | 'done' | 'cancelled';

export type AgentState = 'working' | 'idle' | 'paused' | 'error';

export interface CompanySummary {
  id: string;
  key: string; // issue prefix, e.g. "ACME"
  name: string;
  agentCount: number;
  workingCount: number;
  openTicketCount: number;
}

export interface Agent {
  id: string;
  name: string;
  role: string; // free text: "TechLead", "QA", ...
  model: string | null;
  state: AgentState;
  currentTicketId: string | null; // ticket of the run in progress, if any
  reportsToId: string | null;
}

export interface Project {
  id: string;
  name: string;
  theme: 'workshop' | 'treehouse' | 'cottage'; // office style; chosen deterministically per project
  openTicketCount: number;
}

export interface Ticket {
  id: string;
  key: string; // "ACME-874"
  title: string; // max 140 chars
  stage: Stage;
  projectId: string | null;
  parentKey: string | null;
  assigneeAgentId: string | null;
  activeAgentIds: string[]; // agents with a run in progress on this ticket right now
  createdAt: string; // ISO
  updatedAt: string; // ISO
}

// One step of a ticket's journey, oldest first.
export interface Hop {
  at: string; // ISO
  kind: 'created' | 'assigned' | 'stage' | 'run_started' | 'run_finished' | 'comment';
  agentId: string | null; // null = a human (board user) or Paperclip automation
  actorName: string; // agent name, "Board" or "System"
  toAgentId?: string | null; // for 'assigned' hops: the new assignee (null = unassigned or a human)
  toName?: string | null; // for 'assigned' hops: the new assignee's name ("Board" for a human)
  stage: Stage | null; // stage after this hop, when known
  note: string | null; // max 200 chars, plain text
}

export interface CompanySnapshot {
  company: CompanySummary;
  agents: Agent[];
  projects: Project[];
  tickets: Ticket[]; // every open ticket plus those closed in the last 24 h
  generatedAt: string;
}

export interface TicketJourney {
  ticket: Ticket;
  hops: Hop[];
  // Work fans out through child tickets (one agent each), so the cross-agent route of a piece
  // of work is the family tree, not the hops of a single ticket.
  family?: FamilyNode[]; // root ancestor first, then every descendant; includes `ticket` itself
}

export interface FamilyNode {
  ticket: Ticket; // may be closed long ago (not present in the snapshot)
  depth: number; // 0 = root ancestor
  agentIds: string[]; // agents that ran on this ticket, in order of first run
  firstRunAt: string | null; // ISO
  lastRunAt: string | null; // ISO
}

// Incremental updates pushed by a data source.
export type LiveEvent =
  | { type: 'snapshot'; snapshot: CompanySnapshot } // sent on connect and whenever a full resync is simpler
  | { type: 'agent'; agent: Agent }
  | { type: 'ticket'; ticket: Ticket }
  | { type: 'hop'; ticketKey: string; hop: Hop };
