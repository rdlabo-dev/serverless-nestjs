// Experimental standalone WebAssembly binding. All I/O belongs to the caller.
import init, { Turn as Runtime } from './turn_probe.js';

export async function initialize(moduleOrPath = new URL('./turn_probe_bg.wasm', import.meta.url)) {
  await init({ module_or_path: moduleOrPath });
}

function checkSteps(steps) {
  if (!Number.isInteger(steps) || steps < 0 || steps > 0xffffffff) throw new TypeError('Expected a uint32 step limit');
}

export class Turn {
  #runtime;

  static open(steps, catalogJSON) {
    checkSteps(steps);
    if (typeof catalogJSON !== 'string') throw new TypeError('Expected a JSON catalog');
    const turn = new Turn();
    turn.#runtime = new Runtime(steps, catalogJSON);
    return turn;
  }

  step(receiptJSON) {
    if (!this.#runtime || typeof receiptJSON !== 'string') throw new Error('Closed turn or invalid receipt');
    return this.#runtime.step(receiptJSON);
  }

  close() {
    this.#runtime?.free();
    this.#runtime = undefined;
  }
}

export class Agent {
  #model;
  #tools = new Map();
  #authorize;
  #steps;

  constructor({ model, tools, authorize = () => true, maxSteps }) {
    this.#model = model;
    this.#authorize = authorize;
    if (maxSteps !== undefined) checkSteps(maxSteps);
    this.#steps = maxSteps;
    for (const [name, { parameters, execute, description = '' }] of Object.entries(tools)) {
      if (typeof execute !== 'function') throw new TypeError('Expected a read handler');
      const spec = structuredClone({ name, kind: 'read', parameters, description });
      this.#tools.set(name, { spec, execute });
    }
  }

  async #require(name) {
    if (!this.#tools.has(name) || (await this.#authorize(name)) !== true) throw new Error('forbidden');
  }

  async #modelInput(question, request, scope, history) {
    const { tools, view } = scope;
    for (const tool of tools) await this.#require(tool.name);
    const evidence = [];
    const plan = request.generate ? view.generation : view.review;
    for (const [index, replacement] of Object.entries(plan)) {
      const { call, result } = history[index];
      await this.#require(call.name);
      evidence.push({ call, result: replacement ?? result });
    }
    if (request.review) {
      return structuredClone({ question, review: request.review, rubric: request.rubric, tools, evidence });
    }
    const { system, tools: names, maxParallelReads, replies, required, rejectedArguments } = request.generate;
    const generate = { system, tools: names, maxParallelReads, replies, required, rejectedArguments };
    return structuredClone({ question, generate, tools, evidence });
  }

  async #read(calls, history) {
    const value = [];
    const resultBytes = [];
    for (const call of calls) {
      await this.#require(call.name);
      const result = await this.#tools.get(call.name).execute(structuredClone(call.args));
      const json = JSON.stringify(result);
      const snapshot = JSON.parse(json);
      history.push({ call, result: snapshot });
      value.push(snapshot);
      resultBytes.push(new TextEncoder().encode(json).length);
    }
    return { value, resultBytes };
  }

  async run(question) {
    const catalog = [];
    for (const [name, tool] of this.#tools) {
      if ((await this.#authorize(name)) === true) catalog.push(tool.spec);
    }
    const turn = Runtime.configured(JSON.stringify({ maxSteps: this.#steps }), JSON.stringify(catalog));
    const history = [];
    let receipt = { value: null };
    let scope;
    try {
      for (;;) {
        const request = JSON.parse(turn.step(JSON.stringify(receipt)));
        if (request.generate || request.review) {
          if (request.generate) {
            const { tools, view } = request.generate;
            scope = { tools: tools.map(name => this.#tools.get(name).spec), view };
          }
          const input = await this.#modelInput(question, request, scope, history);
          receipt = { value: await this.#model(input) };
        } else if (request.execute) {
          receipt = await this.#read(request.execute, history);
        } else if ('complete' in request) {
          for (const { call } of history) await this.#require(call.name);
          return request.complete;
        } else {
          throw new Error(request.stop ?? 'Unexpected runtime request');
        }
      }
    } finally {
      turn.free();
    }
  }
}
