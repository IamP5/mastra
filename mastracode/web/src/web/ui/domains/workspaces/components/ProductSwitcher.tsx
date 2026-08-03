import { Txt } from '@mastra/playground-ui/components/Txt';
import { useQueryClient } from '@tanstack/react-query';
import { House, Package } from 'lucide-react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';

import { queryKeys } from '../../../../../shared/api/keys';
import { getRuntimeConfig, isPdlcEnabled } from '../../../runtime-config';
import { AGENT_CONTROLLER_ID } from '../../chat/services/constants';
import { useActiveProjectContext } from '../context/ActiveProjectProvider';
import { deriveProjectPath } from '../hooks/useWorkspaces';
import { selectedProductMount, selectProduct } from '../services/projects';

/**
 * pdlc-studio only (ticket 15, G11): sidebar section that switches the
 * product/value-stream axis for the active project — a client-side
 * selection on the project record (`selectedProductPath`), exactly like the
 * GitHub-project worktree switcher. Deliberately small and replaceable, same
 * precedent as `KbLink` in `Sidebar.tsx`; the G5 sidebar sections prop
 * (ticket 14) is a separate concern.
 *
 * Renders only when pdlc is enabled AND the active project is the one bound
 * to the repo root — any other project (including GitHub projects) is
 * unaffected, matching `deriveProjectPath`'s gate.
 */
export function ProductSwitcher() {
  const { activeProject, resourceId } = useActiveProjectContext();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  if (!isPdlcEnabled()) return null;
  const pdlc = getRuntimeConfig().pdlc;
  if (!pdlc || !activeProject || activeProject.source === 'github' || !activeProject.path) return null;
  if (activeProject.path.replace(/\/+$/, '') !== pdlc.repoRoot.replace(/\/+$/, '')) return null;

  // Product list is derived solely from bundle discovery (server-side
  // frontmatter scan, surfaced as `RuntimeConfig.pdlc.mounts`) — never from a
  // config file or a fetch here.
  const products = pdlc.mounts.filter(mount => mount.kind === 'product');
  const selectedPath = selectedProductMount(activeProject) ?? pdlc.activeMount;

  const select = (path: string) => {
    const updated = selectProduct(activeProject, path);
    const projectPath = deriveProjectPath(updated);
    void queryClient.invalidateQueries({ queryKey: queryKeys.projects() });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.agentControllerThreads(AGENT_CONTROLLER_ID, resourceId, projectPath),
    });
    // A stale thread route from the previous scope must not survive the
    // switch — sessions are scoped per mount, so an old thread id no longer
    // resolves against the new scope's session.
    void navigate('/new');
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between px-1">
        <Txt as="span" variant="ui-xs" className="text-icon3 uppercase tracking-wide">
          Product
        </Txt>
      </div>
      <div className="flex flex-col gap-1">
        <ProductRow
          label={`⌂ ${activeProject.name} (all products)`}
          icon={<House size={13} />}
          active={selectedPath === pdlc.repoRoot}
          onSelect={() => select(pdlc.repoRoot)}
        />
        {products.map(product => (
          <ProductRow
            key={product.path}
            label={productLabel(product.path, pdlc.repoRoot)}
            icon={<Package size={13} />}
            active={selectedPath === product.path}
            onSelect={() => select(product.path)}
          />
        ))}
      </div>
    </div>
  );
}

/** `path` minus the `repoRoot + '/'` prefix — pure string ops, no `node:path` in the SPA. */
function productLabel(path: string, repoRoot: string): string {
  const prefix = `${repoRoot.replace(/\/+$/, '')}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

function ProductRow({
  label,
  icon,
  active,
  onSelect,
}: {
  label: string;
  icon: ReactNode;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'true' : undefined}
      disabled={active}
      onClick={onSelect}
      title={label}
      className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition ${active ? 'bg-surface4 text-icon6' : 'text-icon3 hover:bg-surface3 hover:text-icon5'} disabled:cursor-default`}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}
