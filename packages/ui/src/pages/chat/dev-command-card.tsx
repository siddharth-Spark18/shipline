import { useState } from 'react';
import { MonitorPlayIcon } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api } from '@/lib/api';
import type { DevCommandNeeded } from '@/lib/types';
import { chatStore } from '@/pages/chat/chat-store';
import { withDevCommand } from '@/pages/setup/config-edits';

/** A committed repo in the browser UI keeps its dev command in config.yml: saved through Setup's own save. */
async function saveToConfig(command: string) {
  const data = await api.setup();
  const file = data.config;
  if (file.parseError !== undefined || !file.model) throw new Error("config.yml doesn't parse");
  await api.saveSetup({
    files: [{ kind: 'config', model: withDevCommand(file.model, command), baseHash: file.hash }],
  });
}

/**
 * Claude tried to start the dev server and no dev command is set: asks once, with a guess to confirm or edit. Start runs
 * it in Preview and can remember it for the repo; Not now dismisses (Claude was already told the server isn't up).
 */
export function DevCommandCard({
  chatId,
  need,
  joined = false,
}: {
  chatId: string;
  need: DevCommandNeeded;
  /** Shown above a waiting prompt: both share one card (the dock draws the border), split by a rule. */
  joined?: boolean;
}) {
  const [command, setCommand] = useState(need.guess);
  const [remember, setRemember] = useState(true);
  const start = useMutation({
    mutationFn: async () => {
      const text = command.trim();
      const dev = await api.devCommand(chatId, {
        command: text,
        save: remember && need.saveTarget !== 'config',
      });
      if (remember && need.saveTarget === 'config') {
        try {
          await saveToConfig(text);
        } catch (e) {
          toast.error(
            e instanceof Error
              ? `Preview started, but the command wasn't saved: ${e.message}`
              : "The command wasn't saved.",
          );
        }
      }
      return dev;
    },
    onSuccess: (d) => {
      const { command: _command, override: _override, ...dev } = d;
      chatStore.setDev(chatId, dev);
      chatStore.dismissDevCommand(chatId);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't start the dev server."),
  });
  const inputId = `dev-command-${chatId}`;
  return (
    <div
      role="region"
      aria-label="Dev server command"
      className={cn(
        'flex shrink-0 flex-col gap-2 bg-card p-3',
        joined
          ? 'border-b border-border'
          : 'rounded-t-2xl border border-primary/40 shadow-[0_-4px_16px_rgb(0_0_0/0.06)]',
      )}
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        <MonitorPlayIcon className="size-4 shrink-0" aria-hidden />
        Claude wants to start the dev server
      </div>
      <Label htmlFor={inputId} className="text-[13px] font-normal">
        Command
      </Label>
      <Input
        id={inputId}
        value={command}
        onChange={(e) => setCommand(e.target.value)}
        placeholder="npm run dev"
        className="font-mono text-[13px]"
        spellCheck={false}
        autoComplete="off"
      />
      <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[13px]">
        <Checkbox checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
        Remember for this repo
      </label>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          disabled={!command.trim() || start.isPending}
          onClick={() => start.mutate()}
        >
          Start
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={start.isPending}
          onClick={() => chatStore.dismissDevCommand(chatId)}
        >
          Not now
        </Button>
      </div>
    </div>
  );
}
