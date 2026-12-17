import type { UiLanguage } from "@codeden/contracts";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { en, type MessageKey, type Messages } from "./messages/en";

export type Language = UiLanguage;

/** Each language in its own name; the selector never translates these. */
export const LANGUAGES: { id: Language; label: string }[] = [
  { id: "en", label: "English" },
  { id: "pt-BR", label: "Português (Brasil)" },
];

export const DEFAULT_LANGUAGE: Language = "en";

/** Saved when the user picks a language, so a deliberate English choice isn't re-detected. */
const CHOSEN_KEY = "codeden.language.chosen";



/** The first supported language among BCP 47 tags (any `pt-*` is Brazilian Portuguese here). */
export function detectLanguage(tags?: readonly string[]): Language {
  const list =
    tags ?? (typeof navigator === "undefined" ? [] : (navigator.languages ?? [navigator.language]));
  for (const tag of list) {
    const lower = tag.toLowerCase();
    if (lower === "pt" || lower.startsWith("pt-")) return "pt-BR";
    if (lower === "en" || lower.startsWith("en-")) return "en";
  }
  return DEFAULT_LANGUAGE;
}

export function markLanguageChosen(): void {
  try {
    localStorage.setItem(CHOSEN_KEY, "1");
  } catch {
    // Storage can be denied (private mode); the saved setting still persists.
  }
}

export function hasChosenLanguage(): boolean {
  try {
    return localStorage.getItem(CHOSEN_KEY) === "1";
  } catch {
    return false;
  }
}

export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;
export type { MessageKey } from "./messages/en";

const loaders: Partial<Record<Language, () => Promise<Partial<Messages>>>> = {
  // A locale pack is its own chunk: never import it statically (entry-chunk.test.ts guards it).
  "pt-BR": () => import("./messages/pt-BR").then((m) => m.ptBR),
};

function interpolate(message: string, vars?: Record<string, string | number>): string {
  if (!vars) return message;
  return message.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}

type I18n = {
  language: Language;
  setLanguage: (language: Language) => void;
  t: Translate;
};

const I18nContext = createContext<I18n | null>(null);

/**
 * Holds the active language and its catalog. English is always available (it is the
 * fallback); another language's pack loads on demand, so adding one never grows the entry
 * chunk. `language` is controlled by the caller (the saved setting).
 */
export function I18nProvider({
  language: requested,
  children,
}: {
  language: Language;
  children: ReactNode;
}) {
  const [language, setLanguage] = useState<Language>(requested);
  const [packs, setPacks] = useState<Partial<Record<Language, Partial<Messages>>>>({});

  // The saved setting is the source of truth; the local state exists only so a switch shows
  // at once, before the settings round-trip finishes.
  useEffect(() => setLanguage(requested), [requested]);

  useEffect(() => {
    document.documentElement.lang = language;
    const load = loaders[language];
    if (!load) return;
    let cancelled = false;
    void load().then((messages) => {
      if (cancelled) return;
      setPacks((current) => (current[language] ? current : { ...current, [language]: messages }));
    });
    return () => {
      cancelled = true;
    };
  }, [language]);

  const t = useCallback<Translate>(
    (key, vars) => interpolate(packs[language]?.[key] ?? en[key] ?? key, vars),
    [language, packs],
  );

  const value = useMemo(() => ({ language, setLanguage, t }), [language, t]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside I18nProvider");
  return value;
}

/** Just the translator, for components that don't switch the language. */
export function useT(): Translate {
  return useI18n().t;
}
