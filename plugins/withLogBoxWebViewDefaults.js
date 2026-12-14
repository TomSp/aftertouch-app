const fs = require('node:fs/promises');
const path = require('node:path');
const {withDangerousMod} = require('@expo/config-plugins');

const debuggingBlock = [
    '    if (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {',
    '      setWebContentsDebuggingEnabled(true)',
    '    }',
    ''
].join('\n');

module.exports = function withLogBoxWebViewDefaults(config) {
    return withDangerousMod(config, ['android', async (modConfig) => {
        const packagePath = require.resolve('@expo/log-box/package.json', {paths: [modConfig.modRequest.projectRoot]});
        const wrapper = path.join(path.dirname(packagePath), 'android', 'src', 'main', 'expo', 'modules', 'logbox', 'ExpoLogBoxWebViewWrapper.kt');
        const source = await fs.readFile(wrapper, 'utf8');
        if (!source.includes(debuggingBlock)) return modConfig;

        // LogBox can display errors without changing the app-wide WebView debugging setting.
        const updated = source.replace(debuggingBlock, '')
            .replace('import android.content.pm.ApplicationInfo\n', '')
            .replace('import android.webkit.WebView.setWebContentsDebuggingEnabled\n', '');
        await fs.writeFile(wrapper, updated);
        return modConfig;
    }]);
};
