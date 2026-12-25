// The Android app: a shell in Kotlin, without dependencies, around the parts that
// `npm run android` builds first (see scripts/build-android.js).
plugins {
    id("com.android.application")
}

/** The app's version is the desktop's, from package.json: "1.2.3" is number 10203. */
val version: String = providers.fileContents(layout.projectDirectory.file("../../package.json"))
    .asText.get()
    .let { Regex("\"version\": \"([^\"]+)\"").find(it)!!.groupValues[1] }
val number = version.substringBefore('-').split('.').map(String::toInt)
    .let { (major, minor, patch) -> major * 10_000 + minor * 100 + patch }

android {
    namespace = "com.francishage.galley"
    compileSdk = 36
    ndkVersion = "29.0.14206865"

    defaultConfig {
        applicationId = "com.francishage.galley"
        minSdk = 30
        targetSdk = 36
        versionCode = number
        versionName = version
    }

    signingConfigs {
        // See "Releases" in android/README.md.
        System.getenv("GALLEY_KEYSTORE")?.let { keystore ->
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("GALLEY_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("GALLEY_KEY_ALIAS") ?: "galley"
                keyPassword =
                    System.getenv("GALLEY_KEY_PASSWORD") ?: System.getenv("GALLEY_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release")
        }
    }

    packaging {
        // Git is among them, and has to be a file on the device to run.
        jniLibs.useLegacyPackaging = true
    }

    androidResources {
        // Files such as "_plugin-vue_export-helper.js" would be left out otherwise.
        ignoreAssetsPattern = "!.DS_Store"
    }

    lint {
        warningsAsErrors = true
        disable += setOf("GradleDependency", "AndroidGradlePluginVersion", "OldTargetApi")
    }
}

/** The page, built by Vite into build/web, as the assets in "web". */
val page = tasks.register<Sync>("page") {
    from(layout.buildDirectory.dir("web"))
    exclude("**/*.map")
    into(layout.buildDirectory.dir("page/web"))
    val made = layout.buildDirectory.file("web/index.html").get().asFile
    val native = layout.projectDirectory.dir("src/main/jniLibs").asFile
    doFirst {
        if (!made.exists() || !native.exists()) {
            throw GradleException("Run `npm run android -- --parts` first: it builds what the app is made of.")
        }
    }
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addStaticSourceDirectory("build/page")
    }
}

tasks.named("preBuild") { dependsOn(page) }
