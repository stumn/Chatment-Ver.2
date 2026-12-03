import { useCallback, useState } from 'react';
import { localStore, readFlag } from '../utils/storage';

/**
 * localStorage に 'true' / 'false' で保存するオン・オフの設定。
 * 値を変えるとすぐ保存する。
 */
export function usePersistentFlag(key: string, defaultValue: boolean) {
  const [value, setValue] = useState(() => readFlag(key, defaultValue));

  const update = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setValue((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      localStore.set(key, String(resolved));
      return resolved;
    });
  }, [key]);

  return [value, update] as const;
}
