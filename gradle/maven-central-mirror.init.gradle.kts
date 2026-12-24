// Google's copy of Maven Central, asked before the repositories that the build files declare. For CI only.
//
// Maven Central answers 429 to the addresses that GitHub's runners share, for longer than Gradle's retries last
// (#608), and the plugin portal sends every request for a library on to it. A file that the copy does not have (404)
// comes from the declared repositories, as without this script. Any other error of the copy that outlasts the
// retries ends the build, as an error of Maven Central does.
//
// maven-central-mirror.sh puts this script into the Gradle home of a CI job. Nothing else uses it: a developer's
// build and the images that get published read the declared repositories only.
val copyOfMavenCentral = "https://maven-central.storage-download.googleapis.com/maven2/"

fun RepositoryHandler.askTheCopyFirst() {
    val copy = maven {
        name = "MavenCentralCopy"
        setUrl(copyOfMavenCentral)
    }
    remove(copy)
    addFirst(copy)
}

// Plugins, for this build and for buildSrc, and the projects that declare no repositories of their own.
settingsEvaluated {
    pluginManagement.repositories {
        if (isEmpty()) gradlePluginPortal() // what Gradle uses when none is declared
        askTheCopyFirst()
    }
    dependencyResolutionManagement.repositories {
        if (isNotEmpty()) askTheCopyFirst()
    }
}

// A project that declares repositories does not read those of the settings, so the copy joins the first one.
allprojects {
    var joined = false
    repositories.whenObjectAdded {
        if (!joined) {
            joined = true
            repositories.askTheCopyFirst()
        }
    }
}
