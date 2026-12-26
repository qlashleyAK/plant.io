package net.plantio.twa;

import android.content.pm.ActivityInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;

/**
 * Fullscreen Trusted Web Activity launcher backed by Google's androidbrowserhelper.
 * Launch URL is configured via the {@code plantioHost} Gradle property and injected
 * into AndroidManifest.xml as {@code android.support.customtabs.trusted.DEFAULT_URL}.
 */
public class LauncherActivity extends com.google.androidbrowserhelper.trusted.LauncherActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Avoid translucent activity orientation crashes on Android 8.0 (API 26)
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.O) {
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        }
    }

    @Override
    protected Uri getLaunchingUrl() {
        return super.getLaunchingUrl();
    }
}
