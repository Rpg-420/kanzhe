/**
 * A release build hides render errors behind a blank screen, which is exactly how
 * a broken component reached the phone. This boundary shows the message instead —
 * still ugly, but it names the component and the line, so the next build can fix
 * the real thing.
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { FONT } from './ui/tokens';

interface State {
  error: Error | null;
  info: string;
}

export class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null, info: '' };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    this.setState({ error, info: info.componentStack ?? '' });
  }

  render(): React.ReactNode {
    const { error, info } = this.state;
    if (!error) return this.props.children;
    return (
      <View style={styles.root}>
        <Text style={styles.title}>خطا در رندر</Text>
        <Text style={styles.msg}>{error.message}</Text>
        <ScrollView style={{ maxHeight: 420 }}>
          <Text style={styles.stack}>{(error.stack ?? '').slice(0, 1400)}</Text>
          <Text style={styles.stack}>{info.slice(0, 1200)}</Text>
        </ScrollView>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#101216', padding: 18, paddingTop: 48 },
  title: { color: '#ff6b6b', fontSize: 18, fontFamily: FONT.bold, marginBottom: 8 },
  msg: { color: '#fff', fontSize: 14, marginBottom: 10 },
  stack: { color: '#9aa3ad', fontSize: 10, lineHeight: 14, marginBottom: 8 },
});
