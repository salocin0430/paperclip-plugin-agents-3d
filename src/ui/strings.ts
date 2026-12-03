// The handful of strings the always-loaded entry needs (sidebar link, widget, loading states). The full
// dictionary lives in the lazily loaded app so the entry stays a few kilobytes.
type Key = "title" | "agents" | "working" | "open" | "open3d" | "error" | "loading" | "loadError" | "retry";

const en: Record<Key, string> = {
  title: "Agents 3D",
  agents: "agents",
  working: "working now",
  open: "open tickets",
  open3d: "Open the 3D view",
  error: "Could not load the summary.",
  loading: "Loading the 3D world…",
  loadError: "Could not load the 3D view.",
  retry: "Retry",
};

const es: Record<Key, string> = {
  title: "Agentes 3D",
  agents: "agentes",
  working: "trabajando ahora",
  open: "tickets abiertos",
  open3d: "Abrir la vista 3D",
  error: "No se pudo cargar el resumen.",
  loading: "Cargando el mundo 3D…",
  loadError: "No se pudo cargar la vista 3D.",
  retry: "Reintentar",
};

/** Same storage key and detection as the app's i18n module. */
export function entryLocale(): "en" | "es" {
  try {
    const saved = window.localStorage.getItem("agents3d.locale");
    if (saved === "en" || saved === "es") return saved;
  } catch {
    /* storage blocked */
  }
  const langs = typeof navigator !== "undefined" ? [...(navigator.languages ?? []), navigator.language] : [];
  return langs.some((l) => /^es\b/i.test(l ?? "")) ? "es" : "en";
}

export function s(key: Key): string {
  return (entryLocale() === "es" ? es : en)[key];
}
