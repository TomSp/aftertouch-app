import {render} from '@testing-library/react-native';
import type {ReactElement} from 'react';
import {SafeAreaProvider, type Metrics} from 'react-native-safe-area-context';

export const deviceViewports: {name: string; metrics: Metrics}[] = [
    {
        name: 'OPPO A16 (CPH2269), three-button navigation',
        metrics: {
            frame: {x: 0, y: 0, width: 360, height: 800},
            insets: {top: 24, right: 0, bottom: 48, left: 0}
        }
    },
    {
        name: 'Xiaomi Mi 10T Pro (apollon), navigation bar hidden',
        metrics: {
            frame: {x: 0, y: 0, width: 393, height: 873},
            insets: {top: 24, right: 0, bottom: 0, left: 0}
        }
    }
];

export function renderOnDevice(screen: ReactElement, metrics: Metrics) {
    const {width, height} = metrics.frame;
    return render(
        <SafeAreaProvider initialMetrics={metrics} style={{width, height}}>
            {screen}
        </SafeAreaProvider>
    );
}
