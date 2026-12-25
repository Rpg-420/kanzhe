/**
 * Login / register popup opened from the home user-panel button.
 * Reuses AuthScreen (password, 2FA, Google/Telegram/SMS) inside a bottom sheet;
 * the shell closes it and lands on the profile dashboard once a token arrives.
 */
import React from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from './ui/Icon';
import { AuthScreen } from './AuthScreen';
import { directionStyle, useAppLang } from './i18n';
import { useAppTheme } from './theme';
import { FONT, RADIUS, SPACE, safeBottomInset } from './ui/tokens';

export interface AuthModalProps {
  visible: boolean;
  onClose: () => void;
  busy: boolean;
  msg: string;
  needsTotp?: boolean;
  onCancelTotp?: () => void;
  onPhoneAuthed?: (token: string, user: { id: string; displayName: string; email?: string }) => Promise<void> | void;
  onSubmit: (
    path: 'login' | 'register',
    email: string,
    password: string,
    displayName: string,
    username?: string,
    totpCode?: string,
  ) => void;
}

export function AuthModal({
  visible,
  onClose,
  busy,
  msg,
  needsTotp,
  onCancelTotp,
  onPhoneAuthed,
  onSubmit,
}: AuthModalProps) {
  const { lang, isRTL, rowDir, m } = useAppLang();
  const { theme } = useAppTheme();

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.root}
      >
        <Pressable
          style={[styles.backdrop, { backgroundColor: theme.overlay }]}
          onPress={onClose}
          accessibilityLabel={m.close}
        />
        <View style={[styles.sheet, directionStyle(isRTL), { backgroundColor: theme.bg, borderColor: theme.border }]}>
          <View style={[styles.grip, { backgroundColor: theme.border }]} />
          <View style={[styles.head, { flexDirection: rowDir }]}>
            <View style={[styles.headTitleRow, { flexDirection: rowDir }]}>
              <Ionicons name="person-circle-outline" size={22} color={theme.accentText} />
              <Text style={[styles.title, { color: theme.fg, textAlign: 'left' }]}>
                {lang === 'fa' ? 'ورود یا عضویت' : 'Sign in or sign up'}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              style={[styles.closeBtn, { backgroundColor: theme.card, borderColor: theme.border }]}
              accessibilityRole="button"
              accessibilityLabel={m.close}
              hitSlop={8}
            >
              <Ionicons name="close" size={20} color={theme.fg} />
            </Pressable>
          </View>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <AuthScreen
              compact
              busy={busy}
              msg={msg}
              needsTotp={needsTotp}
              onCancelTotp={onCancelTotp}
              onSubmit={onSubmit}
              onPhoneAuthed={onPhoneAuthed}
            />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { ...StyleSheet.absoluteFillObject },
  sheet: {
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: SPACE.lg,
    paddingTop: SPACE.sm,
    paddingBottom: safeBottomInset(SPACE.lg),
    maxHeight: '90%',
    minHeight: 380,
  },
  grip: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginBottom: SPACE.sm,
  },
  head: { alignItems: 'center', justifyContent: 'space-between', marginBottom: SPACE.md },
  headTitleRow: { alignItems: 'center', gap: 8, flex: 1, minWidth: 0 },
  title: { fontSize: 17, fontFamily: FONT.black },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: { flexGrow: 0 },
  scrollContent: { paddingBottom: SPACE.md },
});
