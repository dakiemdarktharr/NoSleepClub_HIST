import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { LOCALES, languageNames, translate, type Locale, type MessageKey, type Params } from './catalog';
import { localizeMessage } from './runtime';
import { BRAND } from '../brand';
const fontLoads = {
  en: () => Promise.resolve(), vi: () => Promise.resolve(),
  ko: () => import('./ko.css'), zh: () => import('./zh.css'),
  ja: () => import('./ja.css'), ru: () => import('./ru.css'),
};
function remembered(): Locale {
  try { const value = localStorage.getItem('hist-locale-v1'); return LOCALES.includes(value as Locale) ? value as Locale : 'en'; } catch { return 'en'; }
}
const Context = createContext<{
  locale: Locale; setLocale: (value: Locale) => void;
  t: (key: MessageKey, params?: Params) => string; m: (text: string) => string;
}>({ locale: 'en', setLocale: () => {}, t: key => translate(key, 'en'), m: text => localizeMessage(text, 'en') });
export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, update] = useState<Locale>(remembered);
  useEffect(() => {
    document.documentElement.lang = languageNames[locale].intl;
    document.documentElement.dataset.locale = locale;
    document.title = `${BRAND} · ${translate('city', locale)}`;
    void fontLoads[locale]().catch(() => { /* Native system serif remains available when an optional font chunk is offline. */ });
  }, [locale]);
  const setLocale = (value: Locale) => { update(value); try { localStorage.setItem('hist-locale-v1', value); } catch { /* Private browsing remains usable. */ } };
  return <Context.Provider value={{ locale, setLocale, t: (key, params) => translate(key, locale, params), m: text => localizeMessage(text, locale) }}>{children}</Context.Provider>;
}
export const useLocale = () => useContext(Context);
const choices = ['en', 'vi', ...LOCALES.filter(value => value !== 'en' && value !== 'vi')] as Locale[];
export function LanguageChoices({ onChoose }: { onChoose?: (value: Locale) => void }) {
  const { locale, setLocale } = useLocale();
  return <div className="language-choices">{choices.map(value => <button key={value} lang={languageNames[value].intl} className={`language-${value}`} aria-pressed={locale === value} onClick={() => { setLocale(value); onChoose?.(value); }}><span>{languageNames[value].native}</span>{locale === value && <span aria-hidden="true">✓</span>}</button>)}</div>;
}
export function LanguageSelect({ onChange }: { onChange?: (value: Locale) => void }) {
  const { locale, setLocale, t } = useLocale();
  return <select className="language-select" aria-label={t('language')} value={locale} onChange={event => { const value = event.target.value as Locale; setLocale(value); onChange?.(value); }}>{choices.map(value => <option key={value} value={value} lang={languageNames[value].intl}>{languageNames[value].native}</option>)}</select>;
}
