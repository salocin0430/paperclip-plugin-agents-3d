/** Stable plugin key. Paperclip also serves the UI bundle at `/_plugins/<PLUGIN_ID>/ui/*`. */
export const PLUGIN_ID = "agents-3d";
/** Kept in sync with package.json by `tests/manifest.spec.ts`. */
export const PLUGIN_VERSION = "0.1.0";
/** Company route: `/:companyPrefix/agents-3d`. Not in Paperclip's reserved route list. */
export const PAGE_ROUTE = "agents-3d";

export const SLOT_IDS = {
  page: "agents-3d-page",
  sidebar: "agents-3d-sidebar-link",
  dashboardWidget: "agents-3d-dashboard-widget",
} as const;

export const EXPORT_NAMES = {
  page: "Agents3DPage",
  sidebar: "Agents3DSidebarLink",
  dashboardWidget: "Agents3DDashboardWidget",
} as const;
