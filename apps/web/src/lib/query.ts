import {
  MutationCache,
  QueryClient,
  type QueryKey,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, errorMessage } from "./api";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: true,
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
    },
    // Offline, fail at once and say so. The default is to wait without a word and send it later.
    mutations: { networkMode: "always" },
  },
  mutationCache: new MutationCache({
    onError: (err, _vars, _ctx, mutation) => {
      if (mutation.options.meta?.silent) return;
      toast.error(errorMessage(err));
    },
  }),
});

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: { silent?: boolean };
  }
}

/**
 * Optimistic mutation (PLAN 8.4): the cache is updated in onMutate so the screen changes on the
 * click; a failure rolls back and shows a toast; every listed key is refetched when it settles.
 */
export function useOptimistic<TVars, TResult = unknown>(opts: {
  mutationFn: (vars: TVars) => Promise<TResult>;
  /** Cache updates to apply immediately: [key, updater]. */
  apply?: (vars: TVars) => Array<[QueryKey, (old: any) => any]>;
  invalidate?: QueryKey[] | ((vars: TVars, result: TResult | undefined) => QueryKey[]);
  onSuccess?: (result: TResult, vars: TVars) => void;
  success?: string | ((result: TResult, vars: TVars) => string | undefined);
  silent?: boolean;
}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: opts.mutationFn,
    meta: { silent: opts.silent },
    onMutate: async (vars) => {
      const changes = opts.apply?.(vars) ?? [];
      const snapshots: Array<[QueryKey, unknown]> = [];
      for (const [key, updater] of changes) {
        await qc.cancelQueries({ queryKey: key });
        for (const [k, data] of qc.getQueriesData({ queryKey: key })) {
          snapshots.push([k, data]);
          if (data !== undefined) qc.setQueryData(k, updater(data));
        }
      }
      return { snapshots };
    },
    onError: (_err, _vars, ctx) => {
      for (const [k, data] of ctx?.snapshots ?? []) qc.setQueryData(k, data);
    },
    onSuccess: (result, vars) => {
      const msg = typeof opts.success === "function" ? opts.success(result, vars) : opts.success;
      if (msg) toast.success(msg);
      opts.onSuccess?.(result, vars);
    },
    onSettled: (result, _err, vars) => {
      const keys =
        typeof opts.invalidate === "function" ? opts.invalidate(vars, result) : (opts.invalidate ?? []);
      for (const key of keys) qc.invalidateQueries({ queryKey: key });
    },
  });
}

export { errorMessage };
