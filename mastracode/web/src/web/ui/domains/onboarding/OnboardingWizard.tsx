import { Button } from '@mastra/playground-ui/components/Button';
import { Input } from '@mastra/playground-ui/components/Input';
import { Notice } from '@mastra/playground-ui/components/Notice';
import { Txt } from '@mastra/playground-ui/components/Txt';
import { useState } from 'react';

import {
  useCompleteAnthropicLogin,
  useCompleteOnboarding,
  useGithubStatus,
  useStartAnthropicLogin,
  useStartGithubCheck,
} from '../../../../shared/hooks/use-onboarding';
import { useSaveProviderKey } from '../../../../shared/hooks/use-providers';
import { getRuntimeConfig } from '../../runtime-config';

type Step = 'anthropic' | 'github' | 'ready';

/**
 * Kickoff message for the pdlc-init conversation, prefilled into the
 * composer once the wizard hands off (ticket 18 §C review finding: the
 * wizard's own "hands off to the pdlc-init conversation" promise was never
 * wired). Mirrors `buildInitGreeting()` in `mastracode/pdlc/src/init.ts`
 * verbatim — that module lives in a package `mastracode/web` does not depend
 * on, so the copy is duplicated here rather than imported. Keep these two in
 * sync by hand if either changes.
 */
export function buildOnboardingInitDraft(): string {
  return [
    'This value stream was just created — there is nothing in it yet besides the first product.',
    '',
    "Run the pdlc-init skill now: grill me briefly on the charter (what this stream is, who it's for, and what metric says it's winning), then ask about the product's vision. After that, offer to build a first competitor benchmark and offer a first discovery — I can skip either.",
  ].join('\n');
}

/**
 * Handoff channel for the pdlc-init draft: `sessionStorage`, not router
 * location state. `finish()` below flips onboarding to "done" via two
 * independent, differently-timed triggers — the local `completed` flag
 * AND `useOnboardingStatus`'s query invalidation/refetch (see
 * `OnboardingGate` in router.tsx) — either of which can flip
 * `OnboardingGate` from the wizard to `<Outlet />` first, and the index
 * route's own `RedirectToDraftThread` (`<Navigate to="/new" replace />`)
 * can end up mounting and firing before this component's own explicit
 * navigate does. Router `state` passed on a navigate that loses that race
 * is silently dropped by the redirect's own state-less navigate.
 * `sessionStorage` sidesteps the race entirely: whichever path lands the
 * user on `/new`, `NewPage` reads (and clears) the same key once mounted.
 */
export const PDLC_INIT_DRAFT_STORAGE_KEY = 'pdlc-onboarding-init-draft';

/**
 * Three-screen onboarding wizard (ticket 18 §C, revised — see the ticket's
 * "Deviations" section): Claude OAuth first (with an API-key fallback),
 * GitHub device-flow (skippable), then a ready screen that hands off to
 * chat. The advisor brief describes a fourth "demo stream offer" screen —
 * that offer has moved OUT of this wizard and into the CLI's own TTY
 * consent prompt (`provisionDemoStreamWithConsent` in
 * `mastracode/pdlc/src/main.ts`), because the server cannot boot repoless:
 * by the time this wizard is running in the browser, `pdlc`'s no-repo boot
 * path has already provisioned (or reused) the demo stream to have
 * something to mount and serve. So the `ReadyScreen` below reports that the
 * demo stream already exists — it is not an offer.
 *
 * Gated in `router.tsx` on `pdlc && !pdlc.onboarded` — see that gate's own
 * comment for why this component, not a config reload, is what decides when
 * onboarding is "done" for the rest of this browser session (the injected
 * runtime config is per-process and never changes mid-process).
 */
export function OnboardingWizard({ onComplete }: { onComplete: () => void }) {
  const [step, setStep] = useState<Step>('anthropic');

  return (
    <div className="flex h-dvh w-full items-center justify-center bg-surface1 px-4">
      <div className="flex w-full max-w-md flex-col gap-6 rounded-lg border border-border1 bg-surface2 p-8">
        <WizardHeader step={step} />
        {step === 'anthropic' && <AnthropicScreen onNext={() => setStep('github')} />}
        {step === 'github' && <GithubScreen onNext={() => setStep('ready')} />}
        {step === 'ready' && <ReadyScreen onDone={onComplete} />}
      </div>
    </div>
  );
}

const STEP_LABEL: Record<Step, string> = {
  anthropic: 'Step 1 of 3 — Sign in to Claude',
  github: 'Step 2 of 3 — Connect GitHub (optional)',
  ready: 'Step 3 of 3 — Get started',
};

function WizardHeader({ step }: { step: Step }) {
  return (
    <div className="flex flex-col gap-1">
      <Txt as="h1" variant="header-md">
        Welcome to pdlc-studio
      </Txt>
      <Txt as="p" variant="ui-sm" className="text-icon3">
        {STEP_LABEL[step]}
      </Txt>
    </div>
  );
}

function AnthropicScreen({ onNext }: { onNext: () => void }) {
  const startMutation = useStartAnthropicLogin();
  const completeMutation = useCompleteAnthropicLogin();
  const saveKeyMutation = useSaveProviderKey();
  const [code, setCode] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [mode, setMode] = useState<'oauth' | 'apikey'>('oauth');

  const authUrl = startMutation.data?.authUrl;
  const error =
    (startMutation.error ?? completeMutation.error ?? saveKeyMutation.error) instanceof Error
      ? (startMutation.error ?? completeMutation.error ?? saveKeyMutation.error)!.message
      : null;

  const submitCode = async () => {
    if (!code.trim()) return;
    await completeMutation.mutateAsync(code.trim());
    onNext();
  };

  const submitApiKey = async () => {
    if (!apiKey.trim()) return;
    await saveKeyMutation.mutateAsync({ provider: 'anthropic', key: apiKey.trim() });
    onNext();
  };

  return (
    <div className="flex flex-col gap-4">
      <Txt as="p" variant="ui-sm" className="text-icon2">
        Sign in with your Claude account, or paste an API key.
      </Txt>

      {mode === 'oauth' ? (
        <div className="flex flex-col gap-3">
          {authUrl ? (
            <>
              <Notice variant="info">
                <a href={authUrl} target="_blank" rel="noreferrer" className="underline">
                  Open the Claude sign-in page
                </a>
                , then paste the code it gives you below.
              </Notice>
              <Input
                aria-label="Authorization code"
                placeholder="code#state"
                value={code}
                onChange={e => setCode(e.target.value)}
              />
              <Button variant="primary" disabled={!code.trim() || completeMutation.isPending} onClick={() => void submitCode()}>
                {completeMutation.isPending ? 'Verifying…' : 'Continue'}
              </Button>
            </>
          ) : (
            <Button variant="primary" disabled={startMutation.isPending} onClick={() => startMutation.mutate()}>
              {startMutation.isPending ? 'Starting…' : 'Sign in with Claude'}
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => setMode('apikey')}>
            Use an API key instead
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <Input
            aria-label="Anthropic API key"
            type="password"
            placeholder="sk-ant-…"
            value={apiKey}
            onChange={e => setApiKey(e.target.value)}
          />
          <Button variant="primary" disabled={!apiKey.trim() || saveKeyMutation.isPending} onClick={() => void submitApiKey()}>
            {saveKeyMutation.isPending ? 'Saving…' : 'Continue'}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setMode('oauth')}>
            Back to sign in
          </Button>
        </div>
      )}

      {error && <Notice variant="destructive">{error}</Notice>}

      <Button variant="ghost" size="sm" onClick={onNext}>
        Skip for now
      </Button>
    </div>
  );
}

function GithubScreen({ onNext }: { onNext: () => void }) {
  const startMutation = useStartGithubCheck();
  const [polling, setPolling] = useState(false);
  const statusQuery = useGithubStatus(polling);

  const started = startMutation.data;
  const authenticated = started?.authenticated || statusQuery.data?.authenticated;

  const start = async () => {
    const result = await startMutation.mutateAsync();
    if (!result.authenticated && result.available) setPolling(true);
  };

  return (
    <div className="flex flex-col gap-4">
      <Txt as="p" variant="ui-sm" className="text-icon2">
        Connect GitHub so pdlc-studio can sync this value stream. You can always do this later — everything works
        locally without it.
      </Txt>

      {!started && (
        <Button variant="primary" onClick={() => void start()} disabled={startMutation.isPending}>
          {startMutation.isPending ? 'Checking…' : 'Connect GitHub'}
        </Button>
      )}

      {started && !started.available && <Notice variant="info">{started.hint}</Notice>}

      {started && started.available && !authenticated && (
        <Notice variant="info">
          {started.hint} — this wizard will pick it up automatically once you're signed in.
        </Notice>
      )}

      {authenticated && <Notice variant="success">GitHub connected.</Notice>}

      <Button variant={authenticated ? 'primary' : 'ghost'} size="sm" onClick={onNext}>
        {authenticated ? 'Continue' : 'Skip for now'}
      </Button>
    </div>
  );
}

/**
 * Reports, not offers — by the time this wizard runs, `pdlc`'s no-repo boot
 * path has already provisioned (with a CLI-side consent prompt, see this
 * file's header) or reused the demo stream this screen describes; there is
 * nothing left for the browser to create.
 */
function ReadyScreen({ onDone }: { onDone: () => void }) {
  const completeMutation = useCompleteOnboarding();
  const pdlc = getRuntimeConfig().pdlc;

  const finish = async () => {
    await completeMutation.mutateAsync();
    // Hand off to the pdlc-init conversation: land on the draft composer
    // prefilled with the kickoff message, NOT auto-sent — the PM presses
    // send, preserving the human-in-the-loop posture (spec invariant: agents
    // recommend/prompt, never act unattended). See `PDLC_INIT_DRAFT_STORAGE_KEY`'s
    // docstring for why this goes through `sessionStorage`, not a `navigate`
    // call's `state` option.
    sessionStorage.setItem(PDLC_INIT_DRAFT_STORAGE_KEY, buildOnboardingInitDraft());
    // Proceed client-side — the injected runtime config is per-process and
    // never flips mid-boot, so `onDone` (not a reload) is what actually
    // unblocks the app for the rest of this session (see ticket 18 §C risk
    // note: reloading here would loop forever). The index route's own
    // `RedirectToDraftThread` then lands the user on `/new`.
    onDone();
  };

  return (
    <div className="flex flex-col gap-4">
      <Txt as="p" variant="ui-sm" className="text-icon2">
        {pdlc?.repoRoot
          ? `You're set — pdlc-studio is mounted on ${pdlc.repoRoot}.`
          : "You're set — pdlc-studio is ready."}
      </Txt>
      <Txt as="p" variant="ui-sm" className="text-icon3">
        Ask about the first discovery question to get started.
      </Txt>
      {completeMutation.error instanceof Error && <Notice variant="destructive">{completeMutation.error.message}</Notice>}
      <Button variant="primary" disabled={completeMutation.isPending} onClick={() => void finish()}>
        {completeMutation.isPending ? 'Finishing…' : 'Start chatting'}
      </Button>
    </div>
  );
}
