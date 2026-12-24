plugins {
    id("com.android.application")
}

android {
    namespace = "tk.stegmann.sendpilot"
    compileSdk = 36

    defaultConfig {
        applicationId = "tk.stegmann.sendpilot"
        minSdk = 29
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets["main"].assets.srcDirs(
        "src/main/assets",
        layout.buildDirectory.dir("generated/sendpilotAssets").get().asFile,
    )
}

dependencies {
    implementation("androidx.activity:activity:1.9.3")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
}

// Die Content-Scripts bleiben im Repo an einer Stelle (src/). Der Build kopiert sie
// als Assets mit, damit die App keine eigenen Kopien pflegen muss.
val syncExtensionAssets by tasks.registering(Copy::class) {
    from(rootProject.projectDir.parentFile) {
        include("src/klick-n-schick.js", "src/vendor/pdf-lib.min.js")
    }
    into(layout.buildDirectory.dir("generated/sendpilotAssets"))
}

tasks.named("preBuild") {
    dependsOn(syncExtensionAssets)
}

tasks.matching { it.name.startsWith("merge") && it.name.endsWith("Assets") }.configureEach {
    dependsOn(syncExtensionAssets)
}
