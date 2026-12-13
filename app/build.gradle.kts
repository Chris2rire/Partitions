plugins {
    id("com.android.application")
}

android {
    namespace = "fr.partitions.app"
    compileSdk = 34

    defaultConfig {
        applicationId = "fr.partitions.app"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"
        ndk {
            abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Signée avec la clé de débogage : installable directement, sans Play Store.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    androidResources {
        // Modèles et WebAssembly non compressés : lecture directe, plus rapide.
        noCompress += listOf("onnx", "wasm")
    }
}

dependencies {
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.20.0")
}
