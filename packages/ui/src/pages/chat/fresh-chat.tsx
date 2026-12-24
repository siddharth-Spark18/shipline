import { useEffect, useRef, useState } from 'react';
import { MessageSquarePlusIcon } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ApiError, api, getCurrentRepo } from '@/lib/api';
import { queryKeys, subscribeChat } from '@/lib/events';
import type { PromptEvent } from '@/lib/types';
import { fmtTokens } from '@/lib/usage';
import { Countdown } from '@/pages/chat/permission-card';

const MINUTE_MS = 60_000;

/**
 * The line above the composer after a long break: this chat is large, so continuing in a fresh chat costs less. Shown when
 * the server says the offer is due (`GET .../fresh`: asked when the chat opens, when the window gets focus and once a minute);
 * the caller leaves it out while a turn runs, a message is queued or a card waits. Continue opens the new chat; Not now hides
 * the line until a later turn ends and a long break follows.
 */
export function FreshChatNotice({
  chatId,
  onOpen,
}: {
  chatId: string;
  /** Opens the chat the server started. */
  onOpen: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const query = useQuery({
    queryKey: queryKeys.chatFresh(chatId),
    queryFn: () => api.freshChat(chatId),
    enabled: getCurrentRepo() !== null,
    staleTime: 0,
    refetchInterval: MINUTE_MS,
    refetchOnWindowFocus: 'always',
    refetchOnMount: 'always',
    gcTime: 0,
  });
  const due = query.data;
  if (!due || !due.offer) return null;

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: queryKeys.chatFresh(chatId) });
  const accept = async () => {
    setPending(true);
    try {
      const r = await api.continueFresh(chatId);
      onOpen(r.id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't continue in a fresh chat.");
      refresh();
    } finally {
      setPending(false);
    }
  };
  const dismiss = async () => {
    setPending(true);
    try {
      await api.dismissFresh(chatId);
      queryClient.setQueryData(queryKeys.chatFresh(chatId), { ...due, offer: false });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't hide that.");
    } finally {
      setPending(false);
    }
  };
  return (
    <Alert className="border-l-4 border-l-notice-reminder py-2" role="status">
      <MessageSquarePlusIcon />
      <AlertTitle>This chat is large ({fmtTokens(due.tokens)} tokens).</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 break-words">
          Continuing in a fresh chat costs less. The task&apos;s plan and progress carry over.
        </p>
        <div className="flex gap-2">
          <Button size="xs" disabled={pending} onClick={() => void accept()}>
            Continue in a fresh chat
          </Button>
          <Button size="xs" variant="outline" disabled={pending} onClick={() => void dismiss()}>
            Not now
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/**
 * The server switched this chat to a fresh one (Claude wrote the handover note at Verify and its turn ended): open the new chat,
 * or say why it could not. Once per event.
 */
export function useFreshChatSwitch(chatId: string, onOpen: (id: string) => void) {
  const open = useRef(onOpen);
  open.current = onOpen;
  useEffect(
    () =>
      subscribeChat((e) => {
        if (e.kind !== 'fresh' || e.chatId !== chatId) return;
        if (e.newChatId) open.current(e.newChatId);
        else toast.error(e.error || "Couldn't continue in a fresh chat.");
      }),
    [chatId],
  );
}

/**
 * The card at the start of Verify (Claude called `offer_fresh_chat` and the chat is large): "Verify starts now. Continue in a
 * fresh chat?" Yes tells Claude to write a short handover note and end its turn, then the chat continues in a new one; Not now
 * goes on here.
 */
export function FreshChatCard({
  prompt,
  counter,
}: {
  prompt: PromptEvent;
  counter: string | null;
}) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const tokens = Number((prompt.input as { tokens?: unknown } | null)?.tokens) || 0;
  const remove = () =>
    queryClient.setQueryData<PromptEvent[]>(queryKeys.prompts, (old = []) =>
      old.filter((p) => p.id !== prompt.id),
    );
  const send = async (action: 'accept' | 'decline') => {
    setPending(true);
    try {
      await api.answerFreshChat(prompt.id, action);
      remove();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not-found') remove();
      else toast.error(e instanceof Error ? e.message : 'Could not send the answer.');
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      <div className="flex items-center gap-2 text-sm font-medium">
        <MessageSquarePlusIcon className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          Verify starts now. Continue in a fresh chat?
        </span>
        {counter && <span className="text-xs font-normal text-muted-foreground">{counter}</span>}
        <Countdown expiresAt={prompt.expiresAt} outcome="Not now" />
      </div>
      <p className="text-sm text-muted-foreground">
        This chat is large ({fmtTokens(tokens)} tokens), so continuing in a fresh chat costs less.
        Claude writes a short note first, and the task&apos;s plan and progress carry over.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={() => void send('decline')}
        >
          Not now
        </Button>
        <Button type="button" disabled={pending} onClick={() => void send('accept')}>
          Continue in a fresh chat
        </Button>
      </div>
    </>
  );
}
