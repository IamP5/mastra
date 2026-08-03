import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useApiConfig } from '../api/config';
import { queryKeys } from '../api/keys';
import type {
  AnthropicStartResponse,
  GithubStartResponse,
  GithubStatusResponse,
  OnboardingOkResponse,
  OnboardingStatusResponse,
} from '../api/types';

/**
 * pdlc-studio onboarding wizard data hooks (ticket 18 §C), wrapping
 * `onboarding-routes.ts`. Mirrors `use-providers.ts`'s shape: one hook per
 * request, React Query owning cache/pending/error state so screens stay thin.
 */
export function useStartAnthropicLogin() {
  const { client } = useApiConfig();
  return useMutation({
    mutationFn: () => client.post<AnthropicStartResponse>('/web/pdlc/onboarding/anthropic/start'),
  });
}

export function useCompleteAnthropicLogin() {
  const { client } = useApiConfig();
  return useMutation({
    mutationFn: (code: string) => client.post<OnboardingOkResponse>('/web/pdlc/onboarding/anthropic/complete', { code }),
  });
}

export function useStartGithubCheck() {
  const { client } = useApiConfig();
  return useMutation({
    mutationFn: () => client.post<GithubStartResponse>('/web/pdlc/onboarding/github/start'),
  });
}

/** Polled by the GitHub screen while the PM runs `gh auth login` in their own terminal. */
export function useGithubStatus(enabled: boolean) {
  const { client } = useApiConfig();
  return useQuery<GithubStatusResponse>({
    queryKey: queryKeys.onboardingGithubStatus(),
    queryFn: () => client.get<GithubStatusResponse>('/web/pdlc/onboarding/github/status'),
    enabled,
    refetchInterval: enabled ? 3000 : false,
  });
}

export function useCompleteOnboarding() {
  const { client } = useApiConfig();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => client.post<OnboardingOkResponse>('/web/pdlc/onboarding/complete'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.onboardingGithubStatus() });
      queryClient.invalidateQueries({ queryKey: queryKeys.onboardingStatus() });
    },
  });
}

/**
 * Live onboarding status (ticket 18 review finding): the baked
 * `runtimeConfig.pdlc.onboarded` is a boot-time snapshot the server injected
 * into `index.html` — it never changes for the life of that HTML document, so
 * a refresh or a second tab after `complete` re-serves the stale `false` it
 * had at server start, resurrecting the wizard. `OnboardingGate` uses this
 * query (backed by the same `readStudioConfig()` `complete` writes through)
 * as the source of truth and treats the baked value only as the initial hint
 * while this query is still pending.
 */
export function useOnboardingStatus(enabled: boolean) {
  const { client } = useApiConfig();
  return useQuery<OnboardingStatusResponse>({
    queryKey: queryKeys.onboardingStatus(),
    queryFn: () => client.get<OnboardingStatusResponse>('/web/pdlc/onboarding/status'),
    enabled,
    staleTime: 0,
  });
}
