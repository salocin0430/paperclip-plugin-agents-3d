// Typed subset of Paperclip's own API that the operations panels consume through the /papi passthrough.
// Shapes follow /app/packages/shared/src/types/{issue,agent,heartbeat,approval,sidebar-badges}.ts of the
// running Paperclip build; only the fields used here are declared, everything else is ignored.
import type { Stage } from '../types';

export interface OpsSession {
  userId: string;
  name: string | null;
  email: string | null;
}

export type OpsAgentStatus = 'active' | 'paused' | 'idle' | 'running' | 'error' | 'pending_approval' | 'terminated';

export interface OpsAgent {
  id: string;
  companyId: string;
  name: string;
  role: string;
  title: string | null;
  status: OpsAgentStatus;
  reportsTo: string | null;
  adapterType: string;
  model: string | null;
  pauseReason: string | null;
  errorReason: string | null;
  lastHeartbeatAt: string | null;
}

export interface OpsIssue {
  id: string;
  companyId: string;
  identifier: string | null;
  title: string;
  description: string | null;
  status: Stage;
  priority: string | null;
  projectId: string | null;
  parentId: string | null;
  assigneeAgentId: string | null;
  assigneeUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OpsComment {
  id: string;
  issueId: string;
  authorType: string;
  authorAgentId: string | null;
  authorUserId: string | null;
  body: string;
  createdAt: string;
  createdByRunId: string | null;
  clientRequestId: string | null;
  /** Client-only: optimistic insert not yet confirmed by the server. */
  pending?: boolean;
  failed?: string;
}

export interface OpsAttachment {
  id: string;
  issueCommentId: string | null;
  contentType: string;
  byteSize: number;
  originalFilename: string | null;
  /** Same-origin URL (through the passthrough) to open the file. */
  url: string;
}

/** A document kept on the ticket itself in Paperclip (plan, report…). `body` only when fetched by key. */
export interface OpsDocument {
  key: string;
  title: string | null;
  format: string;
  updatedAt: string | null;
  body?: string;
}
export interface OpsWorkProduct {
  id: string;
  title: string;
  type: string;
  url: string | null;
  status: string;
  summary: string | null;
}

export type OpsRunStatus = 'queued' | 'scheduled_retry' | 'running' | 'succeeded' | 'interrupted' | 'failed' | 'cancelled' | 'timed_out';

export interface OpsRun {
  id: string;
  agentId: string;
  status: OpsRunStatus | string;
  invocationSource: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string | null;
  error: string | null;
  /** Final answer extracted from resultJson / excerpts, when the run has one. */
  resultText: string | null;
  issueId: string | null;
}

export type TranscriptEntry =
  | { kind: 'assistant'; ts: string; text: string }
  | { kind: 'thinking'; ts: string; text: string }
  | { kind: 'user'; ts: string; text: string }
  | { kind: 'tool'; ts: string; name: string; input: string; output: string | null; isError: boolean; id: string | null }
  | { kind: 'result'; ts: string; text: string; isError: boolean }
  | { kind: 'system'; ts: string; text: string }
  | { kind: 'stderr'; ts: string; text: string };

export interface OpsRunLog {
  content: string;
  nextOffset: number | null;
}

export interface OpsApproval {
  id: string;
  companyId: string;
  type: string;
  status: string;
  requestedByAgentId: string | null;
  payload: Record<string, unknown>;
  decisionNote: string | null;
  createdAt: string;
}

/** Paperclip issue thread interaction (packages/shared/src/types/issue.ts, IssueThreadInteractionBase). */
export type OpsInteractionKind = 'suggest_tasks' | 'ask_user_questions' | 'request_confirmation' | 'request_checkbox_confirmation' | 'request_item_verdicts' | 'connection_intent';
export type OpsInteractionStatus = 'pending' | 'accepted' | 'rejected' | 'answered' | 'cancelled' | 'expired' | 'failed';

export interface OpsInteraction {
  id: string;
  issueId: string;
  kind: OpsInteractionKind | string;
  status: OpsInteractionStatus | string;
  title: string | null;
  summary: string | null;
  createdByAgentId: string | null;
  resolvedByUserId: string | null;
  resolvedByAgentId: string | null;
  createdAt: string;
  resolvedAt: string | null;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
}

export interface QuestionAnswer {
  questionId: string;
  optionIds: string[];
  otherText?: string;
}

/** A pending interaction waiting on the board somewhere in the company (from the attention feed). */
export interface OpsPending {
  interactionId: string;
  kind: string;
  issueId: string;
  issueKey: string | null;
  issueTitle: string | null;
  title: string | null;
  firstQuestion: string | null;
  createdByAgentId: string | null;
  createdAt: string;
}

export interface OpsBadges {
  inbox: number;
  approvals: number;
  failedRuns: number;
}

export interface NewIssueInput {
  title: string;
  description: string;
  projectId: string | null;
  parentId: string | null;
  assigneeAgentId: string | null;
}

export interface IssuePatch {
  status?: Stage;
  title?: string;
  projectId?: string | null;
  parentId?: string | null;
  assigneeAgentId?: string | null;
  assigneeUserId?: string | null;
}

/** Something changed on the server: panels refetch what they show. */
export interface OpsLiveEvent {
  kind: 'issue' | 'agent' | 'run' | 'run-log' | 'approval' | 'other';
  issueId?: string | null;
  agentId?: string | null;
  runId?: string | null;
  /** activity.logged: Paperclip's action, e.g. "issue.comment_added". */
  action?: string | null;
  /** run-log only: the raw chunk so an open transcript can stream without refetching. */
  chunk?: { ts: string; stream: string; chunk: string };
}

export class OpsError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
    this.name = 'OpsError';
  }
}

export interface OpsApi {
  readonly kind: 'mock' | 'real';
  session(): Promise<OpsSession | null>;
  agent(id: string): Promise<OpsAgent>;
  agentIssues(companyId: string, agentId: string): Promise<OpsIssue[]>;
  agentRuns(companyId: string, agentId: string, limit?: number): Promise<OpsRun[]>;
  pauseAgent(id: string): Promise<OpsAgent>;
  resumeAgent(id: string): Promise<OpsAgent>;
  wakeAgent(id: string): Promise<void>;
  /** Changes ONLY adapterConfig.model (server-side shallow merge; see api.ts). */
  setAgentModel(id: string, model: string): Promise<OpsAgent>;
  issue(id: string): Promise<OpsIssue>;
  comments(issueId: string): Promise<OpsComment[]>;
  attachments(issueId: string): Promise<OpsAttachment[]>;
  documents(issueId: string): Promise<OpsDocument[]>;
  document(issueId: string, key: string): Promise<OpsDocument>;
  workProducts(issueId: string): Promise<OpsWorkProduct[]>;
  addComment(issueId: string, body: string, clientRequestId: string): Promise<OpsComment>;
  createIssue(companyId: string, input: NewIssueInput): Promise<OpsIssue>;
  updateIssue(id: string, patch: IssuePatch): Promise<OpsIssue>;
  issueRuns(issueId: string): Promise<OpsRun[]>;
  run(runId: string): Promise<OpsRun>;
  runLog(runId: string, offset: number): Promise<OpsRunLog>;
  inbox(companyId: string): Promise<OpsIssue[]>;
  approvals(companyId: string): Promise<OpsApproval[]>;
  decideApproval(id: string, decision: 'approve' | 'reject', note: string): Promise<OpsApproval>;
  badges(companyId: string): Promise<OpsBadges>;
  interactions(issueId: string): Promise<OpsInteraction[]>;
  respondInteraction(issueId: string, interactionId: string, answers: QuestionAnswer[]): Promise<OpsInteraction>;
  acceptInteraction(issueId: string, interactionId: string, selectedOptionIds?: string[]): Promise<OpsInteraction>;
  rejectInteraction(issueId: string, interactionId: string, reason: string): Promise<OpsInteraction>;
  /** Pending interactions addressed to the board across the company. */
  pending(companyId: string): Promise<OpsPending[]>;
  /** Live channel for one company. Returns an unsubscribe function; `onState` reports whether it is connected. */
  live(companyId: string, onEvent: (e: OpsLiveEvent) => void, onState: (connected: boolean) => void): () => void;
}
