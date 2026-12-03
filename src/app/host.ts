// What the embedding page (the Paperclip plugin slot, or the standalone demo) provides to the app.
import type { ComponentType } from 'react';

export interface HostBridge {
  /** Absolute href for a Paperclip path such as `/issues/ACME-12` (company prefix added by the host). */
  href?: (path: string) => string;
  /** Navigate the host SPA (no reload). */
  navigate?: (path: string) => void;
  /** Host markdown renderer (sanitised by Paperclip). Without it, comments render as plain text. */
  Markdown?: ComponentType<{ content: string; className?: string }>;
  /** Shows the actions (composer, status, answers). Paperclip still authorises every write. */
  canWrite: boolean;
  /**
   * Base URL of the optional companion services (documents/files and the voice relay), e.g.
   * `https://services.example.com`. Unset = documents, workspace, deliverables, CAD and voice are hidden.
   */
  servicesBase?: string | null;
}

export const host: HostBridge = { canWrite: false };

export function configureHost(next: Partial<HostBridge>): void {
  Object.assign(host, next);
}
