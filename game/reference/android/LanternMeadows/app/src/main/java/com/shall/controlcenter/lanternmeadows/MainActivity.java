package com.shall.controlcenter.lanternmeadows;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;

/** Offline-only native WebView shell for the bundled Lantern Meadows web slice.
 *  Only https://shallgame.local/game/* is intercepted; there is no INTERNET permission. */
public class MainActivity extends Activity {
    private WebView webView;

    private static String mime(String path) {
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".js")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".webmanifest") || path.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    private WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(), new ByteArrayInputStream("missing bundled asset".getBytes()));
    }

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#f5eddf"));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        webView.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!"shallgame.local".equals(uri.getHost())) return null;
                String path = uri.getPath();
                if (path == null) return missing();
                String relative = path.startsWith("/game/") ? path.substring(6) : (path.equals("/game") || path.equals("/") ? "index.html" : path);
                if (relative.isEmpty() || relative.endsWith("/")) relative = relative + "index.html";
                if (relative.contains("..") || !relative.startsWith("www/")) relative = "www/" + relative.replaceFirst("^/+", "");
                if (relative.contains("..")) return missing();
                try {
                    InputStream stream = getAssets().open(relative);
                    return new WebResourceResponse(mime(relative), "utf-8", stream);
                } catch (IOException error) { return missing(); }
            }
        });
        setContentView(webView);
        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) webView.loadUrl("https://shallgame.local/game/");
    }

    @Override protected void onSaveInstanceState(Bundle outState) { super.onSaveInstanceState(outState); if (webView != null) webView.saveState(outState); }
    @Override public void onBackPressed() { if (webView != null && webView.canGoBack()) webView.goBack(); else super.onBackPressed(); }
    @Override protected void onDestroy() { if (webView != null) webView.destroy(); super.onDestroy(); }
}
