/**
 * Expo entry point. `package.json` has always declared `"main": "index.js"`,
 * but the file did not exist, so `expo start` failed before React mounted.
 */
import { registerRootComponent } from 'expo';
import App from './App';

registerRootComponent(App);
