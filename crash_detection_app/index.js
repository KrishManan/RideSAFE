// index.js / index.ts
import './providers/crashNotifeeRuntime'; // IMPORTANT: registers foreground service + background events

import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
