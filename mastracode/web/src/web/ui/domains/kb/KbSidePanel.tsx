import { Button } from '@mastra/playground-ui/components/Button';
import { Txt } from '@mastra/playground-ui/components/Txt';
import { X } from 'lucide-react';

import { KbDocView } from './KbDocView';
import { useKbPanel } from './kb-panel-context';

/**
 * The split-workbench panel body (ticket 13, criteria 1+3): a slim header
 * (open doc path + close button) over `KbDocView`, with `onNavigate` wired
 * to `openDoc` so internal `.md` links swap the doc in place — navigation
 * stays inside the panel, the chat route never changes.
 */
export function KbSidePanel() {
  const { docPath, mount, openDoc, close } = useKbPanel();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border1 px-3 py-2">
        <Txt as="span" variant="ui-sm" font="mono" className="min-w-0 flex-1 truncate text-icon4">
          {docPath ?? 'Knowledge base'}
        </Txt>
        <Button variant="ghost" size="icon-sm" aria-label="Close document panel" onClick={close}>
          <X size={14} />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <KbDocView docPath={docPath ?? undefined} mount={mount} onNavigate={openDoc} />
      </div>
    </div>
  );
}
