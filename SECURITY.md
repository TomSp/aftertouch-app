# Security Policy

## Supported versions

Security fixes target the latest published Aftertouch Android release on GitHub and the current Google Play test build. Update through the channel you installed from. Reports about older builds are welcome. If you can safely check the latest build, include whether the issue still occurs there.

- [GitHub releases](https://github.com/TomSp/aftertouch-app/releases/latest)
- [Google Play test track](https://play.google.com/store/apps/details?id=berlin.spengler.aftertouch.app)

## Reporting a vulnerability

Send a private email to [the Aftertouch maintainer](mailto:tom@spengler.berlin?subject=Aftertouch%20security%20report). Keep vulnerability details out of public issues, discussions, and pull requests while the report is being investigated.

Include what you can share safely:

- The Aftertouch version shown on the home screen, where you installed it, and your Android version.
- The affected feature, what happened, and the potential impact.
- Steps to observe the issue on a device and network you own or have permission to test. Include the relevant setup, such as the source protocol or speaker model, if it matters.
- Redacted logs or screenshots if they help explain the issue. Remove credentials, tokens, private network addresses, device serial numbers, and personal media details.

The maintainer may ask for more information by email. Please coordinate public disclosure with the maintainer so users have time to update when a fix is available.

## Scope and local networking

Report issues in the Android app, its dependencies as used by Aftertouch, its handling of data from configured sources and devices, or its build and release process. For issues confined to speaker firmware or a third-party service, contact the affected vendor directly.

Aftertouch can use HTTPS for the configured source when that source supports it. Some direct speaker connections use unencrypted HTTP for compatibility. Use Aftertouch on a trusted local network and keep speaker control ports off the public internet.
