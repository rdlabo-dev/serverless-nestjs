// Experimental standalone WebAssembly binding. All I/O belongs to the caller.
import init, { Turn as Runtime } from './turn_probe.js';

export async function initialize(moduleOrPath = new URL('./turn_probe_bg.wasm', import.meta.url)) {
  await init({ module_or_path: moduleOrPath });
}

// Copy only JSON data before stringify can turn invalid values into null or omit them.
// Track the current path so independent fields can share a value.
function jsonSnapshot(value, path = new Set()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) return value;
  if (typeof value !== 'object' || path.has(value)) throw new TypeError('Expected an acyclic JSON value');
  if (Object.getOwnPropertySymbols(value).length) throw new TypeError('JSON keys must be strings');
  path.add(value);
  let copy;
  if (Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length !== value.length || keys.some((key, index) => key !== String(index))) {
      throw new TypeError('Expected a dense JSON array');
    }
    copy = keys.map(key => jsonSnapshot(value[key], path));
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError('Expected a plain JSON object');
    copy = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonSnapshot(item, path)]));
  }
  path.delete(value);
  return copy;
}

function checkSteps(steps) {
  if (!Number.isInteger(steps) || steps < 0 || steps > 0xffffffff) throw new TypeError('Expected a uint32 step limit');
}

export class Turn {
  #runtime;

  static open(steps, catalogJSON) {
    if (steps !== undefined) checkSteps(steps);
    if (typeof catalogJSON !== 'string') throw new TypeError('Expected a JSON catalog');
    const turn = new Turn();
    turn.#runtime = steps === undefined ? Runtime.configured('{}', catalogJSON) : new Runtime(steps, catalogJSON);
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
      const spec = jsonSnapshot({ name, kind: 'read', parameters, description });
      this.#tools.set(name, { spec, execute });
    }
  }

  async #require(name) {
    if (!this.#tools.has(name) || (await this.#authorize(name)) !== true) throw new Error('forbidden');
  }

  async #modelInput(question, request, generation, readResults) {
    const offeredTools = generation.tools.map(name => this.#tools.get(name).spec);
    for (const tool of offeredTools) await this.#require(tool.name);
    const evidence = [];
    const plan = request.generate ? generation.view.generation : generation.view.review;
    for (const [index, replacement] of Object.entries(plan)) {
      const { call, result } = readResults[index];
      await this.#require(call.name);
      evidence.push({ call, result: replacement ?? result });
    }
    if (request.review) {
      return structuredClone({
        question,
        review: request.review,
        rubric: request.rubric,
        tools: offeredTools,
        evidence,
      });
    }
    const { system, tools: names, maxParallelReads, replies, required, rejectedArguments } = request.generate;
    const generate = { system, tools: names, maxParallelReads, replies, required, rejectedArguments };
    return structuredClone({ question, generate, tools: offeredTools, evidence });
  }

  async #read(calls, readResults) {
    const value = [];
    const resultBytes = [];
    for (const call of calls) {
      await this.#require(call.name);
      const result = await this.#tools.get(call.name).execute(structuredClone(call.args));
      const snapshot = jsonSnapshot(result);
      const json = JSON.stringify(snapshot);
      readResults.push({ call, result: snapshot });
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
    const turn = Turn.open(this.#steps, JSON.stringify(catalog));
    const readResults = [];
    let receipt = { value: null };
    let generation;
    try {
      for (;;) {
        const request = JSON.parse(turn.step(JSON.stringify(receipt)));
        if (request.generate || request.review) {
          // Reviews use the same catalog and evidence plan as the proposal.
          if (request.generate) generation = request.generate;
          const input = await this.#modelInput(question, request, generation, readResults);
          receipt = { value: jsonSnapshot(await this.#model(input)) };
        } else if (request.execute) {
          receipt = await this.#read(request.execute, readResults);
        } else if ('complete' in request) {
          for (const { call } of readResults) await this.#require(call.name);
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
