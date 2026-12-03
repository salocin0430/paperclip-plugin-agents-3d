import type { CompanySnapshot, CompanySummary, LiveEvent, TicketJourney } from '../types';

export type LinkStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface DataSource {
  readonly kind: 'demo' | 'real';
  listCompanies(): Promise<CompanySummary[]>;
  getSnapshot(companyId: string): Promise<CompanySnapshot>;
  /** Live updates for one company. Returns an unsubscribe function. */
  subscribe(companyId: string, onEvent: (e: LiveEvent) => void, onStatus: (s: LinkStatus) => void): () => void;
  getJourney(ticketKey: string, companyId?: string): Promise<TicketJourney>;
}

export interface SourceConfig {
  demo: boolean;
  /** Demo only: seed and frozen simulator (reproducible screenshots). */
  seed?: number;
  frozen?: boolean;
  /** Real only: API base (default `/api`). */
  apiBase?: string;
  pollMs?: number;
}

let config: SourceConfig = { demo: false };
let instance: Promise<DataSource> | null = null;

/** Called once by the mount code before the store boots. Changing the mode resets the source. */
export function configureSource(next: SourceConfig): void {
  if (instance && next.demo === config.demo && next.apiBase === config.apiBase) {
    config = next;
    return;
  }
  config = next;
  instance = null;
}

export function sourceConfig(): SourceConfig {
  return config;
}

/** The demo simulator is code-split so production viewers never download it. */
export function getDataSource(): Promise<DataSource> {
  if (!instance) {
    instance = config.demo
      ? import('./mock').then((m) => m.createMockSource(config.seed ?? 7, !!config.frozen))
      : import('./real').then((m) => m.createRealSource({ base: config.apiBase, pollMs: config.pollMs }));
  }
  return instance;
}
