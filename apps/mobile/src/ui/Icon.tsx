/**
 * Shared Ionicons wrapper.
 *
 * On Android, @expo/vector-icons renders each glyph as a Text node containing a
 * Private Use Area character. TalkBack reads that character out unless the node
 * is hidden from the accessibility tree. Icons in this app are decorative (the
 * surrounding control carries the label), so hide every icon centrally.
 *
 * Exported under the `Ionicons` name + `glyphMap` so existing `typeof
 * Ionicons.glyphMap` and `ComponentProps<typeof Ionicons>` references keep
 * working without touching every type annotation.
 */
import React, { type ComponentProps } from 'react';
import { Ionicons as RawIonicons } from '@expo/vector-icons';

type IoniconsProps = ComponentProps<typeof RawIonicons>;

function IconImpl(props: IoniconsProps) {
  return (
    <RawIonicons
      {...props}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    />
  );
}

export const Ionicons = Object.assign(IconImpl, { glyphMap: RawIonicons.glyphMap });
export default Ionicons;
