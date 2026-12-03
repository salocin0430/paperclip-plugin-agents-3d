// Tiny i18n: English (default) and Spanish. Keys are flat strings; `{name}` placeholders are replaced
// verbatim (callers escape untrusted values before passing them into HTML labels).
import { create } from 'zustand';

export type Locale = 'en' | 'es';
export const LOCALES: Locale[] = ['en', 'es'];
type Dict = Record<string, string>;

const en: Dict = {
  'lang.en': 'English',
  'lang.es': 'Español',

  'common.loading': 'Loading…',
  'common.close': 'Close',
  'common.retry': 'Retry',
  'common.show': 'show',
  'common.hide': 'hide',
  'common.showMore': 'Show more ({n})',
  'common.showLess': 'Show less',
  'common.openInPaperclip': 'Open in Paperclip',

  'stage.backlog': 'Backlog',
  'stage.todo': 'To do',
  'stage.in_progress': 'In progress',
  'stage.in_review': 'In review',
  'stage.blocked': 'Blocked',
  'stage.done': 'Done',
  'stage.cancelled': 'Cancelled',

  'station.backlog': 'Letters by the mailbox',
  'station.todo': 'Gift shelf',
  'station.in_progress': 'On the desk',
  'station.in_review': 'Inspection table',
  'station.blocked': 'Frozen in ice',
  'station.done': 'Delivered (7 d)',

  'agentState.working': 'Working',
  'agentState.idle': 'Idle',
  'agentState.paused': 'Paused',
  'agentState.error': 'Error',

  'role.captain': 'Leadership',
  'role.supervisor': 'Leads & architecture',
  'role.inspector': 'QA & review',
  'role.designer': 'Design & research',
  'role.mechanic': 'Integration & ops',
  'role.builder': 'Engineering',
  'role.crew': 'Other roles',

  'theme.workshop': 'Forest workshop',
  'theme.treehouse': 'Treehouse office',
  'theme.cottage': 'Stone cottage',

  'time.auto': 'Auto',
  'time.day': 'Day',
  'time.dusk': 'Dusk',
  'time.night': 'Night',
  'speed.slow': 'Slow',
  'speed.normal': 'Normal',
  'speed.fast': 'Fast',
  'speed.paused': 'Paused',
  'quality.high': 'High',
  'quality.low': 'Low',

  'zone.meta': '{working} working · {open} open',
  'zone.campfire': 'Campfire · resting',
  'zone.general': 'Shared workshop',

  'valley.working': '{n}/{total} working',
  'valley.open': '{n} gifts to deliver',
  'valley.enter': 'Enter the village',
  'valley.hint': 'Tap a village to enter that company',
  'world.entering': 'Entering the company…',
  'world.noWebgl': 'Could not start the 3D view',
  'world.noWebglHint': 'This browser or device has no WebGL available. Try reloading or another browser.',

  'nav.label': 'Navigation',
  'nav.valley': 'Valley',
  'nav.valleyHint': 'All the companies you can access',

  'search.label': 'Search',
  'search.placeholder': 'Search ticket, agent…',
  'search.placeholderValley': 'Search company…',
  'search.none': 'No results',
  'search.project': 'Project',
  'search.company': 'Company',
  'search.openJourney': 'Open its journey',

  'status.demo': 'Demo data',
  'status.live': 'Live',
  'status.offline': 'Offline',
  'status.connecting': 'Connecting…',
  'status.reconnecting': 'Reconnecting…',

  'settings.title': 'View settings',
  'settings.short': 'View',
  'settings.time': 'Time of day',
  'settings.speed': 'Day speed',
  'settings.quality': 'Graphics quality',
  'settings.language': 'Language',
  'settings.reduce': 'Reduce motion',
  'settings.families': 'Ring each ticket family in one colour',
  'settings.fullscreen': 'Full screen',
  'settings.exitFullscreen': 'Exit full screen',

  'legend.button': 'Legend',
  'legend.title': 'Legend',
  'legend.giftsTitle': 'Every ticket is a gift · where it sits tells its stage',
  'legend.stage.backlog': 'a letter by the mailbox',
  'legend.stage.todo': 'on the shelf, ready to start',
  'legend.stage.in_progress': 'on the desk of whoever works on it (sparkling)',
  'legend.stage.in_review': 'on the inspection table, under the lantern',
  'legend.stage.blocked': 'frozen in ice, with an amber beacon',
  'legend.stage.done': 'rides the sleigh through the portal and waits under the tree (7 d)',
  'legend.stage.cancelled': 'melts into snow',
  'legend.forestTitle': 'The forest',
  'legend.forest': 'Each company is a village; each project an office (workshop, treehouse or cottage). Wrapping paper is the colour of its project. Idle agents rest by the campfire. A star marks a main ticket.',
  'legend.crewTitle': 'The crew (hat and ring colour = role)',
  'legend.trailsTitle': 'Light trails',
  'legend.trailFamily': 'ticket family (run order)',
  'legend.trailStages': "the ticket's own stages",
  'legend.trailAgents': 'agents involved',
  'legend.credits': 'Characters and props: Kenney (www.kenney.nl), CC0. Forest, offices, gifts and lights are procedural geometry.',

  'projects.working': '{n}/{total} agents working',
  'projects.workingNow': 'Agents working now',
  'projects.open': 'Open tickets',

  'ticker.title': 'Activity',
  'ticker.empty': 'Nothing moving right now. Each step of the tickets will show up here.',

  'hop.created': 'created the ticket',
  'hop.assignedTo': 'assigned it to {name}',
  'hop.unassigned': 'unassigned it',
  'hop.reassigned': 'changed the assignee',
  'hop.movedTo': 'moved it to {stage}',
  'hop.stageChanged': 'changed the stage',
  'hop.runStarted': 'started working',
  'hop.runFinished': 'finished a run',
  'hop.commented': 'commented',

  'timeline.earlier': 'Show {n} earlier steps ({hidden} hidden)',
  'timeline.runs': '{n} runs',
  'timeline.comments': '{n} comments',

  'family.summary': '{tickets} tickets · {agents} agents',
  'family.before': '{n} earlier',
  'family.otherAgent': 'Agent',
  'family.showAll': 'Show all {n} tickets of the family',
  'family.parents': 'Parent tickets',
  'family.subtask': 'subtask',
  'family.subtasks': 'Subtasks ({n})',

  'ticket.tab.journey': 'Journey',
  'ticket.tab.chat': 'Conversation',
  'ticket.tab.runs': 'Runs',
  'ticket.tab.actions': 'Actions',
  'ticket.tab.docs': 'Documents',
  'ops.waiting': 'Waiting for you',
  'ops.docs': 'Documents',
  'ops.companyDocs': 'Company documents',
  'ops.projectDocs': 'Project documents',
  'ops.newTask': 'New task',
  'ops.model': 'Model',
  'ops.dropHere': 'Drop to upload to the company documents',
  'ops.closeToast': 'Close notice',
  'ops.talk': 'Talk to the voice assistant',
  'ticket.notFound': 'Ticket not found.',
  'ticket.where': 'Where',
  'ticket.outOfScene': '(closed more than 7 days ago: not in the scene)',
  'ticket.assignee': 'Assignee',
  'ticket.nobody': 'Nobody',
  'ticket.workingNow': 'Working now',
  'ticket.updated': 'Updated',
  'ticket.familyTitle': 'Route of the work · ticket family',
  'ticket.journeyTitle': 'Ticket journey',
  'ticket.journeyError': 'Could not load the journey.',
  'ticket.noSteps': 'No steps recorded.',

  'chat.unavailable': 'The conversation is not available here.',
  'chat.noAccess': 'You do not have access to this conversation.',
  'chat.loadError': 'Could not load the conversation.',
  'chat.empty': 'No comments yet.',
  'chat.system': 'System',
  'chat.board': 'Board',
  'chat.placeholder': 'Reply to the agents on this ticket…',
  'chat.hint': 'Ctrl/⌘ + Enter to send · posted as you',
  'chat.send': 'Send',
  'chat.sending': 'Sending…',
  'chat.sendError': 'Could not send the comment.',
  'chat.sendErrorDetail': 'Could not send the comment: {detail}',

  'agent.notFound': 'Agent not found',
  'agent.uniform': 'Uniform',
  'agent.reportsTo': 'Reports to',
  'agent.team': 'Team',
  'agent.workingOn': 'Working on',
  'agent.workingElsewhere': 'A task outside this view.',
  'agent.resting': 'Nothing right now: resting by the campfire.',
  'agent.recentWork': 'Recent work',
  'agent.noWork': 'No assigned tickets.',
  'agent.recentRuns': 'Recent runs',

  'run.running': 'running',
  'run.queued': 'queued',
  'run.succeeded': 'succeeded',
  'run.failed': 'failed',
  'run.cancelled': 'cancelled',
  'run.timed_out': 'timed out',

  'project.notFound': 'Project not found',
  'project.byStage': 'Tickets by stage',
  'project.workingNow': 'Working now ({n})',
  'project.nobody': 'Nobody in this office right now.',
  'project.tickets': 'Tickets ({n})',
  'project.noTickets': 'This project has no open tickets.',

  'panel.grow': 'Expand panel',
  'panel.shrink': 'Shrink panel',

  'tree.collapse': 'Collapse {key}',
  'tree.expand': 'Expand {key}: {n} subtasks',
  'tree.main': 'Main ticket',
  'tree.level': 'Level {n}',
  'tree.notLoaded': 'not loaded',
  'tree.parentNotLoaded': 'parent · not loaded yet',
  'tree.closed': 'closed',
  'tree.filter': 'List filter',
  'tree.mode.main': 'Main only',
  'tree.mode.all': 'All',
  'tree.mode.open': 'With open subtasks',
  'tree.counts': '{main} main · {sub} subtasks',
  'tree.empty': 'Nothing to show.',
  'tree.sumDone': '{done}/{total} done',
  'tree.sumBlocked': '{n} blocked',
  'tree.sumWorking': '{n} working',

  'error.noCompanies': 'Your Paperclip user does not have access to any company yet.',
  'error.signIn': 'Sign in to Paperclip to see this view. You only see the companies you have access to.',
  'error.connect': 'Could not reach the Paperclip API.',
  'error.company': 'Could not load this company.',

  'widget.title': 'Agents 3D',
  'widget.agents': 'agents',
  'widget.working': 'working now',
  'widget.open': 'open tickets',
  'widget.open3d': 'Open the 3D view',
  'widget.error': 'Could not load the summary.',
  'page.loading': 'Loading the 3D world…',
  'page.loadError': 'Could not load the 3D view.',
};

const es: Dict = {
  'common.loading': 'Cargando…',
  'common.close': 'Cerrar',
  'common.retry': 'Reintentar',
  'common.show': 'ver',
  'common.hide': 'ocultar',
  'common.showMore': 'Mostrar más ({n})',
  'common.showLess': 'Mostrar menos',
  'common.openInPaperclip': 'Abrir en Paperclip',

  'stage.backlog': 'Backlog',
  'stage.todo': 'Por hacer',
  'stage.in_progress': 'En curso',
  'stage.in_review': 'En revisión',
  'stage.blocked': 'Bloqueado',
  'stage.done': 'Hecho',
  'stage.cancelled': 'Cancelado',

  'station.backlog': 'Cartas junto al buzón',
  'station.todo': 'Estante de regalos',
  'station.in_progress': 'En el escritorio',
  'station.in_review': 'Mesa de inspección',
  'station.blocked': 'Atrapado en hielo',
  'station.done': 'Entregados (7 d)',

  'agentState.working': 'Trabajando',
  'agentState.idle': 'Libre',
  'agentState.paused': 'En pausa',
  'agentState.error': 'Con error',

  'role.captain': 'Dirección',
  'role.supervisor': 'Líderes y arquitectura',
  'role.inspector': 'QA y revisión',
  'role.designer': 'Diseño e investigación',
  'role.mechanic': 'Integración y operaciones',
  'role.builder': 'Desarrollo',
  'role.crew': 'Otros roles',

  'theme.workshop': 'Taller del bosque',
  'theme.treehouse': 'Oficina en la casa del árbol',
  'theme.cottage': 'Cabaña de piedra',

  'time.auto': 'Automático',
  'time.day': 'Día',
  'time.dusk': 'Atardecer',
  'time.night': 'Noche',
  'speed.slow': 'Lenta',
  'speed.normal': 'Normal',
  'speed.fast': 'Rápida',
  'speed.paused': 'Pausa',
  'quality.high': 'Alta',
  'quality.low': 'Baja',

  'zone.meta': '{working} trabajando · {open} abiertos',
  'zone.campfire': 'Fogata · descansando',
  'zone.general': 'Taller general',

  'valley.working': '{n}/{total} trabajando',
  'valley.open': '{n} regalos por entregar',
  'valley.enter': 'Entrar a la aldea',
  'valley.hint': 'Toca una aldea para entrar en la compañía',
  'world.entering': 'Entrando en la compañía…',
  'world.noWebgl': 'No se pudo iniciar la vista 3D',
  'world.noWebglHint': 'Este navegador o dispositivo no tiene WebGL. Prueba a recargar o con otro navegador.',

  'nav.label': 'Navegación',
  'nav.valley': 'Valle',
  'nav.valleyHint': 'Todas las compañías a las que tienes acceso',

  'search.label': 'Buscar',
  'search.placeholder': 'Buscar ticket, agente…',
  'search.placeholderValley': 'Buscar compañía…',
  'search.none': 'Sin resultados',
  'search.project': 'Proyecto',
  'search.company': 'Compañía',
  'search.openJourney': 'Abrir su recorrido',

  'status.demo': 'Datos de demostración',
  'status.live': 'En vivo',
  'status.offline': 'Sin conexión',
  'status.connecting': 'Conectando…',
  'status.reconnecting': 'Reconectando…',

  'settings.title': 'Ajustes de la vista',
  'settings.short': 'Vista',
  'settings.time': 'Hora del día',
  'settings.speed': 'Paso del tiempo',
  'settings.quality': 'Calidad gráfica',
  'settings.language': 'Idioma',
  'settings.reduce': 'Reducir animaciones',
  'settings.families': 'Un aro del mismo color por familia de tickets',
  'settings.fullscreen': 'Pantalla completa',
  'settings.exitFullscreen': 'Salir de pantalla completa',

  'legend.button': 'Leyenda',
  'legend.title': 'Leyenda',
  'legend.giftsTitle': 'Cada ticket es un regalo · dónde está dice su etapa',
  'legend.stage.backlog': 'carta junto al buzón',
  'legend.stage.todo': 'en el estante, listo para empezar',
  'legend.stage.in_progress': 'sobre el escritorio de quien lo trabaja (con destellos)',
  'legend.stage.in_review': 'en la mesa de inspección, bajo la linterna',
  'legend.stage.blocked': 'atrapado en hielo, con farol ámbar',
  'legend.stage.done': 'viaja en trineo por el portal y queda bajo el árbol (7 d)',
  'legend.stage.cancelled': 'se deshace en nieve',
  'legend.forestTitle': 'El bosque',
  'legend.forest': 'Cada compañía es una aldea; cada proyecto, una oficina (taller, casa del árbol o cabaña). El papel del regalo es el color de su proyecto. Quien no trabaja descansa junto a la fogata. La estrella marca un ticket principal.',
  'legend.crewTitle': 'El equipo (gorro y anillo de color = rol)',
  'legend.trailsTitle': 'Estelas de luz',
  'legend.trailFamily': 'familia del ticket (orden de ejecución)',
  'legend.trailStages': 'etapas del propio ticket',
  'legend.trailAgents': 'agentes implicados',
  'legend.credits': 'Personajes y adornos: Kenney (www.kenney.nl), CC0. El bosque, las oficinas, los regalos y las luces son geometría procedural.',

  'projects.working': '{n}/{total} agentes trabajando',
  'projects.workingNow': 'Agentes trabajando ahora',
  'projects.open': 'Tickets abiertos',

  'ticker.title': 'Actividad',
  'ticker.empty': 'Sin movimiento por ahora. Aquí aparecerá cada paso de los tickets.',

  'hop.created': 'creó el ticket',
  'hop.assignedTo': 'lo asignó a {name}',
  'hop.unassigned': 'quitó la asignación',
  'hop.reassigned': 'cambió la asignación',
  'hop.movedTo': 'lo movió a {stage}',
  'hop.stageChanged': 'cambió la etapa',
  'hop.runStarted': 'empezó a trabajar',
  'hop.runFinished': 'terminó una ejecución',
  'hop.commented': 'comentó',

  'timeline.earlier': 'Mostrar {n} pasos anteriores ({hidden} ocultos)',
  'timeline.runs': '{n} ejecuciones',
  'timeline.comments': '{n} comentarios',

  'family.summary': '{tickets} tickets · {agents} agentes',
  'family.before': '{n} anteriores',
  'family.otherAgent': 'Agente',
  'family.showAll': 'Ver los {n} tickets de la familia',
  'family.parents': 'Tickets principales de este',
  'family.subtask': 'subtarea',
  'family.subtasks': 'Subtareas ({n})',

  'ticket.tab.journey': 'Recorrido',
  'ticket.tab.chat': 'Conversación',
  'ticket.tab.runs': 'Ejecuciones',
  'ticket.tab.actions': 'Acciones',
  'ticket.tab.docs': 'Documentos',
  'ops.waiting': 'Esperando por ti',
  'ops.docs': 'Documentos',
  'ops.companyDocs': 'Documentos de la empresa',
  'ops.projectDocs': 'Documentos del proyecto',
  'ops.newTask': 'Nueva tarea',
  'ops.model': 'Modelo',
  'ops.dropHere': 'Suelta para subir a los documentos de la empresa',
  'ops.closeToast': 'Cerrar aviso',
  'ops.talk': 'Hablar con el asistente de voz',
  'ticket.notFound': 'No se encontró este ticket.',
  'ticket.where': 'Dónde está',
  'ticket.outOfScene': '(cerrado hace más de 7 días: fuera de la escena)',
  'ticket.assignee': 'Asignado a',
  'ticket.nobody': 'Nadie',
  'ticket.workingNow': 'Trabajando ahora',
  'ticket.updated': 'Actualizado',
  'ticket.familyTitle': 'Ruta del trabajo · familia de tickets',
  'ticket.journeyTitle': 'Recorrido del ticket',
  'ticket.journeyError': 'No se pudo cargar el recorrido.',
  'ticket.noSteps': 'Sin pasos registrados.',

  'chat.unavailable': 'La conversación no está disponible aquí.',
  'chat.noAccess': 'No tienes acceso a esta conversación.',
  'chat.loadError': 'No se pudo cargar la conversación.',
  'chat.empty': 'Todavía no hay comentarios.',
  'chat.system': 'Sistema',
  'chat.board': 'Board',
  'chat.placeholder': 'Responde a los agentes de este ticket…',
  'chat.hint': 'Ctrl/⌘ + Enter para enviar · se publica a tu nombre',
  'chat.send': 'Enviar',
  'chat.sending': 'Enviando…',
  'chat.sendError': 'No se pudo enviar el comentario.',
  'chat.sendErrorDetail': 'No se pudo enviar el comentario: {detail}',

  'agent.notFound': 'Agente no encontrado',
  'agent.uniform': 'Uniforme',
  'agent.reportsTo': 'Reporta a',
  'agent.team': 'Equipo',
  'agent.workingOn': 'Trabajando en',
  'agent.workingElsewhere': 'Una tarea fuera de esta vista.',
  'agent.resting': 'Nada ahora mismo: descansa junto a la fogata.',
  'agent.recentWork': 'Trabajo reciente',
  'agent.noWork': 'Sin tickets asignados.',
  'agent.recentRuns': 'Ejecuciones recientes',

  'run.running': 'en curso',
  'run.queued': 'en cola',
  'run.succeeded': 'correcta',
  'run.failed': 'fallida',
  'run.cancelled': 'cancelada',
  'run.timed_out': 'agotó el tiempo',

  'project.notFound': 'Proyecto no encontrado',
  'project.byStage': 'Tickets por etapa',
  'project.workingNow': 'Trabajando ahora ({n})',
  'project.nobody': 'Nadie en esta oficina en este momento.',
  'project.tickets': 'Tickets ({n})',
  'project.noTickets': 'Este proyecto no tiene tickets abiertos.',

  'panel.grow': 'Ampliar panel',
  'panel.shrink': 'Reducir panel',

  'tree.collapse': 'Contraer {key}',
  'tree.expand': 'Desplegar {key}: {n} subtareas',
  'tree.main': 'Ticket principal',
  'tree.level': 'Nivel {n}',
  'tree.notLoaded': 'sin cargar',
  'tree.parentNotLoaded': 'principal · no cargada todavía',
  'tree.closed': 'cerrada',
  'tree.filter': 'Filtro de la lista',
  'tree.mode.main': 'Solo principales',
  'tree.mode.all': 'Todas',
  'tree.mode.open': 'Con hijas abiertas',
  'tree.counts': '{main} principales · {sub} subtareas',
  'tree.empty': 'Nada que mostrar.',
  'tree.sumDone': '{done}/{total} hechas',
  'tree.sumBlocked': '{n} bloqueadas',
  'tree.sumWorking': '{n} trabajando',

  'error.noCompanies': 'Tu usuario de Paperclip todavía no tiene acceso a ninguna compañía.',
  'error.signIn': 'Inicia sesión en Paperclip para ver esta vista. Solo verás las compañías a las que tienes acceso.',
  'error.connect': 'No se pudo contactar con la API de Paperclip.',
  'error.company': 'No se pudo cargar esta compañía.',

  'widget.title': 'Agentes 3D',
  'widget.agents': 'agentes',
  'widget.working': 'trabajando ahora',
  'widget.open': 'tickets abiertos',
  'widget.open3d': 'Abrir la vista 3D',
  'widget.error': 'No se pudo cargar el resumen.',
  'page.loading': 'Cargando el mundo 3D…',
  'page.loadError': 'No se pudo cargar la vista 3D.',
};

export const DICTS: Record<Locale, Dict> = { en, es };

const STORAGE_KEY = 'agents3d.locale';

export function detectLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'es') return saved;
  } catch {
    /* storage blocked */
  }
  const langs = typeof navigator !== 'undefined' ? [...(navigator.languages ?? []), navigator.language] : [];
  return langs.some((l) => /^es\b/i.test(l ?? '')) ? 'es' : 'en';
}

export const useLocale = create<{ locale: Locale }>(() => ({ locale: typeof window === 'undefined' ? 'en' : detectLocale() }));

export function getLocale(): Locale {
  return useLocale.getState().locale;
}

export function setLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    /* storage blocked */
  }
  useLocale.setState({ locale });
}

/** Translate `key`; unknown keys fall back to English, then to `fallback`, then to the key itself. */
export function t(key: string, vars?: Record<string, string | number>, fallback?: string): string {
  const locale = getLocale();
  let s = DICTS[locale][key] ?? en[key] ?? fallback ?? key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
  return s;
}

export const stageLabel = (stage: string): string => t(`stage.${stage}`);
