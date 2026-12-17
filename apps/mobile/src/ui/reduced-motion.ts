/**
 * `prefers-reduced-motion` for React Native: mirrors the OS accessibility
 * setting so decorative loops stay still for listeners who asked for less motion.
 */
import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

export function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => { if (alive) setReduce(Boolean(value)); })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      setReduce(Boolean(value));
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduce;
}
