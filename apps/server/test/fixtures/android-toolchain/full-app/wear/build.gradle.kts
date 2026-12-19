plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.example.imperium.wear"
    compileSdk = 36
}

dependencies {
    implementation("androidx.wear:wear")
}
