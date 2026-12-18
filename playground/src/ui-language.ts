import { computed, signal } from '@angular/core';
import host from './host.json';

interface Language {
  code: string;
  name: string;
  messages: Record<string, string>;
}

// Hosts supply translations and trusted return paths. Never navigate to a URL from the query.
const languages: Language[] = host.languages;
const guides: Record<string, string> = host.guides;
const params = new URLSearchParams(location.search);
const locale = signal(languages.find(item => item.code === params.get('lang'))?.code ?? 'en');
const messages = computed(() => languages.find(item => item.code === locale())?.messages ?? {});
document.documentElement.lang = locale();

export const ui = {
  languages,
  locale: locale.asReadonly(),
  providers:
    document.querySelector('meta[name="local-auth"]') && location.hostname === '127.0.0.1'
      ? ['Mock model', 'OpenRouter', 'Vercel', 'ChatGPT']
      : ['Mock model', 'OpenRouter', 'Vercel'],
  guide: computed(() => {
    const slug = params.get('from') ?? '';
    const path = Object.hasOwn(guides, slug) ? guides[slug] : guides['getting-started'];
    return path ? (locale() === 'en' ? '' : '/' + locale()) + path : '';
  }),
  text(key: string, provider = '') {
    const dictionary = messages();
    const value = Object.hasOwn(dictionary, key) ? dictionary[key] : key;
    return value.replace('{provider}', () => provider);
  },
  select(code: string) {
    if (!languages.some(item => item.code === code)) return;
    locale.set(code);
    document.documentElement.lang = code;
    const url = new URL(location.href);
    url.searchParams.set('lang', code);
    history.replaceState(history.state, '', url);
  },
};
