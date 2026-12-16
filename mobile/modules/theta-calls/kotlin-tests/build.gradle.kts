import org.gradle.api.tasks.testing.logging.TestExceptionFormat

// The Core (android/src/main/java/dk/theta/calls/core) compiled in place and
// tested on the JVM: no Android, no emulator. Run by scripts/check-calls-kotlin.cjs.
plugins {
    kotlin("jvm") version "2.1.20"
}

repositories {
    mavenCentral()
}

kotlin {
    jvmToolchain(17)
}

sourceSets {
    main {
        kotlin.srcDir("../android/src/main/java/dk/theta/calls/core")
    }
}

dependencies {
    implementation("org.json:json:20260814")
    testImplementation(kotlin("test"))
}

// The gate mounts the module read-only and builds in the container's /tmp.
layout.buildDirectory.set(file(System.getenv("THETA_BUILD_DIR") ?: "build"))

tasks.test {
    useJUnitPlatform()
    // The Swift tests' fixtures and the generated strings are shared, not copied.
    systemProperty("fixtures", file("../swift-tests/Tests/ThetaCallsCoreTests/Fixtures").absolutePath)
    systemProperty("strings", file("../android/src/main/assets/CallStrings.json").absolutePath)
    testLogging {
        events("failed")
        exceptionFormat = TestExceptionFormat.FULL
    }
}
