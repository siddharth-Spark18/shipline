import { useEffect, useMemo, useState, type MutableRefObject } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { cn } from '@/lib/cn';
import { ChevronDownIcon, ShieldCheckIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ApiError, api, getCurrentRepo } from '@/lib/api';
import { subscribeChat } from '@/lib/events';
import { usePreferences } from '@/lib/queries';
import type {
  ChatControls as ChatControlsData,
  ContextUsage,
  EffortLevel,
  ModelOption,
  PermissionModeValue,
  PickedControls,
} from '@/lib/types';
import { useChatLive } from '@/pages/chat/chat-store';

export const EFFORT_LEVELS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
// bypassPermissions and dontAsk are never offered. `manual` is what Claude Code calls `default`.
export const MODES: { value: PermissionModeValue; label: string }[] = [
  { value: 'manual', label: 'Manual' },
  { value: 'acceptEdits', label: 'Accept edits' },
  { value: 'plan', label: 'Plan' },
  { value: 'auto', label: 'Auto' },
];
// Shown until a chat in this repo has run and Claude has sent its real list.
const FALLBACK_MODELS: ModelOption[] = ['default', 'opus', 'sonnet', 'haiku'].map((value) => ({
  value,
  resolvedModel: null,
  displayName: value,
  description: '',
  supportsEffort: true,
  supportedEffortLevels: [],
  supportsAutoMode: true,
}));

const TRIGGER = 'h-6 gap-1 px-2 text-xs font-normal text-muted-foreground';
// The composer's chips: a soft pill each.
const CHIP =
  'h-7 gap-1.5 rounded-full bg-muted px-2.5 text-xs font-normal text-foreground hover:bg-muted/70';
// In the phone's bottom sheet: one control per row, each a 44px target.
const STACKED_TRIGGER =
  'h-11 w-full justify-between gap-1 border px-3 text-sm font-normal text-foreground';
const MENU = 'w-auto min-w-48';
const fmt = (n: number) => n.toLocaleString('en-US');

export const findModel = (models: ModelOption[], current: string | undefined) =>
  current ? models.find((m) => m.value === current || m.resolvedModel === current) : undefined;

export const levelsFor = (model: ModelOption | undefined): EffortLevel[] =>
  model && model.supportedEffortLevels.length > 0 ? model.supportedEffortLevels : EFFORT_LEVELS;

/** The effort to use after a model change: the current one if the new model has it, else `high`, else its highest. */
function effortAfter(
  model: ModelOption,
  current: EffortLevel | undefined,
): EffortLevel | undefined {
  if (!model.supportsEffort) return undefined;
  const levels = levelsFor(model);
  if (current && levels.includes(current)) return current;
  return levels.includes('high') ? 'high' : levels[levels.length - 1];
}

function ContextRing({
  context,
  canCompact,
  onCompact,
  stacked = false,
  inHeader = false,
}: {
  context: ContextUsage;
  canCompact: boolean;
  onCompact?: () => void;
  stacked?: boolean;
  /** In the chat header's one row: no auto margin. */
  inHeader?: boolean;
}) {
  const auto = context.isAutoCompactEnabled && context.autoCompactThreshold > 0;
  const raw = auto
    ? (context.totalTokens / context.autoCompactThreshold) * 100
    : context.maxTokens > 0
      ? (context.totalTokens / context.maxTokens) * 100
      : 0;
  const pct = Math.round(raw);
  const r = 7;
  const circumference = 2 * Math.PI * r;
  const filled = (Math.min(100, Math.max(0, raw)) / 100) * circumference;
  const tip = auto ? `${pct}% of the way to auto-compact` : 'auto-compact off';
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="xs"
              className={cn(
                stacked ? STACKED_TRIGGER : cn(TRIGGER, !inHeader && 'ml-auto'),
                'tabular-nums',
              )}
              aria-label={`Context: ${tip}`}
            >
              <svg viewBox="0 0 18 18" className="size-4 -rotate-90" aria-hidden>
                <circle
                  cx="9"
                  cy="9"
                  r={r}
                  fill="none"
                  strokeWidth="2.5"
                  className="stroke-muted"
                />
                <circle
                  cx="9"
                  cy="9"
                  r={r}
                  fill="none"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeDasharray={`${filled} ${circumference}`}
                  className={pct >= 90 ? 'stroke-destructive' : 'stroke-foreground'}
                />
              </svg>
              {pct}%
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>
          {inHeader ? `Context: ${pct}%. ` : ''}
          {tip}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className={MENU}>
        <DropdownMenuLabel>Context</DropdownMenuLabel>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 px-2 pb-1 text-xs">
          <dt className="text-muted-foreground">Used</dt>
          <dd className="text-right tabular-nums">{fmt(context.totalTokens)} tokens</dd>
          <dt className="text-muted-foreground">Auto-compact at</dt>
          <dd className="text-right tabular-nums">
            {context.isAutoCompactEnabled ? `${fmt(context.autoCompactThreshold)} tokens` : 'off'}
          </dd>
          <dt className="text-muted-foreground">Window</dt>
          <dd className="text-right tabular-nums">{fmt(context.maxTokens)} tokens</dd>
        </dl>
        {context.categories.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Largest</DropdownMenuLabel>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5 px-2 pb-1 text-xs">
              {context.categories.map((c) => (
                <div key={c.name} className="contents">
                  <dt className="truncate text-muted-foreground">{c.name}</dt>
                  <dd className="text-right tabular-nums">{fmt(c.tokens)}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!canCompact || !onCompact} onSelect={() => onCompact?.()}>
          Compact now
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The line to show above the composer when the chat did not start as asked ("<Model> doesn't support Auto, so this chat asks
 * before using tools."), or null. It goes away when the user changes the setting (the server then sends `note: null`).
 */
export function useControlsNote(chatId: string | null, ended: boolean): string | null {
  const live = useChatLive(chatId);
  const key = useMemo(() => ['chat-controls', chatId ?? 'repo', ended] as const, [chatId, ended]);
  const { data } = useQuery<ChatControlsData>({
    queryKey: key,
    queryFn: () => api.getControls(chatId),
    staleTime: 0,
    refetchOnWindowFocus: false,
    enabled: chatId !== null || getCurrentRepo() !== null,
  });
  if (chatId && !ended && live.note !== undefined) return live.note;
  return data?.note ?? null;
}

/**
 * The chat header's "Context 2%" ring, with the tooltip and the menu the composer's ring used to have. It reads the same
 * context numbers as the composer's controls (one query, one live store), and shows nothing until there are some.
 */
export function ChatContextRing({
  chatId,
  ended = false,
  busy = false,
  disabled = false,
  onCompact,
}: {
  chatId: string;
  ended?: boolean;
  busy?: boolean;
  disabled?: boolean;
  /** Sends `/compact` as a normal message. */
  onCompact?: () => void;
}) {
  const live = useChatLive(chatId);
  const key = useMemo(() => ['chat-controls', chatId, ended] as const, [chatId, ended]);
  const { data } = useQuery<ChatControlsData>({
    queryKey: key,
    queryFn: () => api.getControls(chatId),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const running = !ended;
  const context = (running ? live.context : undefined) ?? (running ? data?.context : null) ?? null;
  if (!context) return null;
  return (
    <ContextRing
      inHeader
      context={context}
      canCompact={running && !busy && !disabled}
      onCompact={onCompact}
    />
  );
}

/**
 * The composer's controls: the permission mode chip and the model and effort chip (the context ring is in the chat header; the
 * phone's stacked list keeps it, since the phone's header has no room). `chatId` is null
 * on the new-chat screen, where picks are the defaults for the next chat. `ended` chats keep the pick for when
 * they continue. A pick during a turn is sent by the server after that turn's reply.
 * `stacked` lays the controls out one per row (model, effort, mode as separate pickers), for the phone's bottom sheet.
 */
export function ChatControls({
  chatId,
  ended = false,
  busy = false,
  disabled = false,
  onCompact,
  stacked = false,
  hideMode = false,
  cycleRef,
  draft,
  onDraft,
}: {
  chatId: string | null;
  ended?: boolean;
  busy?: boolean;
  disabled?: boolean;
  /** Sends `/compact` as a normal message. Left out where there is no composer. */
  onCompact?: () => void;
  stacked?: boolean;
  /** Leaves out the permission mode picker. */
  hideMode?: boolean;
  /** On the New chat screen (`chatId` null): the picks made so far, which the first message sends. */
  draft?: PickedControls;
  /** On the New chat screen: a pick is kept here (nothing is sent to the server) until the chat starts. */
  onDraft?: (patch: PickedControls) => void;
  /** Filled with the function that moves the permission mode to the next one (the composer's Shift+Tab calls it). */
  cycleRef?: MutableRefObject<(() => void) | null>;
}) {
  const queryClient = useQueryClient();
  const live = useChatLive(chatId);
  const key = useMemo(() => ['chat-controls', chatId ?? 'repo', ended] as const, [chatId, ended]);
  // The New chat screen of "No folder" has no project to ask; its picks start from the Settings defaults (New chats).
  const { data } = useQuery<ChatControlsData>({
    queryKey: key,
    queryFn: () => api.getControls(chatId),
    staleTime: 0,
    refetchOnWindowFocus: false,
    enabled: chatId !== null || getCurrentRepo() !== null,
  });
  const prefs = usePreferences();
  // Picks made here that the server has not confirmed with a `controls` event yet.
  const [optimistic, setOptimistic] = useState<PickedControls>({});
  const [touched, setTouched] = useState(false);

  // The server's own readings win from the moment they arrive.
  useEffect(() => setOptimistic({}), [live.controls, live.pending]);

  // A change the running Claude refused comes back as a `controls` event with an error.
  useEffect(
    () =>
      subscribeChat((e) => {
        if (e.kind === 'controls' && e.error && e.chatId === chatId) toast.error(e.error);
      }),
    [chatId],
  );

  const models =
    live.models && live.models.length > 0
      ? live.models
      : data && data.models.length > 0
        ? data.models
        : FALLBACK_MODELS;
  const defaults = chatId === null ? prefs.data?.chatDefaults : undefined;
  const base: PickedControls = {
    model: data?.model ?? defaults?.model,
    effort: data?.effort ?? defaults?.effort,
    permissionMode: data?.permissionMode ?? defaults?.permissionMode,
  };
  const running = Boolean(chatId) && !ended;
  const pending: PickedControls | null = running
    ? live.pending !== undefined
      ? live.pending
      : (data?.pending ?? null)
    : null;
  const current: PickedControls = {
    ...base,
    ...(running ? live.controls : undefined),
    ...pending,
    ...optimistic,
    ...(chatId === null ? draft : undefined),
  };
  const context = (running ? live.context : undefined) ?? (running ? data?.context : null) ?? null;

  const model = findModel(models, current.model);
  const effortLevels = levelsFor(model);
  const showEffort = model?.supportsEffort !== false;
  const modes = MODES.filter((m) => m.value !== 'auto' || !model || model.supportsAutoMode);

  const pick = async (patch: PickedControls) => {
    setTouched(true);
    // The New chat screen holds the pick until the chat starts, and sends it with the first message.
    if (chatId === null && onDraft) {
      onDraft(patch);
      return;
    }
    setOptimistic((o) => ({ ...o, ...patch }));
    try {
      const r = await api.setControls({ ...(chatId ? { chat: chatId } : {}), ...patch });
      queryClient.setQueryData<ChatControlsData>(key, (old) =>
        old ? { ...old, ...r.controls } : old,
      );
      // A running chat answers with a `controls` event, which clears the optimistic values.
    } catch (e) {
      setOptimistic({});
      toast.error(e instanceof ApiError ? e.message : "Couldn't change the setting");
    }
  };

  const pickModel = (value: string) => {
    const next = findModel(models, value);
    const patch: PickedControls = { model: value };
    if (next) {
      const effort = effortAfter(next, current.effort);
      if (effort && effort !== current.effort) patch.effort = effort;
    }
    void pick(patch);
  };

  // The next mode after the current one in the list the mode menu offers; a toast says which one it is.
  const cycleMode = () => {
    if (disabled || hideMode || modes.length === 0) return;
    const at = modes.findIndex((m) => m.value === current.permissionMode);
    const next = modes[(at + 1) % modes.length];
    void pick({ permissionMode: next.value });
    toast(`Mode: ${next.label}`);
  };
  useEffect(() => {
    if (!cycleRef) return;
    cycleRef.current = cycleMode;
    return () => {
      cycleRef.current = null;
    };
  });

  const hasPending = Boolean(pending && Object.keys(pending).length > 0);
  const hint = hasPending
    ? 'Applies after this reply'
    : touched && ended
      ? 'Applies when this chat continues'
      : touched && !chatId
        ? 'Applies when the chat starts'
        : null;
  const modeLabel = (v: string | undefined) =>
    v ? (MODES.find((m) => m.value === v)?.label ?? v) : 'Mode';

  if (!stacked) {
    const modelName = model?.displayName ?? current.model ?? 'Model';
    return (
      <div
        className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
        data-testid="chat-controls"
      >
        {!hideMode && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="xs" className={CHIP} disabled={disabled}>
                <ShieldCheckIcon className="text-muted-foreground" />
                {modeLabel(current.permissionMode)}
                <ChevronDownIcon className="text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className={MENU}>
              <DropdownMenuLabel>Permission mode</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={current.permissionMode ?? ''}
                onValueChange={(v) => void pick({ permissionMode: v as PermissionModeValue })}
              >
                {modes.map((m) => (
                  <DropdownMenuRadioItem key={m.value} value={m.value}>
                    {m.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="xs" className={CHIP} disabled={disabled}>
              {modelName}
              {showEffort && current.effort ? ` · ${current.effort}` : ''}
              <ChevronDownIcon className="text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className={MENU}>
            <DropdownMenuLabel>Model</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={model?.value ?? current.model ?? ''}
              onValueChange={pickModel}
            >
              {models.map((m) => (
                <DropdownMenuRadioItem key={m.value} value={m.value}>
                  <span className="flex flex-col">
                    <span>{m.displayName}</span>
                    {m.description && (
                      <span className="max-w-72 text-xs text-muted-foreground">
                        {m.description}
                      </span>
                    )}
                  </span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {showEffort && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Effort</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={current.effort ?? ''}
                  onValueChange={(v) => void pick({ effort: v as EffortLevel })}
                >
                  {effortLevels.map((l) => (
                    <DropdownMenuRadioItem key={l} value={l}>
                      {l}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {hint && <span className="px-1 text-xs text-muted-foreground">{hint}</span>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-testid="chat-controls">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant={stacked ? 'outline' : 'ghost'}
            size="xs"
            className={stacked ? STACKED_TRIGGER : TRIGGER}
            disabled={disabled}
          >
            {model?.displayName ?? current.model ?? 'Model'}
            <ChevronDownIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className={MENU}>
          <DropdownMenuLabel>Model</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={model?.value ?? current.model ?? ''}
            onValueChange={pickModel}
          >
            {models.map((m) => (
              <DropdownMenuRadioItem key={m.value} value={m.value}>
                <span className="flex flex-col">
                  <span>{m.displayName}</span>
                  {m.description && (
                    <span className="max-w-72 text-xs text-muted-foreground">{m.description}</span>
                  )}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {showEffort && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant={stacked ? 'outline' : 'ghost'}
              size="xs"
              className={stacked ? STACKED_TRIGGER : TRIGGER}
              disabled={disabled}
            >
              Effort{current.effort ? `: ${current.effort}` : ''}
              <ChevronDownIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className={MENU}>
            <DropdownMenuLabel>Effort</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={current.effort ?? ''}
              onValueChange={(v) => void pick({ effort: v as EffortLevel })}
            >
              {effortLevels.map((l) => (
                <DropdownMenuRadioItem key={l} value={l}>
                  {l}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {!hideMode && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant={stacked ? 'outline' : 'ghost'}
              size="xs"
              className={stacked ? STACKED_TRIGGER : TRIGGER}
              disabled={disabled}
            >
              {modeLabel(current.permissionMode)}
              <ChevronDownIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className={MENU}>
            <DropdownMenuLabel>Permission mode</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={current.permissionMode ?? ''}
              onValueChange={(v) => void pick({ permissionMode: v as PermissionModeValue })}
            >
              {modes.map((m) => (
                <DropdownMenuRadioItem key={m.value} value={m.value}>
                  {m.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {hint && <span className="px-1 text-xs text-muted-foreground">{hint}</span>}

      {context && (
        <ContextRing
          context={context}
          canCompact={running && !busy && !disabled}
          onCompact={onCompact}
          stacked={stacked}
        />
      )}
    </div>
  );
}
