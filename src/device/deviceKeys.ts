const repeatingDevices = new Set<string>();

export function recordRepeatSetting(ip: string, setting: string) {
    if (setting === 'REPEAT_ONE' || setting === 'REPEAT_ALL') repeatingDevices.add(ip);
    if (setting === 'REPEAT_OFF') repeatingDevices.delete(ip);
}

export async function sendDeviceKey(ip: string, key: string) {
    for (const state of ['press', 'release']) {
        const response = await fetch('http://' + ip + ':8090/key', {
            method: 'POST',
            headers: {'Content-Type': 'application/xml'},
            body: '<key state="' + state + '" sender="Gabbo">' + key + '</key>'
        });
        if (!response.ok) throw new Error('Request failed with status ' + response.status);
    }
    recordRepeatSetting(ip, key);
}

export async function resetRepeat(ip: string) {
    if (repeatingDevices.has(ip)) await sendDeviceKey(ip, 'REPEAT_OFF');
}
