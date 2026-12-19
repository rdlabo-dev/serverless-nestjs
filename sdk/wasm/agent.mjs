// Experimental standalone WebAssembly binding. All I/O belongs to the caller.
import init, { Turn as Runtime } from './turn_probe.js';

export async function initialize(moduleOrPath = new URL('./turn_probe_bg.wasm', import.meta.url)) {
  await init({ module_or_path: moduleOrPath });
}

export class Turn {
  #runtime;

  static open(steps, catalogJSON) {
    if (!Number.isInteger(steps) || steps < 0 || steps > 0xffffffff || typeof catalogJSON !== 'string') {
      throw new TypeError('Expected a uint32 step limit and a JSON catalog');
    }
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

  constructor({ model, tools, authorize = () => true, maxSteps = 5 }) {
    this.#model = model;
    this.#authorize = authorize;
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

  async run(question) {
    const catalog = [];
    for (const [name, tool] of this.#tools) {
      if ((await this.#authorize(name)) === true) catalog.push(tool.spec);
    }
    const turn = Turn.open(this.#steps, JSON.stringify(catalog));
    const history = [];
    let receipt = { value: null };
    let offered;
    let view;
    try {
      for (;;) {
        const request = JSON.parse(turn.step(JSON.stringify(receipt)));
        if (request.generate || request.review) {
          if (request.generate) {
            const { tools, view: plans } = request.generate;
            offered = tools.map(name => this.#tools.get(name).spec);
            view = plans;
            delete request.generate.view;
            delete request.generate.evidence;
          }
          for (const tool of offered) await this.#require(tool.name);
          const plan = request.generate ? view.generation : view.review;
          const evidence = [];
          for (const [index, replacement] of Object.entries(plan)) {
            const { call, result } = history[index];
            await this.#require(call.name);
            evidence.push({ call, result: replacement ?? result });
          }
          const input = structuredClone({ question, ...request, evidence, tools: offered });
          receipt = { value: await this.#model(input) };
        } else if (request.execute) {
          receipt = { value: [], resultBytes: [] };
          for (const call of request.execute) {
            await this.#require(call.name);
            const result = await this.#tools.get(call.name).execute(structuredClone(call.args));
            const json = JSON.stringify(result);
            const snapshot = JSON.parse(json);
            history.push({ call, result: snapshot });
            receipt.value.push(snapshot);
            receipt.resultBytes.push(new TextEncoder().encode(json).length);
          }
        } else if ('complete' in request) {
          for (const { call } of history) await this.#require(call.name);
          return request.complete;
        } else {
          throw new Error(request.stop ?? 'Unexpected runtime request');
        }
      }
    } finally {
      turn.close();
    }
  }
}
