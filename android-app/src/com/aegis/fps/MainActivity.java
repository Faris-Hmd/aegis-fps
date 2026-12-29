package com.aegis.fps;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Browser;
import android.view.Gravity;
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
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public class MainActivity extends Activity {
    private static final int FILE_CHOOSER_REQ = 4092;
    private static final String CHROME = "com.android.chrome";
    private int port;
    private TextView status;
    private WebView webView;
    private static final int BACKGROUND = Color.parseColor("#050a12");
    private ValueCallback<Uri[]> fileChooserCallback = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        requestWindowFeature(Window.FEATURE_NO_TITLE);

        // The server runs inside this app; the game opens in Chrome, because this app's own web view
        // was measured at about 30 FPS on a phone where Chrome reached 120.
        port = GameService.ensureServer(this);
        Intent service = new Intent(this, GameService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(service);
        else startService(service);

        showLauncher();
        applyImmersive();
        if (savedInstanceState == null) openInChrome();
    }

    private void showLauncher() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(BACKGROUND);

        TextView title = new TextView(this);
        title.setText(R.string.app_name);
        title.setTextColor(Color.WHITE);
        title.setTextSize(30);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        status = new TextView(this);
        status.setTextColor(Color.parseColor("#8fb7c9"));
        status.setTextSize(14);
        status.setGravity(Gravity.CENTER);
        status.setText(port > 0 ? "خادم اللعبة يعمل. أبقِ التطبيق مفتوحاً أثناء اللعب." : "تعذّر تشغيل خادم اللعبة.");
        box.addView(status);

        addButton(box, "العب في Chrome (الأسرع)", v -> openInChrome());
        addButton(box, "العب داخل التطبيق", v -> openInside());
        addButton(box, "إيقاف الخادم والخروج", v -> {
            stopService(new Intent(this, GameService.class));
            GameService.stopServer();
            finishAndRemoveTask();
        });
        setContentView(box);
    }

    private void addButton(LinearLayout box, String text, View.OnClickListener onClick) {
        float dp = getResources().getDisplayMetrics().density;
        Button button = new Button(this);
        button.setText(text);
        button.setTextSize(16);
        button.setAllCaps(false);
        button.setOnClickListener(onClick);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams((int) (300 * dp), (int) (54 * dp));
        lp.topMargin = (int) (12 * dp);
        box.addView(button, lp);
    }

    private String gameUrl() {
        return "http://127.0.0.1:" + port + "/";
    }

    // Chrome ran at a steady 120 FPS from a LAN address but unevenly from 127.0.0.1 (cause not known),
    // so use this phone's own Wi-Fi address when it has one. Mobile data addresses are skipped.
    private String chromeUrl() {
        for (String ip : AegisLanServer.getLanIPs()) {
            if (ip.startsWith("192.168.") || ip.matches("172\\.(1[6-9]|2\\d|3[01])\\..*")) return "http://" + ip + ":" + port + "/";
        }
        return gameUrl();
    }

    private void openInChrome() {
        if (port <= 0) return;
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(chromeUrl()));
        intent.putExtra(Browser.EXTRA_APPLICATION_ID, getPackageName()); // reuse the same tab every time
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); // Chrome runs as its own app, not inside this one
        intent.setPackage(CHROME);
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException noChrome) {
            intent.setPackage(null);
            try {
                startActivity(intent);
            } catch (ActivityNotFoundException noBrowser) {
                status.setText("لم يتم العثور على متصفح. العب داخل التطبيق.");
            }
        }
    }

    private void openInside() {
        if (port <= 0) return;
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        webView = new WebView(this);
        webView.setBackgroundColor(BACKGROUND);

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

        webView.loadUrl(gameUrl());
    }

    private void closeInside() {
        if (webView == null) return;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        showLauncher();
        webView.destroy();
        webView = null;
    }

    @Override
    public void onBackPressed() {
        if (webView != null) closeInside();
        else super.onBackPressed();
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
        if (webView != null) webView.destroy();
    }
}
