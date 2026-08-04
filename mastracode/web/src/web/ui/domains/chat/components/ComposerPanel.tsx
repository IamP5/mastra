import { Composer } from './Composer';

const composerPanelClass = 'w-full shrink-0';

type ComposerPanelProps = {
  composerVariant?: 'inline' | 'textarea';
  /** Prefills the composer's textarea (e.g. the pdlc-init handoff draft from onboarding). Never auto-sent. */
  initialDraft?: string;
};

export function ComposerPanel({ composerVariant = 'inline', initialDraft }: ComposerPanelProps) {
  return (
    <div className={composerPanelClass}>
      <Composer variant={composerVariant} initialDraft={initialDraft} />
    </div>
  );
}
