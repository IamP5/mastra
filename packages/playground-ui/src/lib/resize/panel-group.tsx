import type { GroupProps } from 'react-resizable-panels';
import { Group, Panel } from 'react-resizable-panels';
import { cn } from '@/lib/utils';
import './panel-group.css';

export type PanelGroupProps = GroupProps;

// Re-exported so consumers don't import `react-resizable-panels` directly.
// That package keeps module-scoped React context, so a consumer bundling its
// own copy (a separate module instance from the one `PanelGroup` uses here)
// breaks `Panel`/`Separator` with "Group Context not found" at runtime.
export { Panel };

/**
 * A resizable panel group with smooth programmatic resizing. CSS keeps pointer
 * dragging immediate and disables motion when the user prefers reduced motion.
 */
export function PanelGroup({ className, ...props }: PanelGroupProps) {
  return <Group className={cn('panel-group-resize-transition', className)} {...props} />;
}
