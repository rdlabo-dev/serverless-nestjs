import { Component, computed, inject, input, signal } from '@angular/core';
import { Clipboard } from '@angular/cdk/clipboard';

const paths = {
  demo: 'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 14H21V21H14Z',
  wine: 'M6 3H18L19 10A7 7 0 0 1 5 10ZM6 8H18M12 17V21M8 21H16',
  moon: 'M21 13A9 9 0 1 1 11 3A7 7 0 0 0 21 13Z',
  sun: 'M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12M12 1V3M12 21V23M1 12H3M21 12H23M4 4L5.5 5.5M18.5 18.5L20 20M4 20L5.5 18.5M18.5 5.5L20 4',
  code: 'M8 7L3 12L8 17M16 7L21 12L16 17M14 4L10 20',
  expand: 'M4 9V4H9M15 4H20V9M20 15V20H15M9 20H4V15',
  shrink: 'M9 4V9H4M15 4V9H20M20 15H15V20M4 15H9V20',
  guests: 'M10 5a3 3 0 1 1 0 6 3 3 0 1 1 0-6ZM3 19V18Q3 14 10 14T17 18V19ZM16 5Q21 8 16 11M19 15Q22 16 22 19',
  chat: 'M5 4H19Q21 4 21 6V16Q21 18 19 18H9L3 22V6Q3 4 5 4Z M8 9H16M8 13H13',
  inspect: 'M8 5H5V19H8 M16 5H19V19H16 M9 12H15M12 9V15',
  copy: 'M9 9H20V21H9Z M5 15H3V3H14V5',
  reset: 'M5 5V10H10 M5 10A8 8 0 1 1 5 16',
  send: 'M3 4L21 12L3 20L5 12ZM5 12H13',
  check: 'M4 12L10 18L20 6',
  success: 'M12 0a12 12 0 1 0 0 24a12 12 0 1 0 0-24ZM5 12l1.8-1.8 3.4 3.4 7-7L19 8.4l-8.8 8.8Z',
};

@Component({
  selector: 'app-icon',
  template: `<svg
    aria-hidden="true"
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path [attr.d]="path()" />
  </svg>`,
})
export class Icon {
  readonly name = input.required<string>();
  readonly path = computed(() => paths[this.name() as keyof typeof paths]);
}

@Component({
  selector: 'app-copy',
  imports: [Icon],
  template: `<button class="icon" [attr.aria-label]="label()" [title]="label()" [disabled]="!text()" (click)="copy()">
    <app-icon [name]="copied() ? 'check' : 'copy'" />
  </button>`,
})
export class Copy {
  private readonly clipboard = inject(Clipboard);
  readonly text = input.required<string>();
  readonly label = input.required<string>();
  readonly copied = signal(false);

  copy() {
    this.copied.set(this.clipboard.copy(this.text()));
    setTimeout(() => this.copied.set(false), 1200);
  }
}

const pattern =
  /('[^']*'|"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:import|from|const|export|return|if|def|raise|else|function|type|for|in)\b|\b\d+\b|\b\w+(?=\()|ToolKind|Read)/g;

@Component({
  selector: 'app-code',
  template: `<pre
    tabindex="0"
    [scrollTop]="0"
    [class.wrap]="wrap()"
  >@for (line of lines(); track $index) {<span class="line">@for (part of line; track $index) {<span [class]="part.kind">{{part.text}}</span>}</span>}</pre>`,
  host: { class: 'min-h-0 flex flex-col' },
})
export class Code {
  readonly text = input.required<string>();
  readonly wrap = input(false);
  readonly lines = computed(() =>
    this.text()
      .trimEnd()
      .split('\n')
      .map(line =>
        line.split(pattern).map((text, index) => ({
          text,
          kind:
            index % 2 === 0
              ? ''
              : /^['"]/.test(text)
                ? 'string'
                : /^(import|from|const|export|return|if|def|raise|else|function|type|for|in)$/.test(text)
                  ? 'keyword'
                  : 'fn',
        })),
      ),
  );
}
