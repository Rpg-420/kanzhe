import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MicRecorder } from './recorder';

test('cancelled microphone permission never starts a late capture', async () => {
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const oldRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  let resolve!: (stream: MediaStream) => void;
  let stopped = 0;
  let started = 0;
  class Recorder {
    static isTypeSupported() { return true; }
    state = 'inactive';
    start() { started += 1; this.state = 'recording'; }
    stop() { this.state = 'inactive'; }
  }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: () => new Promise<MediaStream>((r) => { resolve = r; }) } } });
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: Recorder });
  try {
    for (const dispose of [false, true]) {
      const recorder = new MicRecorder();
      const pending = recorder.start();
      if (dispose) recorder.dispose(); else recorder.cancel();
      resolve({ getTracks: () => [{ stop: () => { stopped += 1; } }] } as unknown as MediaStream);
      await pending;
      assert.equal(recorder.isRecording, false);
    }
    assert.equal(started, 0);
    assert.equal(stopped, 2);
  } finally {
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
    if (oldRecorder) Object.defineProperty(globalThis, 'MediaRecorder', oldRecorder);
    else Reflect.deleteProperty(globalThis, 'MediaRecorder');
  }
});
