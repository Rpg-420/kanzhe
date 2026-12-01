/**
 * Shared StyleSheet for the mobile screens.
 *
 * Logical alignment (`start`/`end`, `marginStart`) is used instead of physical
 * left/right wherever text follows the reader direction, so the same sheet
 * renders correctly in RTL (default) and LTR. Colors come from theme.ts.
 */
import { I18nManager, StyleSheet } from 'react-native';
import { theme } from './theme';

// RN 0.76's StyleSheet types (and its native text converters) only enumerate
// the physical values, so derive them from I18nManager. Rows are NOT reversed here:
// the platform already lays a `row` out right-to-left when isRTL is true, and doing
// both put these screens back in LTR (login, setup, offline panel).
// as logical start/end alignment: right-aligned reading edges in RTL, left in
// LTR. Computed once per bundle, matching the RTL bootstrap's reload.
const alignStart: 'left' | 'right' = I18nManager.isRTL ? 'right' : 'left';
const alignEnd: 'left' | 'right' = I18nManager.isRTL ? 'left' : 'right';

export const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.bg, paddingTop: 48, paddingHorizontal: 16 },
  center: { flex: 1, backgroundColor: theme.bg, paddingTop: 80, paddingHorizontal: 24, justifyContent: 'flex-start' },
  compact: { flex: 0, paddingTop: 0, paddingHorizontal: 0 },
  header: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  offlineControls: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  offlineBadge: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1, borderColor: theme.accent },
  offlineBadgeOn: { backgroundColor: theme.accent },
  offlineBadgeText: { color: theme.accent, fontSize: 12, fontWeight: '700' },
  offlineBadgeTextOn: { color: theme.onAccent },
  linkSmall: { color: theme.accent, fontSize: 11, textAlign: 'center' },
  offlinePanel: { marginBottom: 12, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.card },
  panelTitle: { color: theme.fg, fontWeight: '700', fontSize: 13, textAlign: alignStart },
  offlineRow: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: theme.border },
  offlineRowText: { color: theme.muted, fontSize: 11, flexShrink: 1, textAlign: alignStart },
  offlineConflictText: { color: theme.danger, fontSize: 11, flexShrink: 1, textAlign: alignStart },
  conflictRow: { paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: theme.border },
  conflictBtns: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 6 },
  // 44dp minimum tap target (accessibility): the visual hierarchy stays a text
  // link, only the hit slop and padding grow.
  conflictBtn: { minHeight: 44, paddingHorizontal: 12, paddingVertical: 8, justifyContent: 'center', alignItems: 'center', borderRadius: 8 },
  linkTiny: { color: theme.accent, fontSize: 12, textAlign: 'center' },
  logo: { color: theme.fg, fontSize: 26, fontWeight: '700', textAlign: alignStart },
  logout: { color: theme.muted, fontSize: 13 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: theme.border },
  // marginEnd is the gap between the cover and the row text in both directions.
  cover: { width: 44, height: 44, borderRadius: 8, marginEnd: 10, backgroundColor: theme.card },
  trackMain: { flex: 1 },
  actionBtn: { paddingHorizontal: 6, paddingVertical: 6, minWidth: 46, alignItems: 'center' },
  actionText: { color: theme.accent, fontSize: 10, textAlign: 'center' },
  miniActions: { flexDirection: 'row-reverse', gap: 12, marginTop: 4 },
  miniText: { color: theme.accent, fontSize: 11 },
  picker: { marginBottom: 8, padding: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.border },
  profiles: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  profileChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, borderWidth: 1, borderColor: theme.border },
  profileChipOn: { backgroundColor: theme.accent, borderColor: theme.accent },
  title: { color: theme.fg, fontSize: 15, fontWeight: '600', textAlign: alignStart },
  artist: { color: theme.muted, fontSize: 12, textAlign: alignStart, marginTop: 4 },
  input: { backgroundColor: theme.card, borderColor: theme.border, borderWidth: 1, borderRadius: 10, color: theme.fg, paddingHorizontal: 14, paddingVertical: 12, textAlign: alignStart, marginTop: 10 },
  msg: { color: theme.danger, textAlign: alignStart, marginTop: 10 },
  link: { color: theme.accent, textAlign: 'center', marginTop: 14 },
  now: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: theme.card, padding: 14, borderTopWidth: 1, borderTopColor: theme.border },
  nowTitle: { color: theme.fg, fontWeight: '700', textAlign: alignStart },
  progressTrack: { height: 4, backgroundColor: theme.border, borderRadius: 2, marginTop: 10, overflow: 'hidden', flexDirection: 'row' },
  progressFill: { height: 4, backgroundColor: theme.accent },
  // 'end' is the physical left in LTR and the physical right in RTL.
  time: { color: theme.muted, fontSize: 11, marginTop: 6, textAlign: alignEnd },
  controls: { flexDirection: 'row', gap: 8, marginTop: 10, alignItems: 'center' },
  btn: { flex: 1, backgroundColor: theme.accent, borderRadius: 10, paddingVertical: 12, alignItems: 'center' },
  btnText: { color: theme.onAccent, fontWeight: '700' },
  ghostBtn: { paddingHorizontal: 12, borderRadius: 10, paddingVertical: 12, borderWidth: 1, borderColor: theme.border, alignItems: 'center' },
  ghostText: { color: theme.fg },
  shuffleBtn: { marginTop: 8, borderRadius: 10, paddingVertical: 10, alignItems: 'center', borderWidth: 1, borderColor: theme.border },
  shuffleOn: { backgroundColor: theme.accent, borderColor: theme.accent },
  shuffleTextOn: { color: theme.onAccent },
  // Extra string used by the setup screen's help toggle.
  setupHint: { color: theme.muted, fontSize: 12, textAlign: alignStart, marginTop: 10 },
  // Full-screen Now Playing Modal styles
  modalRoot: { flex: 1, backgroundColor: theme.bg, paddingHorizontal: 20, paddingTop: 48, paddingBottom: 28 },
  modalHeader: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 },
  modalHeaderTitle: { color: theme.fg, fontSize: 16, fontWeight: '700' },
  modalCloseBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: theme.card },
  modalCloseText: { color: theme.muted, fontSize: 13 },
  modalCover: { width: 260, height: 260, borderRadius: 16, alignSelf: 'center', backgroundColor: theme.card, marginVertical: 16 },
  modalTrackInfo: { alignItems: 'center', marginVertical: 12 },
  modalTrackTitle: { color: theme.fg, fontSize: 20, fontWeight: '700', textAlign: 'center' },
  modalArtistName: { color: theme.accent, fontSize: 15, marginTop: 6, textAlign: 'center' },
  modalAlbum: { color: theme.muted, fontSize: 13, marginTop: 4, textAlign: 'center' },
  modalScrubber: { width: '100%', height: 24, justifyContent: 'center', marginVertical: 6 },
  modalScrubberBar: { height: 6, backgroundColor: theme.border, borderRadius: 3, overflow: 'hidden', flexDirection: 'row' },
  modalScrubberFill: { height: 6, backgroundColor: theme.accent },
  modalTimeRow: { flexDirection: 'row-reverse', justifyContent: 'space-between', width: '100%' },
  modalControls: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', width: '100%', marginTop: 12 },
  modalPlayBtn: { width: 64, height: 64, borderRadius: 32, backgroundColor: theme.accent, justifyContent: 'center', alignItems: 'center' },
  modalPlayText: { color: theme.onAccent, fontSize: 16, fontWeight: '700' },
  modalSecondaryControls: { flexDirection: 'row-reverse', justifyContent: 'center', gap: 10, marginTop: 16, flexWrap: 'wrap' },
  modalToggleBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.border },
  modalToggleOn: { backgroundColor: theme.accent, borderColor: theme.accent },
  modalToggleText: { color: theme.fg, fontSize: 12 },
  modalToggleTextOn: { color: theme.onAccent, fontWeight: '700' },
  lyricsCard: { flex: 1, backgroundColor: theme.card, borderRadius: 12, padding: 14, marginTop: 12, borderWidth: 1, borderColor: theme.border },
  lyricsEmpty: { color: theme.muted, textAlign: 'center', marginTop: 20 },
  lyricsLine: { paddingVertical: 6, color: theme.muted, fontSize: 15, textAlign: 'center' },
  lyricsActiveLine: { color: theme.accent, fontWeight: '700', fontSize: 17 },
});
