/**
 * Kanzhe brand mark — the open vinyl arc, three sound-bar stems and the needle dot.
 *
 * Drawn with plain Views (the app ships no SVG runtime) on the same 24×24 grid as
 * the web `icon.svg`: at any `size` the proportions stay identical to the app icon.
 */
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

const GRID = 24;

export interface BrandMarkGeometry {
  /** One grid unit in px. */
  u: number;
  stroke: number;
  /** Arc box: centre (12, 12.5) on the 24 grid; the open chord faces down. */
  arc: { left: number; top: number; diameter: number };
  /** Stems (x, topY, height) in grid units — M8.5 14.5v-5 · M12 17V7 · M15.5 14.5v-4. */
  stems: ReadonlyArray<readonly [number, number, number]>;
  dot: { cx: number; cy: number; diameter: number };
}

/**
 * Single source for the mark's geometry. The cold-start splash draws an animated
 * twin of the mark, so both must land on exactly the same pixels.
 */
export function brandMarkGeometry(size = 24): BrandMarkGeometry {
  const u = size / GRID;
  const stroke = Math.max(1.25, 1.9 * u);
  return {
    u,
    stroke,
    arc: { left: 3.5 * u, top: 4 * u, diameter: 17 * u },
    stems: [
      [8.5, 9.5, 5],
      [12, 7, 10],
      [15.5, 10.5, 4],
    ],
    dot: { cx: 12 * u, cy: 19.5 * u, diameter: 2.4 * u },
  };
}

export function BrandMark({
  size = 24,
  color = '#ffffff',
  style,
}: {
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { u, stroke, arc, stems, dot } = brandMarkGeometry(size);

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width: size, height: size }, style]}
    >
      <View
        style={{
          position: 'absolute',
          left: arc.left,
          top: arc.top,
          width: arc.diameter,
          height: arc.diameter,
          borderRadius: arc.diameter / 2,
          borderWidth: stroke,
          borderColor: color,
          // Open the bottom ~90° so the arc reads as a vinyl groove, not a ring.
          borderBottomColor: 'transparent',
        }}
      />
      {stems.map(([x, topY, h], i) => (
        <View
          key={i}
          style={{
            position: 'absolute',
            left: x * u - stroke / 2,
            top: topY * u,
            width: stroke,
            height: h * u,
            borderRadius: stroke,
            backgroundColor: color,
          }}
        />
      ))}
      <View
        style={{
          position: 'absolute',
          left: dot.cx - dot.diameter / 2,
          top: dot.cy - dot.diameter / 2,
          width: dot.diameter,
          height: dot.diameter,
          borderRadius: dot.diameter / 2,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export const styles = StyleSheet.create({});
