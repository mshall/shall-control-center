plugins { id("com.android.application") }
android {
    namespace = "com.shall.controlcenter.lanternmeadows"
    compileSdk = 35
    defaultConfig { applicationId = "com.shall.controlcenter.lanternmeadows"; minSdk = 24; targetSdk = 35; versionCode = 1; versionName = "1.0.0" }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
