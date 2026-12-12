import java.io.FileInputStream
import java.time.Duration
import java.util.Properties
import org.gradle.api.tasks.testing.logging.TestExceptionFormat
import org.gradle.api.tasks.testing.logging.TestLogEvent
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

// CI writes keystore.properties (storeFile, keyAlias) with the keystore itself
// outside the checkout, and passes the passwords as ANDROID_KEYSTORE_PASSWORD
// and ANDROID_KEY_PASSWORD from repository secrets. Without the file a release
// build is left unsigned.
val keystorePropertiesFile = rootProject.file("keystore.properties")

android {
    compileSdk = 37
    namespace = "com.owncord.client"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.owncord.client"
        minSdk = 28
        targetSdk = 37
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    if (keystorePropertiesFile.exists()) {
        val keystoreProperties = Properties().apply {
            FileInputStream(keystorePropertiesFile).use { load(it) }
        }
        signingConfigs {
            create("release") {
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                val storePw = System.getenv("ANDROID_KEYSTORE_PASSWORD").orEmpty().trimEnd('\r', '\n')
                storePassword = storePw
                keyAlias = keystoreProperties.getProperty("keyAlias")
                // A PKCS12 keystore (keytool's default) has one password for
                // the store and the key, so an empty key password falls back.
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD").orEmpty().trimEnd('\r', '\n').ifEmpty { storePw }
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (keystorePropertiesFile.exists()) {
                signingConfig = signingConfigs.getByName("release")
            }
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
    // Robolectric tests read the merged manifest and resources: the app's
    // AppCompat theme and the FileProvider that hands out the update APK.
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
        }
    }
    // CI runs :app:lintArm64Debug. Any error fails it, and a call to an API
    // above minSdk without an SDK_INT check is an error: the Robolectric run at
    // minSdk only catches one on a path some test executes.
    // checkReleaseBuilds stays at its default, so release builds still run
    // lintVital's fatal checks. Library modules Tauri includes are not ours to
    // fix, so only this module is checked. lint-baseline.xml lists the errors
    // known when Lint was added; it may only shrink.
    lint {
        baseline = file("lint-baseline.xml")
        abortOnError = true
        warningsAsErrors = false
        checkDependencies = false
        error += listOf("NewApi", "InlinedApi")
        textReport = true
        htmlReport = true
        xmlReport = true
        sarifReport = true
    }
}

// A test that blocks forever fails the task after 10 minutes (the suite takes
// 1-2) instead of running into the CI job's limit. In CI each test also logs
// as it starts, so the last start with no result names a hang, and a failure
// prints its whole stack trace.
val onCi = providers.environmentVariable("CI").orNull == "true"
tasks.withType<Test>().configureEach {
    timeout.set(Duration.ofMinutes(10))
    if (onCi) {
        testLogging {
            events(TestLogEvent.STARTED, TestLogEvent.FAILED, TestLogEvent.SKIPPED)
            exceptionFormat = TestExceptionFormat.FULL
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    // tauri-android parses every plugin call's arguments with Jackson and still
    // asks for 2.15. These lift the two modules it names; Jackson's own Gradle
    // metadata then aligns core and annotations, so the app ships one
    // maintained 2.x line and the unit tests run the same one. Drop them once
    // tauri-android asks for this version or newer.
    constraints {
        implementation("com.fasterxml.jackson.core:jackson-databind:2.23.0")
        implementation("com.fasterxml.jackson.datatype:jackson-datatype-json-org:2.23.0")
    }
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.14.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    // Push through the user's own push app (ntfy or another UnifiedPush
    // distributor); no Google service. Apache-2.0.
    implementation("org.unifiedpush.android:connector:3.3.6")
    testImplementation("junit:junit:4.13.2")
    // Builds a real activity and plugin in a JVM test (its SDK is set in robolectric.properties).
    testImplementation("org.robolectric:robolectric:4.18.1")
    // Invoke takes a Jackson mapper; tauri-android keeps it off our compile path.
    testImplementation("com.fasterxml.jackson.core:jackson-databind:2.23.0")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
