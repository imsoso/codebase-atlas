import { TurboModuleRegistry } from 'react-native';

export default TurboModuleRegistry.getEnforcing<{ ping(value: string): void }>('JavaDevice');
