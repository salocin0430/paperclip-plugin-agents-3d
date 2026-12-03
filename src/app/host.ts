// What the embedding page (the Paperclip plugin slot, or the standalone demo) provides to the app.
import type { ComponentType } from 'react';
import type { OpsApi } from './ops/api';

export interface HostBridge {
  /** Absolute href for a Paperclip path such as `/issues/ACME-12` (company prefix added by the host). */
  href?: (path: string) => string;
  /** Navigate the host SPA (no reload). */
  navigate?: (path: string) => void;
  /** Host markdown renderer (sanitised by Paperclip). Without it, comments render as plain text. */
  Markdown?: ComponentType<{ content: string; className?: string }>;
  /** Shows the reply composer. Paperclip still authorises every write. */
  canWrite: boolean;
  ops: OpsApi | null;
}

export const host: HostBridge = { canWrite: false, ops: null };

export function configureHost(next: Partial<HostBridge>): void {
  Object.assign(host, next);
}
