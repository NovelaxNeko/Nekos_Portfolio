'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';

/**
 * Small GET-and-refresh hook for the admin panels.
 *
 * Lives here rather than in a page module: Next treats page files as having a
 * fixed export contract, and extra exports there are asking for trouble.
 */
export function useApiResource<T>(path: string) {
    const [data, setData] = useState<T | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [tick, setTick] = useState(0);

    useEffect(() => {
        let cancelled = false;
        queueMicrotask(() => {
            if (!cancelled) setLoading(true);
        });

        api<T>(path)
            .then((res) => {
                if (cancelled) return;
                setData(res);
                setError(null);
            })
            .catch((err: unknown) => {
                if (cancelled) return;
                setError(err instanceof ApiError ? err.code : 'request_failed');
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        // Ignore results from a superseded request rather than letting a slow
        // earlier response overwrite a newer one.
        return () => { cancelled = true; };
    }, [path, tick]);

    const reload = useCallback(() => setTick((n) => n + 1), []);

    return { data, error, loading, reload };
}
