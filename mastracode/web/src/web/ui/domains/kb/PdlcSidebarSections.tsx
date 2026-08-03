/**
 * pdlc-studio's sidebar seam contents (ticket 14, G5 + G10): everything the
 * stock `<Sidebar />` used to branch inline on `isPdlcEnabled()` — the
 * product switcher, the KB link (both moved out of `Sidebar.tsx` here, see
 * its `sections` prop comment), the Discoveries section (server-derived
 * phase chips), and the five-state sync badge.
 *
 * Self-gating: `isPdlcEnabled()` is read at CALL TIME (render), never
 * module scope — `Sidebar.tsx` renders this unconditionally via its
 * `sections` prop, and config only lands on `window` before `main.tsx` runs
 * in practice, never guaranteed by ordering. Returns `null` outright when
 * the fold isn't enabled, so the stock surface renders zero pdlc content.
 */
import { StatusBadge } from '@mastra/playground-ui/components/StatusBadge';
import { Txt } from '@mastra/playground-ui/components/Txt';
import { BookOpen } from 'lucide-react';
import { Link } from 'react-router';

import type { KbDiscovery } from '../../../../shared/api/types';
import { useKbDiscoveries, useKbSync } from '../../../../shared/hooks/use-kb';
import { getRuntimeConfig, isPdlcEnabled } from '../../runtime-config';
import { ProductSwitcher, useActiveProjectContext } from '../workspaces';
import { selectedProductMount } from '../workspaces/services/projects';
import { discoveryKbPath } from './kb-links';
import { deriveSyncBadge, type SyncBadgeVariant } from './sync-badge';

export function PdlcSidebarSections() {
  if (!isPdlcEnabled()) return null;

  return (
    <div className="flex flex-col gap-4">
      <ProductSwitcher />
      <KbLink />
      <DiscoveriesSection />
      <SyncBadge />
    </div>
  );
}

/**
 * Minimal pdlc-studio-only nav link to the KB page (ticket 12). Moved from
 * `Sidebar.tsx` here per ticket 14 — the stock sidebar no longer branches on
 * `isPdlcEnabled()` at all.
 */
function KbLink() {
  return (
    <Link
      to="/kb"
      className="flex h-9 items-center gap-2 rounded px-1.5 text-ui-sm text-icon4 no-underline hover:bg-surface2 hover:text-icon6"
    >
      <BookOpen size={15} />
      Knowledge Base
    </Link>
  );
}

/**
 * Mirrors `KbPage`/`ProductSwitcher`'s own active-mount derivation
 * (`selectedProductMount(activeProject) ?? pdlc.activeMount`) so the
 * Discoveries section always reflects whichever product is currently
 * selected, not the boot-time default mount.
 */
function DiscoveriesSection() {
  const { activeProject } = useActiveProjectContext();
  const pdlc = getRuntimeConfig().pdlc;
  const mount = (activeProject ? selectedProductMount(activeProject) : undefined) ?? pdlc?.activeMount;

  const discoveries = useKbDiscoveries(mount);

  if (!pdlc) return null;

  // Phase is only derived for charting|active|parked — resolved/abandoned
  // discoveries have no phase and are never shown here (their thread is
  // done; nothing for the PM to track).
  const visible = (discoveries.data ?? []).filter(
    (d): d is KbDiscovery => d.status === 'charting' || d.status === 'active' || d.status === 'parked',
  );

  if (discoveries.isPending || visible.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <Txt as="span" variant="ui-xs" className="px-1 text-icon3 uppercase tracking-wide">
        Discoveries
      </Txt>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {visible.map(discovery => (
          <DiscoveryRow key={discovery.path} discovery={discovery} mount={mount ?? pdlc.repoRoot} repoRoot={pdlc.repoRoot} />
        ))}
      </ul>
    </div>
  );
}

function DiscoveryRow({ discovery, mount, repoRoot }: { discovery: KbDiscovery; mount: string; repoRoot: string }) {
  // 'parked' overrides the derived phase both when the discovery's own
  // status is parked and when its frontier is exhausted (no open questions
  // left, even though status hasn't caught up yet) — the checker never
  // flips status to parked itself (ticket 03).
  const chipLabel = discovery.status === 'parked' || discovery.frontier_exhausted ? 'parked' : (discovery.phase ?? 'parked');
  const kbPath = discoveryKbPath(discovery.path, mount, repoRoot);
  const title = discoveryTitle(discovery.path);

  return (
    <li>
      <Link
        to={`/kb/${kbPath}`}
        className="flex items-center justify-between gap-2 rounded px-1.5 py-1 text-ui-sm text-icon4 no-underline hover:bg-surface2 hover:text-icon6"
      >
        <span className="truncate">{title}</span>
        <StatusBadge variant="info" size="sm">
          {chipLabel}
        </StatusBadge>
      </Link>
    </li>
  );
}

/** `discovery/discovery.md` -> `discovery` — the discovery dir's own name, since the doc has no display title of its own here. */
function discoveryTitle(path: string): string {
  const segments = path.split('/');
  const dir = segments[segments.length - 2];
  return dir ?? path;
}

const BADGE_VARIANT: Record<SyncBadgeVariant, 'success' | 'warning' | 'error' | 'neutral'> = {
  green: 'success',
  amber: 'warning',
  red: 'error',
  grey: 'neutral',
};

/**
 * Five-state sync badge (issue 10 §7's PM-language copy, verbatim — see
 * `deriveSyncBadge`). `role="status" aria-live="polite"` mirrors
 * `SidebarFooter`'s own connection-status row.
 */
function SyncBadge() {
  const sync = useKbSync();
  if (sync.isPending) return null;

  const badge = deriveSyncBadge(sync.data ?? null);

  return (
    <div
      role="status"
      aria-live="polite"
      data-needs-attention={badge.needsAttention ? 'true' : undefined}
      className={`flex items-center gap-2 rounded px-1.5 py-1 text-ui-sm ${badge.needsAttention ? 'font-medium text-error' : 'text-icon3'}`}
    >
      <StatusBadge variant={BADGE_VARIANT[badge.variant]} withDot pulse={badge.pulse} size="sm">
        {badge.message}
      </StatusBadge>
    </div>
  );
}
