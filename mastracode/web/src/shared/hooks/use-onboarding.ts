import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useApiConfig } from '../api/config';
import { queryKeys } from '../api/keys';
import type {
  AnthropicStartResponse,
  GithubStartResponse,
  GithubStatusResponse,
  OnboardingOkResponse,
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
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.onboardingGithubStatus() }),
  });
}
