/**
 * Kanzhe brand mark — the open vinyl arc, three sound-bar stems and the needle dot.
 *
 * Drawn with plain Views (the app ships no SVG runtime) on the same 24×24 grid as
 * the web `icon.svg`: at any `size` the proportions stay identical to the app icon.
 */
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

const GRID = 24;

export function BrandMark({
  size = 24,
  color = '#ffffff',
  style,
}: {
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const u = size / GRID;
  const stroke = Math.max(1.25, 1.9 * u);
  const arcDiameter = 17 * u;
  // Arc box: centre (12, 12.5) on the 24 grid; the open chord faces down.
  const arcLeft = 3.5 * u;
  const arcTop = 4 * u;
  // Stems (x, topY, height) mirroring M8.5 14.5v-5 · M12 17V7 · M15.5 14.5v-4.
  const stems: Array<[number, number, number]> = [
    [8.5, 9.5, 5],
    [12, 7, 10],
    [15.5, 10.5, 4],
  ];
  const dot = 2.4 * u;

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
          left: arcLeft,
          top: arcTop,
          width: arcDiameter,
          height: arcDiameter,
          borderRadius: arcDiameter / 2,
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
          left: 12 * u - dot / 2,
          top: 19.5 * u - dot / 2,
          width: dot,
          height: dot,
          borderRadius: dot / 2,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export const styles = StyleSheet.create({});
