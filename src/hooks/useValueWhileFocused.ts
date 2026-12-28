import { useState } from 'react';
import { useIsFocused } from '@react-navigation/native';

/**
 * Holds a value still while the screen reading it is out of view.
 *
 * Tabs stay mounted behind the one on screen, so a roster that changes with
 * every scan would otherwise re-filter, re-sort and re-count on screens nobody
 * is looking at. An unfocused screen keeps the value it last showed and takes
 * the current one in the same render it regains focus, so nothing stale is
 * ever displayed.
 */
export function useValueWhileFocused<T>(value: T): T {
  const isFocused = useIsFocused();
  const [held, setHeld] = useState(value);
  // Adjusting state while rendering, rather than in an effect, so the held
  // value never lags a frame behind what was shown.
  if (isFocused && held !== value) setHeld(value);
  return isFocused ? value : held;
}
