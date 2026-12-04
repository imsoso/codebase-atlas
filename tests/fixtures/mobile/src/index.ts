import { NativeModules as Modules } from 'react-native';
import { platform } from './Platform';
import { label } from './Label';
import java from './NativeJava';

const device = Modules.Device;

export function boot() {
  device.ping(platform);
  java.ping(label);
  Modules.Camera.capture();
  Modules.Device.unregistered();
}

export function shadow(Modules: typeof device) {
  Modules.Device.ping('not a native binding');
}
