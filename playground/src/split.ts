import { Directive, ElementRef, HostAttributeToken, OnDestroy, OnInit, inject } from '@angular/core';

@Directive({
  selector: '[appSplit]',
  host: {
    role: 'separator',
    tabindex: '0',
    '[attr.aria-orientation]': "columns ? 'vertical' : 'horizontal'",
    '(pointerdown)': 'start($event)',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'finish($event)',
    '(lostpointercapture)': 'drag = undefined',
    '(dblclick)': 'reset()',
    '(keydown)': 'key($event)',
  },
})
export class Split implements OnInit, OnDestroy {
  readonly columns = inject(new HostAttributeToken('appSplit')) === 'columns';
  private readonly handle = inject(ElementRef<HTMLElement>).nativeElement;
  private readonly property = this.columns ? '--columns' : '--rows';
  private readonly storageKey = 'agent-inside.playground.' + this.property.slice(2);
  private readonly minimum = 320;
  private readonly otherMinimum = this.columns ? 400 : 160;
  private readonly axis = this.columns ? 'width' : 'height';
  private readonly coordinate = this.columns ? 'clientX' : 'clientY';
  private readonly observer = new ResizeObserver(() => this.updateRange());
  private sizes?: { first: number; total: number; min: number; max: number };
  drag?: { offset: number; ratio?: number };

  ngOnInit() {
    const handle = this.handle;
    try {
      const ratio = Number(localStorage.getItem(this.storageKey));
      if (ratio > 0 && ratio < 1) this.apply(ratio);
    } catch {
      // Storage can be disabled in embedded playgrounds.
    }
    this.observer.observe(handle.previousElementSibling!);
    this.observer.observe(handle.nextElementSibling!);
  }

  ngOnDestroy() {
    this.observer.disconnect();
  }

  // Measure the panels themselves so padding and the handle never enter the ratio.
  private updateRange() {
    const handle = this.handle;
    if (!handle.offsetWidth) {
      this.drag = undefined;
      return;
    }
    const first = handle.previousElementSibling!.getBoundingClientRect()[this.axis];
    const total = first + handle.nextElementSibling!.getBoundingClientRect()[this.axis];
    const min = this.minimum;
    const max = total - this.otherMinimum;
    for (const [name, value] of Object.entries({ min, max, now: first })) {
      handle.setAttribute('aria-value' + name, String(Math.round((100 * value) / total)));
    }
    this.sizes = { first, total, min, max };
  }

  private apply(ratio: number) {
    const style = this.handle.parentElement!.style;
    style.setProperty(
      this.property,
      `minmax(${this.minimum}px, ${ratio}fr) 14px minmax(${this.otherMinimum}px, ${1 - ratio}fr)`,
    );
  }

  private resize(position: number) {
    const { total, min, max } = this.sizes!;
    const ratio = Math.max(min, Math.min(max, position)) / total;
    this.apply(ratio);
    return ratio;
  }

  private save(ratio?: number) {
    try {
      if (ratio === undefined) localStorage.removeItem(this.storageKey);
      else localStorage.setItem(this.storageKey, String(ratio));
    } catch {
      // Resizing also works without persistence.
    }
  }

  reset() {
    this.handle.parentElement!.style.removeProperty(this.property);
    this.save();
  }

  start(event: PointerEvent) {
    if (!this.sizes || !event.isPrimary || event.button !== 0) return;
    this.handle.setPointerCapture(event.pointerId);
    this.drag = { offset: event[this.coordinate] - this.sizes.first };
  }

  move(event: PointerEvent) {
    if (this.drag && this.handle.hasPointerCapture(event.pointerId)) {
      this.drag.ratio = this.resize(event[this.coordinate] - this.drag.offset);
    }
  }

  finish(event: PointerEvent) {
    if (this.drag?.ratio && this.handle.hasPointerCapture(event.pointerId)) this.save(this.drag.ratio);
  }

  key(event: KeyboardEvent) {
    this.updateRange();
    if (!this.sizes) return;
    const [less, more] = this.columns ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    if (event.key === 'Enter') this.reset();
    else if (event.key === less || event.key === more)
      this.save(this.resize(this.sizes.first + (event.key === less ? -16 : 16)));
    else return;
    event.preventDefault();
  }
}
