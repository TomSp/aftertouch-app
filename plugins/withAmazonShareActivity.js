const fs = require('node:fs/promises');
const path = require('node:path');
const {AndroidConfig, withAndroidManifest, withDangerousMod} = require('@expo/config-plugins');

const activityName = '.AmazonShareActivity';
const actionSend = 'android.intent.action.SEND';

module.exports = function withAmazonShareActivity(config) {
    config = withAndroidManifest(config, (modConfig) => {
        const manifest = modConfig.modResults;
        const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
        const main = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
        // Expo runs manifest mods in reverse registration order, so expo-sharing has already run.
        main['intent-filter'] = (main['intent-filter'] ?? []).filter((filter) => (
            filter.$?.['expo-sharing-intent-filters'] !== 'true'
        ));
        application.activity = (application.activity ?? []).filter((activity) => activity.$['android:name'] !== activityName);
        application.activity.push({
            $: {
                'android:name': activityName,
                'android:exported': 'true',
                'android:noHistory': 'true',
                'android:excludeFromRecents': 'true',
                'android:taskAffinity': '',
                'android:theme': '@android:style/Theme.NoDisplay'
            },
            'intent-filter': [{
                action: [{$: {'android:name': actionSend}}],
                category: [{$: {'android:name': 'android.intent.category.DEFAULT'}}],
                data: [{$: {'android:mimeType': 'text/plain'}}]
            }]
        });
        return modConfig;
    });

    return withDangerousMod(config, ['android', async (modConfig) => {
        const packagePath = modConfig.android.package.split('.');
        const source = path.join(__dirname, 'native', 'AmazonShareActivity.kt');
        const destination = path.join(modConfig.modRequest.platformProjectRoot, 'app', 'src', 'main', 'java', ...packagePath);
        await fs.mkdir(destination, {recursive: true});
        await fs.copyFile(source, path.join(destination, 'AmazonShareActivity.kt'));
        return modConfig;
    }]);
};
