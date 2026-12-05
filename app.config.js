module.exports = ({ config }) => {
  const { version } = config;
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d?)\.(0|[1-9]\d?)$/.test(version)) {
    throw new Error('expo.version must use Major.Minor.Patch with Minor and Patch below 100.');
  }

  const [major, minor, patch] = version.split('.').map(Number);
  const versionCode = major * 10_000 + minor * 100 + patch;
  if (versionCode < 1 || versionCode > 2_100_000_000) {
    throw new Error(`expo.version ${version} produces a versionCode outside the Google Play range.`);
  }

  return {
    ...config,
    android: {
      ...config.android,
      versionCode
    }
  };
};
