# Third-party components and media

The [MIT license](LICENSE) covers original onAir code and accompanying project documentation. Keep applicable upstream licenses and notices when redistributing software or a built application.

- [Gradle](https://github.com/gradle/gradle) supplies the Android wrapper and launcher scripts. Its Apache License 2.0 text is embedded in [the wrapper JAR](Android/gradle/wrapper/gradle-wrapper.jar) under `META-INF/LICENSE`. The launcher scripts retain their notices.
- Android libraries are listed in [the app build file](Android/app/build.gradle). The repository includes lockfiles for [Node dependencies](Service/package-lock.json), [Worker tooling](Service/edge/package-lock.json) and [deployment tooling](Service/deploy/package-lock.json). Review the notices and license information in the versions you distribute.
- The optional local image screening setup retrieves [TensorFlow.js](https://github.com/tensorflow/tfjs) and [NSFWJS](https://github.com/infinitered/nsfwjs) model files separately. See [the installer](Service/safety/setup.mjs) for the pinned sources and integrity checks. Model files are excluded from the repository.
- The eagle icon and the illustrated test artwork were AI-generated for this project. The prompts are in [Artwork](Artwork/). The local test clip is a short solid-color video.
- The software can fetch content from external publishers, social networks and video hosts. Each publisher, contributor or rights holder retains their rights. A license to the software grants no rights to redistribute their stories, images, videos, logos, personal data or feeds. Review the applicable source and platform terms before enabling a source or sharing content.
