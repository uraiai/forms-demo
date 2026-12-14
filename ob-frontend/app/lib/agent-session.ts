// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, useState } from "react";

import { apiFetch } from "~/lib/api";

/**
 * Keeping an agent session token alive, for both chats.
 *
 * The team side and the participant side mint from different routes on
 * different credential trees, but the problem is the same one, so this is one
 * implementation rather than two that drift: a token with a fixed lifetime,
 * held by a conversation that lives longer.
 *
 * Refreshing on a timer alone is not enough, which is the reason this file
 * exists. `setTimeout` is throttled in a background tab and does not run at all
 * while the machine is asleep, so a tab left open over lunch wakes with a timer
 * that fires late and a token that expired before it did. The visibility
 * listener is what covers that: coming back to the tab checks the clock rather
 * than trusting the timer that was supposed to have fired.
 *
 * The value is held in memory only -- never `localStorage` -- because it is
 * short-lived and has no reason to outlive the page.
 */

/** Where a token comes from. Both routes refuse the credentials they mint. */
export type MintPath = "/api/agent/session-token" | "/api/p/agent/session-token";

export interface AgentSession {
  token: string;
  /**
   * The opaque id the widget files conversations under. The participant route
   * returns one, because the obvious candidates there are all things somebody
   * else might know; the team side uses the Clerk user id instead, so this is
   * null.
   */
  chatUserId: string | null;
  expiresAt: number;
}

/**
 * Refresh once this share of a token's lifetime has passed.
 *
 * Not "a minute before expiry", because the page is not the only holder. Urai
 * snapshots the vars when a turn starts, and the agent keeps that token for the
 * whole turn -- which can run 15 to 30 minutes of tool calls. Patching the
 * thread reaches the *next* turn, never the one in flight. So what matters is
 * the life left in the token a turn starts with, and refreshing at a third
 * guarantees two thirds of it: an hour, at the default 90-minute TTL.
 */
const REFRESH_AT = 1 / 3;
/** Never schedule closer than this, so a short TTL cannot make a busy loop. */
const MIN_DELAY_MS = 10_000;
/** A failed mint is retried on this backoff, doubling, before giving up. */
const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 30_000;
const RETRIES = 4;

/**
 * A live token, or `"failed"` once minting has been retried and still fails, or
 * `null` while the first one is in flight.
 *
 * `enabled` gates the whole thing: a credential that exists is a credential
 * sitting in the page, so a chat nobody has opened mints nothing.
 */
export function useAgentSession(path: MintPath, enabled = true): AgentSession | "failed" | null {
  const [session, setSession] = useState<AgentSession | "failed" | null>(null);

  // Read by the visibility listener, which must not be re-registered every time
  // a token is minted -- and must see the newest deadline when it does run.
  const refreshAt = useRef(0);
  const inFlight = useRef(false);

  const mint = useCallback(
    async function mint(attempt = 0): Promise<number | null> {
      if (inFlight.current) return null;
      inFlight.current = true;
      try {
        const res = await apiFetch<{
          token: string;
          expires_at: string;
          chat_user_id?: string;
        }>(path, { method: "POST" });

        const next = {
          token: res.token,
          chatUserId: res.chat_user_id ?? null,
          expiresAt: new Date(res.expires_at).getTime(),
        };
        // Measured from receipt rather than from a server `iat`, so a client clock
        // that disagrees with the server's shifts both ends and cancels out.
        const now = Date.now();
        refreshAt.current = now + Math.max(next.expiresAt - now, 0) * REFRESH_AT;
        setSession(next);
        return refreshAt.current;
      } catch {
        // A blip on one request should not end the chat for the session, so
        // this retries before saying so. `"failed"` is not final either -- the
        // visibility listener will try again when the tab comes back.
        if (attempt < RETRIES) {
          const delay = Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS);
          await new Promise((resolve) => setTimeout(resolve, delay));
          inFlight.current = false;
          return mint(attempt + 1);
        }
        setSession("failed");
        return null;
      } finally {
        inFlight.current = false;
      }
    },
    [path],
  );

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    async function cycle() {
      const due = await mint();
      if (cancelled || due === null) return;
      timer = setTimeout(cycle, Math.max(due - Date.now(), MIN_DELAY_MS));
    }

    void cycle();

    // The timer is a best effort; this is the guarantee. A tab that was hidden
    // for two hours comes back to a token that is stale or gone, and the first
    // thing the person does is send a message -- which starts a long turn.
    const onVisible = () => {
      if (document.visibilityState !== "visible" || cancelled) return;
      if (Date.now() < refreshAt.current) return;
      clearTimeout(timer);
      void cycle();
    };

    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, mint]);

  return session;
}
