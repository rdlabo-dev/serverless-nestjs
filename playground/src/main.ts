import { ui } from './ui-language';
import { form, FormField, maxLength, pattern, required } from '@angular/forms/signals';
import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  resource,
  signal,
  viewChild,
} from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { MatSelectModule } from '@angular/material/select';
import { MatButton } from '@angular/material/button';
import { MatCard } from '@angular/material/card';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { demos } from '../demos.js';
import { createSession } from '../run.js';
import { Toolbar, type Connection, type Demo, type Language } from './toolbar';
import { pythonSession } from '../python-session.js';
import pythonDefinitions from './python-definitions.json';
import definitions from './definitions.json';
import { inspect, inspectDefinitions, tabs, type Trace, type View } from './trace';
import { files, setupExample, type FileName } from './examples';
import { Code, Copy, Icon } from './ui';

type Entry = { question: string; trace: Trace };
type Turn = { question: string; answer: string; message?: boolean };
type Panel = 'code' | 'inspector';

@Component({
  selector: 'app-root',
  imports: [FormField, Toolbar, Code, Copy, Icon, MatButton, MatCard, MatSelectModule, MatButtonToggleModule],
  templateUrl: './playground.html',
  host: { '(window:keydown.escape)': 'expanded.set(null)' },
})
class Playground {
  readonly ui = ui;
  readonly t = ui.text;

  readonly draft = form(signal(''), field => {
    required(field);
    maxLength(field, 1000);
    pattern(field, /\S/);
  });
  private readonly injector = inject(Injector);
  private readonly log = viewChild.required<ElementRef<HTMLElement>>('log');
  readonly language = signal<Language>('ts');
  readonly demoId = signal<Demo>('restaurant');
  readonly demo = computed(() => demos[this.demoId()]);
  readonly name = computed(() =>
    ['shared', 'walkthrough'].includes(this.demoId()) ? this.demoId() : Object.keys(this.demo().tools)[0],
  );
  readonly connection = signal('Mock model');
  readonly active = computed(() => (this.demoId() === 'walkthrough' ? 'Mock model' : this.connection()));
  private provider?: Connection['provider'];
  private localId = '';
  readonly models = signal<{ slug: string; display_name: string }[]>([]);
  readonly slug = signal('');
  private session?: ReturnType<typeof createSession>;

  changeProvider({ name, provider }: Connection) {
    if (this.localId) {
      void fetch('/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + this.localId } }).catch(() => {});
      this.localId = '';
      this.models.set([]);
    }
    this.provider = provider;
    this.connection.set(name);
    this.clear();
  }
  readonly files = files;
  readonly file = signal<FileName>('tools');
  readonly source = resource({
    params: () => this.name() + (this.language() === 'py' ? '.py' : '.js'),
    loader: async ({ params, abortSignal }) => {
      const response = await fetch('./examples/' + params, { signal: abortSignal });
      if (!response.ok) throw Error('Unable to load this example.');
      return response.text();
    },
  });
  readonly code = computed(() => {
    const file = this.file();
    if (file !== 'tools') return setupExample(file, this.language(), this.demoId());
    return this.source.error() ? undefined : this.source.value();
  });
  readonly turns = signal<Turn[]>([]);
  readonly pending = signal('');
  readonly runs = signal<Entry[]>([]);
  readonly runIndex = signal(-1);
  readonly notice = signal('');
  readonly selected = computed(() => this.runs()[this.runIndex()]);
  readonly tabs = tabs;
  readonly tab = signal<View>('Model');
  readonly mode = signal<'agent' | 'mcp'>('agent');
  readonly mcp = computed(() => this.mode() === 'mcp');
  readonly preview = computed(() =>
    inspectDefinitions((this.language() === 'py' ? pythonDefinitions : definitions)[this.demoId()]),
  );

  selectFile(file: FileName) {
    this.file.set(file);
    if (file !== 'tools') this.selectMode(file);
  }

  selectMode(mode: 'agent' | 'mcp') {
    this.mode.set(mode);
    if (this.file() !== 'tools') this.file.set(mode);
    if (!this.mcp() && !this.session) this.start(this.demoId());
  }

  readonly raw = signal(false);
  readonly expanded = signal<Panel | null>(null);
  readonly detail = computed(() => {
    const tab = this.tab();
    const entry = this.selected();
    return entry && inspect(entry.trace, tab);
  });

  async ngOnInit() {
    const params = new URLSearchParams(location.search);
    if (params.get('sdk') === 'py') this.language.set('py');
    if (params.get('view') === 'mcp') this.mode.set('mcp');
    const demo = params.get('demo');
    if (demo && Object.hasOwn(demos, demo)) this.demoId.set(demo as Demo);
    if (
      location.search === '?connected' &&
      location.hostname === '127.0.0.1' &&
      document.querySelector('meta[name="local-auth"]')
    ) {
      history.replaceState(null, '', '/');
      this.pending.set('Connecting to ChatGPT…');
      try {
        const response = await fetch('/auth/claim', { method: 'POST' });
        if (!response.ok) throw Error();
        const { id, models } = await response.json();
        this.localId = id;
        this.models.set(models);
        this.slug.set(models[0].slug);
        this.connection.set('ChatGPT');
      } catch {
        this.clear();
        this.notice.set('ChatGPT session expired. Sign in again.');
        return;
      } finally {
        this.pending.set('');
      }
    }
    this.start(this.demoId());
  }

  changeLanguage(language: Language) {
    this.language.set(language);
    this.start(this.demoId());
  }

  start(id: Demo) {
    this.demoId.set(id);
    this.clear();
    if (!this.mcp() && this.active() === 'Mock model') void this.ask(this.demo().question);
  }

  clear() {
    this.turns.set([]);
    this.runs.set([]);
    this.runIndex.set(-1);
    this.notice.set('');
    if (this.mcp()) {
      this.session = undefined;
      return;
    }
    const provider = this.active() === 'Mock model' ? undefined : this.provider;
    const thread = crypto.randomUUID();
    this.session =
      this.active() === 'ChatGPT'
        ? {
            ask: async (question: string) => {
              const response = await fetch('/ask', {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + this.localId, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  demo: this.demoId(),
                  language: this.language(),
                  slug: this.slug(),
                  thread,
                  question,
                }),
              });
              if (!response.ok) throw Error();
              return response.json();
            },
          }
        : this.language() === 'py'
          ? pythonSession(this.demoId(), provider)
          : createSession(this.demoId(), provider);
  }

  expand(panel: Panel) {
    this.expanded.update(current => (current === panel ? null : panel));
  }

  async ask(value: string) {
    if (!this.session) return;
    const question = value.trim();
    this.pending.set(question);
    this.runIndex.set(-1);
    this.notice.set('');
    let turn: Turn;
    try {
      const trace = await this.session.ask(question);
      if (trace) {
        this.runs.update(runs => [...runs, { question, trace }]);
        this.runIndex.set(this.runs().length - 1);
        turn = {
          question,
          answer: trace.answer,
          message: trace.answer === 'Run failed. Check your key, provider access and usage limits.',
        };
      } else {
        this.notice.set('No tool called for this message.');
        turn = { question, answer: this.demo().hint, message: true };
      }
    } catch {
      const answer = 'Run failed. Check provider settings or start a new conversation.';
      this.notice.set(answer);
      turn = { question, answer, message: true };
    }
    this.turns.update(turns => [...turns, turn]);
    this.pending.set('');
    afterNextRender(
      () => {
        const log = this.log().nativeElement;
        log.scrollTop = log.scrollHeight;
      },
      { injector: this.injector },
    );
  }
}

bootstrapApplication(Playground).catch(console.error);
