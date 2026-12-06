import { useState } from 'react';

export function useIdcaPairDraft<T>(pair: string, source: T, revision: string) {
  const [drafts, setDrafts] = useState<Record<string, { value: T; revision: string }>>({});
  const draft = drafts[pair];
  const setValue = (next: T | ((previous: T) => T)) => {
    setDrafts(current => {
      const previous = current[pair];
      const value = previous?.value ?? source;
      return { ...current, [pair]: {
        value: typeof next === 'function' ? (next as (v: T) => T)(value) : next,
        revision: previous?.revision ?? revision,
      } };
    });
  };
  const reset = (targetPair = pair, submitted?: T) => setDrafts(current => {
    if (submitted !== undefined && JSON.stringify(current[targetPair]?.value) !== JSON.stringify(submitted)) return current;
    const remaining = { ...current };
    delete remaining[targetPair];
    return remaining;
  });
  const field = <K extends keyof T>(key: K) => (next: T[K] | ((previous: T[K]) => T[K])) => setValue(previous => ({
    ...previous,
    [key]: typeof next === 'function' ? (next as (value: T[K]) => T[K])(previous[key]) : next,
  }));
  return { value: draft?.value ?? source, setValue, field, reset, dirty: !!draft,
    conflict: !!draft && draft.revision !== revision };
}
