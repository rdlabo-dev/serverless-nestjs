import { streamError } from './errors.js';

type Progress = (stage: string, detail?: string) => Promise<void>;
interface Delivery {
  signal?: AbortSignal;
  defer?(completion: Promise<void>): void;
  errorStatus?(error: unknown): number;
}

// Streams require an explicit Accept entry. Wildcards alone keep JSON.
export function acceptsEvents(request: Request) {
  const entries = (request.headers.get('accept') ?? '')
    .toLowerCase()
    .split(',')
    .map((part, index) => {
      const [type, ...params] = part.split(';').map(value => value.trim());
      const weight = params.find(value => value.startsWith('q='));
      const q = weight === undefined ? 1 : Number(weight.slice(2));
      return { type, index, q: q >= 0 && q <= 1 ? q : 0 };
    });
  const events = entries.find(entry => entry.type === 'text/event-stream');
  if (!events?.q) return false;
  const json =
    entries.find(entry => entry.type === 'application/json') ??
    entries.find(entry => entry.type === 'application/*') ??
    entries.find(entry => entry.type === '*/*');
  return !json || events.q > json.q || (events.q === json.q && events.index < json.index);
}

export async function streamResponse(
  complete: (signal: AbortSignal, progress: Progress) => Promise<Response>,
  delivery: Delivery = {},
) {
  const abort = new AbortController();
  const signal = delivery.signal ? AbortSignal.any([delivery.signal, abort.signal]) : abort.signal;
  const encoder = new TextEncoder();
  let output: ReadableStreamDefaultController<Uint8Array> | undefined;
  const { promise: started, resolve: open } = Promise.withResolvers<Response>();
  function event(name: string, value: string) {
    if (abort.signal.aborted) return;
    const lines = value.replace(/\r\n|\r|\n/g, '\ndata: ');
    output?.enqueue(encoder.encode('event: ' + name + '\ndata: ' + lines + '\n\n'));
  }
  const work = complete(signal, async (stage, detail) => {
    if (!output) {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          output = controller;
        },
        cancel() {
          abort.abort();
        },
      });
      open(
        new Response(body, {
          headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-store, no-transform',
            'Content-Encoding': 'identity',
          },
        }),
      );
    }
    event('progress', JSON.stringify({ stage, detail }));
  });
  const response = await Promise.race([started, work]);
  if (output) {
    const sending = work
      .then(async result => {
        if (result.ok) event('reply', await result.text());
        else event('error', streamError(result.status, result));
      })
      .catch(error => {
        if (!abort.signal.aborted) event('error', streamError(delivery.errorStatus?.(error) ?? 500));
      })
      .finally(() => {
        if (!abort.signal.aborted) output?.close();
      });
    delivery.defer?.(sending);
  }
  return response;
}
