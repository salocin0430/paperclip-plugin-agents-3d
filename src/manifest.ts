import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";
import { EXPORT_NAMES, PAGE_ROUTE, PLUGIN_ID, PLUGIN_VERSION, SLOT_IDS } from "./constants.js";

/**
 * UI-only plugin. It asks for no data capabilities at all: the page reads and writes through
 * Paperclip's own REST API with the signed-in viewer's session, so the host's normal
 * authorization decides which companies, agents and issues each viewer can see or change.
 */
const manifest: PaperclipPluginManifestV1 = {
  id: PLUGIN_ID,
  apiVersion: 1,
  version: PLUGIN_VERSION,
  displayName: "Agents 3D",
  description:
    "A live low-poly 3D world of your company: agents work at their desks, tickets travel between them as gifts, and you can follow a ticket's journey or reply to an agent from the scene.",
  author: "paperclip-plugin-agents-3d contributors",
  categories: ["ui"],
  capabilities: ["ui.page.register", "ui.sidebar.register", "ui.dashboardWidget.register"],
  // Optional companion services (documents, workspace, deliverables, CAD viewers, voice). Leave empty to
  // hide those features; everything else works with Paperclip alone. See docs/SERVICES.md.
  instanceConfigSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      servicesBaseUrl: {
        type: "string",
        title: "Companion services base URL",
        description:
          "Origin of the optional documents + voice services (for example https://services.example.com). They must allow this Paperclip origin (CORS with credentials) and check the viewer's Paperclip session. Leave empty to hide documents, uploads, workspace, deliverables, CAD viewers, voice and dictation.",
        default: "",
      },
    },
  },
  entrypoints: {
    worker: "./dist/worker.js",
    ui: "./dist/ui",
  },
  ui: {
    slots: [
      {
        type: "page",
        id: SLOT_IDS.page,
        displayName: "Agents 3D",
        exportName: EXPORT_NAMES.page,
        routePath: PAGE_ROUTE,
      },
      {
        type: "sidebar",
        id: SLOT_IDS.sidebar,
        displayName: "Agents 3D",
        exportName: EXPORT_NAMES.sidebar,
      },
      {
        type: "dashboardWidget",
        id: SLOT_IDS.dashboardWidget,
        displayName: "Agents 3D",
        exportName: EXPORT_NAMES.dashboardWidget,
      },
    ],
  },
};

export default manifest;
