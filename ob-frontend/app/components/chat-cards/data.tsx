// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { createContext, useContext, useEffect, useMemo, useState } from "react";

import { apiFetch, ApiError } from "~/lib/api";

/**
 * What the cards in one chat have read.
 *
 * A card fetches what it shows rather than trusting its props, and a
 * conversation replays every card it ever showed -- so without this, a thread
 * with twelve `FormCard`s for the same form reads that form twelve times on
 * every reload. Requests are shared by path for the life of a `generation`.
 *
 * The generation moves when the agent says it wrote something (`form.updated`
 * from the library). Every card then reads again, which is the whole point of
 * fetching: a card from an hour ago shows what the form is now.
 */
interface Cache {
  generation: number;
  read<T>(path: string): Promise<T>;
}

const CardCache = createContext<Cache | null>(null);

export function CardDataProvider({
  generation,
  children,
}: {
  generation: number;
  children: React.ReactNode;
}) {
  const cache = useMemo<Cache>(() => {
    const requests = new Map<string, Promise<unknown>>();
    return {
      generation,
      read<T>(path: string) {
        let request = requests.get(path);
        if (!request) {
          request = apiFetch<T>(path);
          // A failure is not cached: the next generation, or the next card that
          // asks, should get to try again.
          request.catch(() => requests.delete(path));
          requests.set(path, request);
        }
        return request as Promise<T>;
      },
    };
  }, [generation]);

  return <CardCache.Provider value={cache}>{children}</CardCache.Provider>;
}

export type CardData<T> =
  | { state: "loading" }
  | { state: "ready"; data: T }
  /** `missing` is a 404: gone, or never this organization's. The service does not say which. */
  | { state: "missing" }
  | { state: "failed" };

/** Reads `path` (or several) through the chat's shared cache. `null` reads nothing. */
export function useCardData<T>(path: string | null): CardData<T> {
  const cache = useContext(CardCache);
  const [result, setResult] = useState<CardData<T>>({ state: "loading" });

  useEffect(() => {
    if (!path) return;
    let live = true;
    const read = cache ? cache.read<T>(path) : apiFetch<T>(path);
    read.then(
      (data) => live && setResult({ state: "ready", data }),
      (error) =>
        live &&
        setResult({
          state: error instanceof ApiError && error.status === 404 ? "missing" : "failed",
        }),
    );
    return () => {
      live = false;
    };
    // `generation` rather than `cache` so the dependency says what it means.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, cache?.generation]);

  return result;
}

/** As {@link useCardData}, for a list of paths read together. */
export function useCardDataAll<T>(paths: string[]): CardData<(T | null)[]> {
  const cache = useContext(CardCache);
  const [result, setResult] = useState<CardData<(T | null)[]>>({ state: "loading" });
  const key = paths.join("\n");

  useEffect(() => {
    let live = true;
    const read = (path: string) => (cache ? cache.read<T>(path) : apiFetch<T>(path));
    // One missing row -- a response since deleted -- should not blank the rest.
    Promise.all(
      paths.map((path) =>
        read(path).catch((error) => {
          if (error instanceof ApiError && error.status === 404) return null;
          throw error;
        }),
      ),
    ).then(
      (rows) => live && setResult({ state: "ready", data: rows }),
      () => live && setResult({ state: "failed" }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, cache?.generation]);

  return result;
}
