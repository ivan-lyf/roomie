import { readFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import {
  type Category,
  type Floorplan,
  type GenerationInputs,
  intentErrors,
  LayoutIntent,
  type Placement,
  type Product,
} from '@roomie/schema';
import { z } from 'zod';
import { type ClaudeEffort, readerError, usageOf } from '../plan-reader/claude';
import { orBackup } from '../plan-reader/backup';
import { geminiGenerate, type GeminiRequestOptions } from '../plan-reader/gemini';
import { ReaderError, type ReaderUsage, spent } from '../plan-reader/reader';
import { type Candidates, candidatesText } from './candidates';
import { describeHome } from './describe';

// The LLM's part of furnishing (PLAN.md M4): one call for the whole home, answering with a
// LayoutIntent (what goes where, as relations, never coordinates). The answer is checked: a
// malformed one, or one that picks products it wasn't offered, leaves out a must-have or goes
// over budget, is sent back once with what's wrong.

const intentPrompt = (version: string) => ({
  version,
  text: readFileSync(new URL(`../prompts/${version}.md`, import.meta.url), 'utf8'),
});

/** The prompts that ask for an intent, versioned: every layout records which one it used. */
export const LAYOUT_INTENT_PROMPTS = {
  v1: intentPrompt('layout-intent.v1'),
  /** v1 with rules from published design guidance (docs/design-rules.md), on trial (M7b). */
  v2: intentPrompt('layout-intent.v2'),
};
export type IntentPrompt = (typeof LAYOUT_INTENT_PROMPTS)[keyof typeof LAYOUT_INTENT_PROMPTS];

/** The prompt intents are asked with unless another is chosen. */
export const LAYOUT_INTENT_PROMPT: IntentPrompt = LAYOUT_INTENT_PROMPTS.v1;

/** Added to it to furnish one room again around the rest of the home (M5). */
export const LAYOUT_ROOM_PROMPT = {
  version: 'layout-room.v1',
  text: readFileSync(new URL('../prompts/layout-room.v1.md', import.meta.url), 'utf8'),
};

/** An intent runs a few thousand tokens, plus the model's reasoning. */
const MAX_TOKENS = 32_000;
const TIMEOUT_MS = 300_000;

/** What each style means, in the words the person picked it by. */
const STYLE_WORDS: Record<GenerationInputs['style'], string> = {
  scandinavian: 'light & natural: pale wood, white, soft textiles',
  modern: 'clean & modern: simple shapes, darker tones, little clutter',
  warm_minimal: 'warm & simple: few pieces, warm wood and earthy colours',
};

const FORMAT = (() => {
  const { type, schema } = zodOutputFormat(LayoutIntent);
  return { type, schema };
})();

/** Everything one home's intent is asked from and checked against. */
export type IntentRequest = {
  plan: Floorplan;
  inputs: GenerationInputs;
  candidates: Candidates;
  /** Furnishing rooms again: what the other rooms keep, and what these rooms hold now. */
  again?: {
    kept: readonly Placement[];
    now: readonly Placement[];
    products: ReadonlyMap<string, Product>;
  };
};

export type IntentResult = {
  intent: LayoutIntent;
  /** What's still wrong with it after asking again, for the pipeline to work round. */
  problems: string[];
  model: string;
  usage: ReaderUsage;
  durationMs: number;
  /** The conversation so far, to ask for a repair in. */
  messages: Anthropic.MessageParam[];
};

/** The parts of the SDK client the writer uses, so tests can stand in for it. */
export type IntentClient = { messages: Pick<Anthropic['messages'], 'stream'> };

export type IntentOptions = {
  apiKey: string;
  model: string;
  effort: ClaudeEffort;
  client?: IntentClient;
  timeoutMs?: number;
  /** By default LAYOUT_INTENT_PROMPT. */
  prompt?: IntentPrompt;
};

export interface IntentWriter {
  model: string;
  promptVersion: string;
  /** Asks for a home's intent. */
  write(request: IntentRequest, signal?: AbortSignal): Promise<IntentResult>;
  /** Asks again in the same conversation, with what went wrong placing the last intent. */
  repair(
    previous: IntentResult,
    request: IntentRequest,
    feedback: string,
    signal?: AbortSignal,
  ): Promise<IntentResult>;
}

const cad = (v: number) => `$${v.toLocaleString('en-CA', { maximumFractionDigits: 0 })}`;

/** What the person asked for, in words. */
export function inputsText(plan: Floorplan, inputs: GenerationInputs): string {
  const name = (id: string) => plan.rooms.find((r) => r.id === id)?.name ?? id;
  const musts = Object.entries(inputs.mustHaves)
    .filter(([, categories]) => categories.length > 0)
    .map(([id, categories]) => `${name(id)} (${id}): ${categories.join(', ')}`);
  return [
    `Rooms to furnish: ${inputs.roomIds.map((id) => `${name(id)} (${id})`).join(', ')}.`,
    `Budget: ${cad(inputs.budgetCad)} CAD for everything.`,
    `Style: ${inputs.style} (${STYLE_WORDS[inputs.style]}).`,
    musts.length > 0 ? `Must have: ${musts.join('; ')}.` : 'No must-haves.',
  ].join('\n');
}

/** What's wrong with an intent for this request, in words the LLM can act on. */
export function intentProblems(intent: LayoutIntent, request: IntentRequest): string[] {
  const { plan, inputs, candidates } = request;
  const offered = new Map<string, Product>(
    [...candidates.values()].flat().map((p) => [p.articleNo, p]),
  );
  const problems = intentErrors(intent, new Set(inputs.roomIds), new Set(offered.keys()));
  for (const id of inputs.roomIds) {
    const room = intent.rooms.find((r) => r.roomId === id);
    const name = plan.rooms.find((r) => r.id === id)?.name ?? id;
    if (!room) {
      problems.push(`${name} (${id}) wasn't furnished.`);
      continue;
    }
    const has = new Set<Category>(
      room.items.flatMap((i) => {
        const p = offered.get(i.articleNo);
        return p ? [p.category] : [];
      }),
    );
    for (const c of inputs.mustHaves[id] ?? []) {
      if (!has.has(c)) problems.push(`${name} (${id}) must have a ${c}, and has none.`);
    }
  }
  const total = intent.rooms
    .flatMap((r) => r.items)
    .reduce((s, i) => s + (offered.get(i.articleNo)?.priceCad ?? 0), 0);
  if (total > inputs.budgetCad) {
    problems.push(
      `Everything adds up to ${cad(total)}, ${cad(total - inputs.budgetCad)} over the ` +
        `${cad(inputs.budgetCad)} budget: choose cheaper or fewer pieces.`,
    );
  }
  return problems;
}

/** The intent in an answer's text; throws with what's wrong when it's cut off or malformed. */
function parseIntent({ text, cutOff }: Pick<Answer, 'text' | 'cutOff'>): LayoutIntent {
  if (cutOff) throw new Error('the answer was cut off');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new Error(`not JSON (${e instanceof Error ? e.message : String(e)})`, { cause: e });
  }
  const parsed = LayoutIntent.safeParse(json);
  if (!parsed.success) throw new Error(z.prettifyError(parsed.error));
  return parsed.data;
}

/** The first message: the prompt, the home, what was asked for, and the catalog to pick from. */
export function intentMessage(
  request: IntentRequest,
  prompt: IntentPrompt = LAYOUT_INTENT_PROMPT,
): string {
  const { plan, inputs, candidates, again } = request;
  return [
    prompt.text,
    ...(again ? [LAYOUT_ROOM_PROMPT.text] : []),
    '# The home',
    describeHome(plan, inputs.roomIds),
    '# What the person asked for',
    inputsText(plan, inputs),
    ...(again
      ? [
          '# Kept as they are',
          furnitureText(plan, again.kept, again.products),
          '# In the room now',
          furnitureText(plan, again.now, again.products),
        ]
      : []),
    '# The catalog',
    candidatesText(candidates),
  ].join('\n\n');
}

/** Furniture by room: each product's name, colour and material. */
export function furnitureText(
  plan: Floorplan,
  furniture: readonly Placement[],
  products: ReadonlyMap<string, Product>,
): string {
  const lines = plan.rooms.flatMap((room) => {
    const items = furniture.flatMap((f) => {
      const p = f.roomId === room.id ? products.get(f.articleNo) : undefined;
      return p ? [[p.name, p.color, p.material].filter(Boolean).join(', ')] : [];
    });
    return items.length > 0 ? [`- ${room.name} (${room.id}): ${items.join('; ')}.`] : [];
  });
  return lines.length > 0 ? lines.join('\n') : 'Nothing.';
}

/** One answer from a model, whichever it is. */
type Answer = {
  text: string;
  cutOff: boolean;
  model: string;
  usage: ReaderUsage;
  /** The answer as the conversation keeps it, to go on from. */
  content: Anthropic.MessageParam['content'];
};

/** A model to furnish with: sends it the conversation so far, and gives its answer. */
type Sender = {
  /** What it's called in errors. */
  name: string;
  /** The model it asks first. */
  model: string;
  send(messages: Anthropic.MessageParam[], signal: AbortSignal): Promise<Answer>;
};

/**
 * An intent writer on any model: one request per home, and one more when the answer is cut off,
 * malformed or breaks the request's rules.
 */
function intentWriter(
  sender: Sender,
  options: { timeoutMs?: number | undefined; prompt?: IntentPrompt | undefined },
): IntentWriter {
  const prompt = options.prompt ?? LAYOUT_INTENT_PROMPT;

  async function ask(
    messages: Anthropic.MessageParam[],
    request: IntentRequest,
    signal?: AbortSignal,
  ): Promise<IntentResult> {
    const started = Date.now();
    const timeout = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
    const both = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const usage: ReaderUsage = { inputTokens: 0, outputTokens: 0 };
    let model = sender.model;
    let last: { intent: LayoutIntent; problems: string[] } | undefined;
    let problem = '';
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const answer = await sender.send(messages, both);
        model = answer.model;
        usage.inputTokens += answer.usage.inputTokens;
        usage.outputTokens += answer.usage.outputTokens;
        messages.push({ role: 'assistant', content: answer.content });
        try {
          const intent = parseIntent(answer);
          const problems = intentProblems(intent, request);
          last = { intent, problems };
          if (problems.length === 0) break;
          problem = problems.join('\n');
        } catch (e) {
          problem = e instanceof Error ? e.message : String(e);
        }
        if (attempt === 0) {
          messages.push({
            role: 'user',
            content:
              `That answer has problems:\n${problem}\n` +
              'Answer again with the whole home, as JSON that matches the schema.',
          });
        }
      }
      if (!last) {
        const why = `${sender.name}'s answer wasn't a usable intent, twice: ${problem}`;
        throw new ReaderError(why, 502);
      }
    } catch (e) {
      // What was used before it failed still costs that.
      throw spent(e, usage);
    }
    return { ...last, model, usage, durationMs: Date.now() - started, messages };
  }

  return {
    model: sender.model,
    promptVersion: prompt.version,
    write: (request, signal) =>
      ask([{ role: 'user', content: intentMessage(request, prompt) }], request, signal),
    repair: (previous, request, feedback, signal) =>
      ask(
        [
          ...previous.messages,
          {
            role: 'user',
            content:
              `The layout program couldn't place everything:\n${feedback}\n` +
              'Change what you need to (smaller pieces, fewer pieces, another budget split) and ' +
              'answer again with the whole home, as JSON that matches the schema.',
          },
        ],
        request,
        signal,
      ),
  };
}

/** An intent writer on the Claude API, streaming. */
export function claudeIntentWriter(options: IntentOptions): IntentWriter {
  const client = options.client ?? new Anthropic({ apiKey: options.apiKey });
  const { model, effort } = options;
  return intentWriter(
    {
      name: 'Claude',
      model,
      async send(messages, signal) {
        let message: Anthropic.Message;
        try {
          message = await client.messages
            .stream(
              {
                model,
                max_tokens: MAX_TOKENS,
                output_config: { effort, format: FORMAT },
                messages,
              },
              { signal },
            )
            .finalMessage();
        } catch (e) {
          if (signal.aborted) throw new ReaderError("Claude didn't answer in time.", 504);
          throw readerError(e, model);
        }
        if (message.stop_reason === 'refusal') {
          const why = message.stop_details?.category ?? 'no reason given';
          const refused = new ReaderError(`Claude declined to furnish the home (${why}).`, 502);
          throw spent(refused, usageOf(message));
        }
        return {
          text: message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''),
          cutOff: message.stop_reason === 'max_tokens',
          model,
          usage: usageOf(message),
          content: message.content,
        };
      },
    },
    options,
  );
}

/** LayoutIntent for Gemini, whose schemas have `enum` but not `const`. */
export const GEMINI_INTENT_SCHEMA = (() => {
  const plain = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(plain);
    if (typeof node !== 'object' || node === null) return node;
    return Object.fromEntries(
      Object.entries(node)
        .filter(([key]) => key !== '$schema')
        .map(([key, value]) => (key === 'const' ? ['enum', [value]] : [key, plain(value)])),
    );
  };
  return plain(z.toJSONSchema(LayoutIntent)) as Record<string, unknown>;
})();

const GEMINI_CONFIG = {
  responseMimeType: 'application/json',
  responseJsonSchema: GEMINI_INTENT_SCHEMA,
  maxOutputTokens: MAX_TOKENS,
};

/** A message's text: all there is in one Gemini wrote, or was sent. */
const textOf = (content: Anthropic.MessageParam['content']) =>
  typeof content === 'string'
    ? content
    : content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');

/**
 * An intent writer on the Gemini API. A model that's busy or out of its quota hands over to the
 * next. The conversation is kept as plain text, so Claude can go on from it.
 */
export function geminiIntentWriter(
  options: GeminiRequestOptions & {
    models: readonly string[];
    timeoutMs?: number;
    prompt?: IntentPrompt;
  },
): IntentWriter {
  const [primary] = options.models;
  if (!primary) throw new Error('The Gemini intent writer needs a model.');
  return intentWriter(
    {
      name: 'Gemini',
      model: primary,
      async send(messages, signal) {
        const contents = messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: textOf(m.content) }],
        }));
        const unavailable: ReaderError[] = [];
        for (const model of options.models) {
          try {
            const answer = await geminiGenerate(
              options,
              model,
              contents,
              GEMINI_CONFIG,
              'intent',
              signal,
            );
            return {
              text: answer.text,
              cutOff: answer.finishReason === 'MAX_TOKENS',
              model,
              usage: answer.usage,
              // Claude refuses an empty message.
              content: answer.text || '(no answer)',
            };
          } catch (e) {
            if (!(e instanceof ReaderError) || !e.unavailable) throw e;
            unavailable.push(e);
          }
        }
        const reasons = unavailable.map((e) => e.message).join(' ');
        throw new ReaderError(`No Gemini model could furnish the home: ${reasons}`, 429, true);
      },
    },
    options,
  );
}

/** A writer that has `backup` furnish what `first` can't, and repair what the backup wrote. */
export function writerWithBackup(first: IntentWriter, backup: IntentWriter): IntentWriter {
  const models = { first: first.model, second: backup.model };
  const byBackup = new WeakSet<IntentResult>();
  const mark = (result: IntentResult) => {
    byBackup.add(result);
    return result;
  };
  return {
    model: first.model,
    promptVersion: first.promptVersion,
    write: (request, signal) =>
      orBackup(
        models,
        () => first.write(request, signal),
        async () => mark(await backup.write(request, signal)),
        signal,
      ),
    async repair(previous, request, feedback, signal) {
      const again = async () => mark(await backup.repair(previous, request, feedback, signal));
      if (byBackup.has(previous)) return again();
      return orBackup(
        models,
        () => first.repair(previous, request, feedback, signal),
        again,
        signal,
      );
    },
  };
}
