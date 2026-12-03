// The 3D app as one React component. Loaded lazily by the plugin page (src/ui) or by the standalone demo.
// React comes from the host at runtime (see scripts/build.mjs: react is aliased to the host bridge).
import { Component, useEffect, useLayoutEffect, type ReactNode } from 'react';
import { configureSource } from './data/source';
import { configureHost, type HostBridge } from './host';
import { t, useLocale } from './i18n';
import { createRealOps, type OpsApi } from './ops/api';
import World from './scene/World';
import { startUrlSync, storeHooks, useStore } from './state/store';
import type { CompanySummary } from './types';
import Hud from './ui/Hud';
import { flags, isMobile, setAssetBase } from './util/env';
import baseCss from './styles.css';
import pluginCss from './styles-plugin.css';

const css = `${baseCss}\n${pluginCss}`;

export interface Agents3DAppProps {
  /** Company to open (the host's current company). null = the valley of every accessible company. */
  companyId: string | null;
  /** Invented demo data instead of the Paperclip API. */
  demo?: boolean;
  /** URL of the plugin's UI folder (models are loaded from `<assetBase>models/`). */
  assetBase: string;
  host?: Partial<Omit<HostBridge, 'ops'>>;
  /** Move the host to another company's page (valley → village). Return true if handled. */
  onNavigateCompany?: (c: CompanySummary) => boolean;
  /** Paperclip API base (default `/api`). */
  apiBase?: string;
}

const STYLE_ID = 'agents-3d-styles';

/** Demo operations live in the demo chunk with the simulator: real viewers never download either. */
function lazyDemoOps(): OpsApi {
  const ops = import('./ops/demo').then((m) => m.createDemoOps());
  return {
    comments: (k) => ops.then((o) => o.comments(k)),
    addComment: (k, b) => ops.then((o) => o.addComment(k, b)),
    agentWork: (c, a) => ops.then((o) => o.agentWork(c, a)),
    agentRuns: (c, a) => ops.then((o) => o.agentRuns(c, a)),
  };
}

function injectStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = css;
  document.head.appendChild(el);
}

class SceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(err: unknown) {
    console.error('[agents-3d] scene error', err);
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="fatal">
          <b>{t('world.noWebgl')}</b>
          <span>{t('world.noWebglHint')}</span>
        </div>
      );
    }
    return this.props.children;
  }
}

export function Agents3DApp(props: Agents3DAppProps) {
  const demo = !!(props.demo || flags.demo);
  const locale = useLocale((s) => s.locale);

  useLayoutEffect(() => {
    injectStyles();
    setAssetBase(props.assetBase);
    configureSource({ demo, seed: flags.seed, frozen: flags.freeze, apiBase: props.apiBase });
    configureHost({
      ...props.host,
      canWrite: props.host?.canWrite ?? true,
      ops: demo ? lazyDemoOps() : createRealOps(props.apiBase),
    });
    storeHooks.navigateCompany = props.onNavigateCompany ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo, props.assetBase, props.apiBase]);

  useEffect(() => {
    const stop = startUrlSync();
    void useStore.getState().boot({ companyId: props.companyId });
    return () => {
      stop();
      useStore.getState().teardown();
    };
  }, [props.companyId, demo]);

  // A language switch remounts the scene so baked labels pick up the new strings.
  return (
    <div className={`app${isMobile ? ' mobile' : ''}`} key={locale} lang={locale}>
      <SceneBoundary>
        <World />
      </SceneBoundary>
      <Hud />
    </div>
  );
}

export default Agents3DApp;
