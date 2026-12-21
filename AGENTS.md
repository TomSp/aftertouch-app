# Repository instructions

Keep [specs/spec.md](specs/spec.md) current. Update it in the same change when user-visible behavior, supported capabilities, Android configuration, or the build or release workflow changes. Check the description against the implementation and distinguish planned features from available ones.

## Feature-based source structure

Reserve `src/app/` for Expo Router route entries, layouts, and routing hooks. Each screen route must contain only a default re-export of its implementation in `src/<feature>/<Name>Screen.tsx`. For example, `src/app/device.tsx` contains only `export {default} from '../device/DeviceScreen';`. Put supporting code in the folder of the feature that owns it, such as `src/device/` or `src/library/`, even when other features import it. Place reusable feature components in `src/<feature>/components/`. Keep shared native integrations in `src/native/`. Do not place source files directly under `src/`.
