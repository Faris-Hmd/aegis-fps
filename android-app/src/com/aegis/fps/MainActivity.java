package com.aegis.fps;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Display;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    private static final int PORT = 3005;
    private static final int FILE_CHOOSER_REQ = 4092;
    private AegisLanServer server;
    private WebView webView;
    private ValueCallback<Uri[]> fileChooserCallback = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        // Start embedded HTTP + WebSocket LAN server (100% self-contained inside APK)
        server = new AegisLanServer(PORT, getAssets());
        try {
            server.start();
        } catch (Exception e) {
            try {
                server = new AegisLanServer(0, getAssets());
                server.start();
            } catch (Exception ignored) {}
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#050a12"));

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setAllowFileAccess(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " AegisFpsApk");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileChooserCallback != null) {
                    fileChooserCallback.onReceiveValue(null);
                }
                fileChooserCallback = callback;
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    String[] accepts = params != null ? params.getAcceptTypes() : null;
                    boolean imgOnly = accepts != null && accepts.length == 1 && accepts[0] != null && accepts[0].startsWith("image/");
                    intent.setType(imgOnly ? "image/*" : "*/*");
                    startActivityForResult(Intent.createChooser(intent, "اختيار ملف"), FILE_CHOOSER_REQ);
                    return true;
                } catch (Exception e) {
                    fileChooserCallback = null;
                    return false;
                }
            }
        });
        webView.setWebViewClient(new WebViewClient());
        webView.addJavascriptInterface(new ScreenBridge(), "AegisScreen");

        setContentView(webView);
        applyImmersive();

        webView.loadUrl("http://127.0.0.1:" + server.getPort() + "/");
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQ) {
            if (fileChooserCallback != null) {
                Uri[] results = null;
                if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null) {
                    results = new Uri[] { data.getData() };
                }
                fileChooserCallback.onReceiveValue(results);
                fileChooserCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    // The page (Settings > screen rate) decides; 0 leaves the choice to the phone.
    // Not forced by default: a Poco X8 Pro ran at about 30 FPS with the fastest mode forced (cause not confirmed).
    private final class ScreenBridge {
        @JavascriptInterface
        public void setRefreshRate(final int hz) {
            runOnUiThread(() -> applyRefreshRate(hz));
        }

        @JavascriptInterface
        public int getRefreshRate() {
            return Math.round(getWindowManager().getDefaultDisplay().getRefreshRate());
        }
    }

    private void applyRefreshRate(int hz) {
        int modeId = 0;
        if (hz > 0) {
            Display display = getWindowManager().getDefaultDisplay();
            Display.Mode current = display.getMode();
            float bestGap = Float.MAX_VALUE;
            for (Display.Mode mode : display.getSupportedModes()) {
                float gap = Math.abs(mode.getRefreshRate() - hz);
                if (mode.getPhysicalWidth() == current.getPhysicalWidth()
                        && mode.getPhysicalHeight() == current.getPhysicalHeight()
                        && gap < bestGap) {
                    bestGap = gap;
                    modeId = mode.getModeId();
                }
            }
        }
        WindowManager.LayoutParams lp = getWindow().getAttributes();
        lp.preferredDisplayModeId = modeId;
        getWindow().setAttributes(lp);
    }

    private void applyImmersive() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_FULLSCREEN
            );
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applyImmersive();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (server != null) server.stop();
        if (webView != null) webView.destroy();
    }
}
