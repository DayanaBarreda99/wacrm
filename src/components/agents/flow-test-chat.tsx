'use client';

import { useEffect, useRef, useState } from 'react';
import { FileText, Loader2, RotateCcw, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { AiPlayground } from '@/components/agents/ai-playground';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { OutgoingMessage } from '@/lib/flows/interpret';
import type { SimulationEvent, SimulationState } from '@/lib/flows/simulate';
import { cn } from '@/lib/utils';

type Entry =
  | { from: 'client'; text: string }
  | { from: 'bot'; message: OutgoingMessage }
  | { from: 'system'; event: SimulationEvent };

interface TurnResponse {
  messages: OutgoingMessage[];
  events: SimulationEvent[];
  state: SimulationState;
  echo: string;
}

const optionsOf = (message: OutgoingMessage) =>
  message.kind === 'buttons'
    ? message.options
    : message.kind === 'list'
      ? message.sections.flatMap((s) => s.rows)
      : [];

const textOf = (message: OutgoingMessage) =>
  message.kind === 'media' ? (message.caption ?? '') : message.text;

/** Talk to the assistant as a client would. Nothing goes to WhatsApp. */
export function FlowTestChat({ onGoToSetup }: { onGoToSetup?: () => void }) {
  const t = useTranslations('Agents.testChat');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [state, setState] = useState<SimulationState | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [noFlow, setNoFlow] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [entries, sending]);

  async function send(text: string, replyId?: string) {
    if (!text.trim() || sending) return;
    setSending(true);
    setInput('');
    try {
      const transcript = entries.flatMap((e) =>
        e.from === 'client'
          ? [{ role: 'user', content: e.text }]
          : e.from === 'bot' && textOf(e.message)
            ? [{ role: 'assistant', content: textOf(e.message) }]
            : [],
      );
      const res = await fetch('/api/assistant/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, reply_id: replyId, state, transcript }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        if (body?.code === 'no_flow') setNoFlow(true);
        else toast.error(body?.error ?? t('error'));
        setInput(replyId ? '' : text);
        return;
      }
      const turn = body as TurnResponse;
      setState(turn.state);
      setEntries((all) => [
        ...all,
        { from: 'client', text: turn.echo },
        ...turn.messages.map((message): Entry => ({ from: 'bot', message })),
        ...turn.events.map((event): Entry => ({ from: 'system', event })),
      ]);
    } catch {
      toast.error(t('error'));
      setInput(replyId ? '' : text);
    } finally {
      setSending(false);
    }
  }

  if (noFlow) {
    return (
      <div className="space-y-4">
        <p className="rounded-lg border border-border bg-card p-3 text-sm text-muted-foreground">
          {t('noFlow')}
        </p>
        <AiPlayground onGoToSetup={onGoToSetup} />
      </div>
    );
  }

  const lastBot = entries.findLastIndex((e) => e.from === 'bot');
  return (
    <div className="flex h-[65vh] min-h-[420px] flex-col rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        <Button
          variant="ghost"
          size="sm"
          disabled={entries.length === 0 || sending}
          onClick={() => {
            setEntries([]);
            setState(null);
          }}
        >
          <RotateCcw className="size-4" />
          {t('reset')}
        </Button>
      </div>

      <div ref={scrollRef} role="log" aria-label={t('title')} className="flex-1 space-y-3 overflow-y-auto p-4">
        {entries.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">{t('empty')}</p>
        ) : null}
        {entries.map((entry, i) =>
          entry.from === 'system' ? (
            <p key={i} className="text-center text-xs text-amber-300">
              {t(`events.${entry.event}`)}
            </p>
          ) : entry.from === 'client' ? (
            <Bubble key={i} mine>
              {entry.text}
            </Bubble>
          ) : (
            <div key={i} className="space-y-2">
              <Bubble>
                {entry.message.kind === 'media' ? <Media message={entry.message} /> : null}
                {textOf(entry.message)}
              </Bubble>
              {optionsOf(entry.message).length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {optionsOf(entry.message).map((option) => (
                    <Button
                      key={option.id}
                      size="sm"
                      variant="outline"
                      disabled={sending || i !== lastBot || state?.status !== 'active'}
                      onClick={() => void send(option.title, option.id)}
                    >
                      {option.title}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          ),
        )}
        {sending ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : null}
      </div>

      <form
        className="flex gap-2 border-t border-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
      >
        <Input
          aria-label={t('placeholder')}
          placeholder={t('placeholder')}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          autoComplete="off"
        />
        <Button type="submit" aria-label={t('send')} disabled={!input.trim() || sending}>
          <Send className="size-4" />
        </Button>
      </form>
    </div>
  );
}

function Bubble({ mine, children }: { mine?: boolean; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        'w-fit max-w-[85%] rounded-2xl px-3.5 py-2 text-sm break-words whitespace-pre-wrap',
        mine ? 'ml-auto bg-primary text-primary-foreground' : 'bg-muted text-foreground',
      )}
    >
      {children}
    </div>
  );
}

function Media({ message }: { message: Extract<OutgoingMessage, { kind: 'media' }> }) {
  if (message.media === 'image') {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- the public URL WhatsApp would fetch
      <img src={message.link} alt="" className="mb-2 max-h-56 rounded-lg" />
    );
  }
  if (message.media === 'video') {
    return <video src={message.link} controls preload="metadata" className="mb-2 max-h-56 rounded-lg" />;
  }
  return (
    <a
      href={message.link}
      target="_blank"
      rel="noreferrer"
      className="mb-1 flex items-center gap-2 text-primary hover:underline"
    >
      <FileText className="size-4" />
      {message.filename ?? message.link}
    </a>
  );
}
