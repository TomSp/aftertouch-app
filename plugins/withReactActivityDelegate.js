const {withMainActivity} = require('@expo/config-plugins');

module.exports = function withReactActivityDelegate(config) {
    return withMainActivity(config, (modConfig) => {
        if (modConfig.modResults.language !== 'kt') return modConfig;

        const contents = modConfig.modResults.contents;
        const updated = contents.replace(
            /(DefaultReactActivityDelegate\(\s*this,\s*mainComponentName),\s*fabricEnabled(?=\s*,?\s*\))/,
            '$1'
        );
        if (updated === contents) return modConfig;

        modConfig.modResults.contents = updated.replace(
            'import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled\n',
            ''
        ).replace(
            ' * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]\n',
            ''
        );
        return modConfig;
    });
};
