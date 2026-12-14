const path = require('node:path');
const {AndroidConfig, withAndroidManifest} = require('@expo/config-plugins');

const providerName = 'expo.modules.filesystem.FileSystemFileProvider';

module.exports = function withFileSystemProvider(config) {
    return withAndroidManifest(config, async (modConfig) => {
        const packagePath = require.resolve('expo-file-system/package.json', {paths: [modConfig.modRequest.projectRoot]});
        const libraryManifest = await AndroidConfig.Manifest.readAndroidManifestAsync(
            path.join(path.dirname(packagePath), 'android', 'src', 'main', 'AndroidManifest.xml')
        );
        const libraryProvider = libraryManifest.manifest.application?.[0]?.provider?.find((provider) =>
            provider.$['android:name'] === '.FileSystemFileProvider' || provider.$['android:name'] === providerName
        );
        if (libraryProvider?.$['tools:replace'] !== 'android:authorities') return modConfig;

        const {manifest} = modConfig.modResults;
        const application = AndroidConfig.Manifest.getMainApplicationOrThrow(modConfig.modResults);
        const providers = application.provider ??= [];
        if (providers.some((provider) => provider.$['android:name'] === providerName)) return modConfig;

        // Keep the installed Expo provider configuration and replace its obsolete merge rule.
        const attributes = {...libraryProvider.$};
        delete attributes['tools:replace'];
        attributes['android:name'] = providerName;
        attributes['tools:node'] = 'replace';
        manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
        providers.push({...libraryProvider, $: attributes});
        return modConfig;
    });
};
