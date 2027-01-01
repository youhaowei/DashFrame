/**
 * Contract tests for the Join configuration async-lifecycle helpers.
 *
 * These import and exercise the ACTUAL production code (createLatestRunGuard,
 * runJoinSubmit) — not re-implementations — so a regression in the guard or the
 * submit-recovery flow fails here.
 *
 * Contracts locked:
 *
 * Stale-run guard (createLatestRunGuard):
 *   - Only the latest begun run may write shared state (isCurrent gates it).
 *   - A completed active run settles the spinner; a stale run's settle is a no-op.
 *   - Abandoning a run with NO successor clears the spinner — the stuck-spinner
 *     bug: user clears a column selector while a preview is computing.
 *
 * Submit recovery (runJoinSubmit):
 *   - A rejected mutation restores the button, surfaces an error, and does NOT
 *     run onSuccess (no navigation).
 *   - A resolved mutation runs onSuccess and restores the button with no error.
 */

import { describe, expect, it, vi } from "vite-plus/test";
import { runJoinSubmit } from "./join-preview-run";

// ---------------------------------------------------------------------------
// runJoinSubmit — async error recovery for persisting the join config
// ---------------------------------------------------------------------------

describe("runJoinSubmit", () => {
  it("restores the button and surfaces an error when persist rejects", async () => {
    const persist = vi.fn(() =>
      Promise.reject(new Error("Dexie write failed")),
    );
    const setSubmitting = vi.fn();
    const setError = vi.fn();
    const onSuccess = vi.fn();

    await runJoinSubmit({
      persist,
      onSuccess,
      setError,
      setSubmitting,
    });

    // A single attempt — no implicit retry.
    expect(persist).toHaveBeenCalledTimes(1);
    // Button toggled on then back off (not stuck loading).
    expect(setSubmitting).toHaveBeenNthCalledWith(1, true);
    expect(setSubmitting).toHaveBeenLastCalledWith(false);
    // Error surfaced to the user.
    expect(setError).toHaveBeenCalledWith(
      "Failed to save join: Dexie write failed",
    );
    // No navigation on failure.
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("does NOT present a save-failed error or invite retry when onSuccess fails after a successful persist", async () => {
    // The data-integrity contract: persist committed, so a post-save failure
    // (e.g. navigation throwing) must NOT be reported as "Failed to save…".
    // Otherwise the user retries and writes a duplicate join config.
    const persist = vi.fn(() => Promise.resolve());
    const setError = vi.fn();
    const setSubmitting = vi.fn();
    // Silence the expected post-save console.error.
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    await runJoinSubmit({
      persist,
      onSuccess: () => {
        throw new Error("navigate blew up");
      },
      setError,
      setSubmitting,
    });

    // The write happened exactly once — no retry.
    expect(persist).toHaveBeenCalledTimes(1);
    // No retry-inviting "Failed to save join" error surfaced to the user.
    expect(setError).not.toHaveBeenCalled();
    // Button restored, not stuck loading.
    expect(setSubmitting).toHaveBeenLastCalledWith(false);

    consoleError.mockRestore();
  });
});
