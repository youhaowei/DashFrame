import { queryStatus } from "@/data/query-status";
import { api } from "@dashframe/convex-backend/api";
import { Button, Label, Textarea } from "@wystack/ui-react";
import { useQuery_experimental as useQuery, useMutation } from "convex/react";
import { useId, useState } from "react";
import { useUnsentComment, useUnsentComments } from "./unsent-comments";

/** The server's limit on one comment. */
const MESSAGE_LIMIT = 2000;
/** The server's limit on comments in one draft. */
const COMMENT_LIMIT = 50;

/**
 * What the reviewer asked to change in this draft and what its author did
 * about it, with the box that sends the draft back. The draft stays open and
 * unpublished; its author fixes it in place.
 */
export function DraftFeedback({ draftId }: { draftId: string }) {
  const { data: feedback, isError } = queryStatus(
    useQuery({ query: api.app.listDraftFeedback, args: { draftId } }),
  );
  const sendBack = useMutation(api.app.sendDraftBack);
  const inputId = useId();
  const message = useUnsentComment(draftId);
  const write = useUnsentComments((state) => state.write);
  const clear = useUnsentComments((state) => state.clear);
  const sending = useUnsentComments((state) => state.sending.has(draftId));
  const setSending = useUnsentComments((state) => state.setSending);
  const [failed, setFailed] = useState(false);
  const waiting = feedback?.some((entry) => entry.reply === null) ?? false;
  const full = (feedback?.length ?? 0) >= COMMENT_LIMIT;

  const send = async () => {
    if (!message.trim() || sending) return;
    setSending(draftId, true);
    setFailed(false);
    try {
      await sendBack({ draftId, message });
      clear(draftId, message);
    } catch {
      // The comment stays in the box, so nothing has to be retyped.
      setFailed(true);
    } finally {
      setSending(draftId, false);
    }
  };

  return (
    <section
      aria-label="Feedback"
      className="space-y-3 border-t border-neutral-border/50 px-3.5 py-4"
    >
      {isError && (
        <p role="alert" className="text-palette-danger">
          Couldn&apos;t load earlier comments.
        </p>
      )}
      {feedback && feedback.length > 0 && (
        <ul aria-label="Comments" className="space-y-3">
          {feedback.map((entry) => (
            <li key={entry.feedbackId} className="space-y-1">
              <p className="break-words whitespace-pre-wrap text-neutral-fg">
                {entry.message}
              </p>
              {entry.reply === null ? (
                <p className="text-palette-warning">Waiting for the agent</p>
              ) : (
                <div className="rounded-md bg-neutral-bg-subtle px-2 py-1.5">
                  <p className="text-[11px] text-neutral-fg-subtle">
                    Agent replied
                  </p>
                  <p className="break-words whitespace-pre-wrap text-neutral-fg">
                    {entry.reply}
                  </p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-1.5">
        <Label
          htmlFor={inputId}
          className="text-[11px] font-normal text-neutral-fg-subtle"
        >
          What should change?
        </Label>
        <Textarea
          id={inputId}
          value={message}
          rows={3}
          maxLength={MESSAGE_LIMIT}
          disabled={sending || full}
          onChange={(event) => write(draftId, event.target.value)}
          className="text-xs"
        />
        <Button
          size="sm"
          variant="outline"
          label="Send back"
          loading={sending}
          disabled={!message.trim() || sending || full}
          onClick={() => void send()}
        />
        {full && (
          <p className="text-neutral-fg-subtle">
            This draft can&apos;t take more comments. Discard it and ask your
            agent for a new one.
          </p>
        )}
        {failed && !full && (
          <p role="alert" className="text-palette-danger">
            Couldn&apos;t send this. Check your connection and try again.
          </p>
        )}
        {waiting && (
          <p className="text-neutral-fg-subtle">
            An agent that is waiting picks this up by itself. If yours has
            stopped, ask it to check its drafts.
          </p>
        )}
      </div>
    </section>
  );
}
