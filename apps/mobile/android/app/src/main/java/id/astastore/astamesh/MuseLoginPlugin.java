package id.astastore.astamesh;

import android.app.Dialog;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Login Muse lokal di aplikasi Android: WebView dalam aplikasi membuka
 * muse.ai, plugin membaca cookie sesi lewat CookieManager. Cookie
 * hanya diserahkan ke UI untuk diimpor ke engine — tidak dicatat.
 * Profil WebView Android tidak portabel ke Chromium server, jadi
 * sinkron profil tidak tersedia di Android (UI memakai jendela
 * jarak jauh sebagai cadangan).
 */
@CapacitorPlugin(name = "MuseLogin")
public class MuseLoginPlugin extends Plugin {
    private static final long TIMEOUT_MS = 10 * 60 * 1000;
    private static final long POLL_MS = 1500;

    private Dialog dialog;
    private WebView webView;
    private PluginCall pendingCall;
    private Handler handler;
    private Runnable pollRunnable;
    private long startedAt;

    @PluginMethod
    public void login(PluginCall call) {
        String url = call.getString("url", "https://muse.ai/");
        getActivity().runOnUiThread(() -> openLogin(call, url));
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            finishWithError("Login Muse dibatalkan.");
            call.resolve();
        });
    }

    private void openLogin(PluginCall call, String url) {
        if (pendingCall != null) {
            call.reject("Login Muse sedang berjalan.");
            return;
        }
        pendingCall = call;
        startedAt = System.currentTimeMillis();
        handler = new Handler(Looper.getMainLooper());

        LinearLayout root = new LinearLayout(getContext());
        root.setOrientation(LinearLayout.VERTICAL);

        Button closeButton = new Button(getContext());
        closeButton.setText("Batal");
        closeButton.setOnClickListener(v -> finishWithError("Login Muse dibatalkan."));
        LinearLayout.LayoutParams buttonParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        buttonParams.gravity = Gravity.END;
        root.addView(closeButton, buttonParams);

        webView = new WebView(getContext());
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);
        webView.setWebViewClient(new WebViewClient());
        root.addView(webView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        dialog = new Dialog(getContext(), android.R.style.Theme_Black_NoTitleBar_Fullscreen);
        dialog.setContentView(root);
        dialog.setOnCancelListener(d -> finishWithError("Login Muse dibatalkan."));
        dialog.show();

        webView.loadUrl(url);
        pollRunnable = this::pollCookies;
        handler.postDelayed(pollRunnable, POLL_MS);
    }

    private void pollCookies() {
        if (pendingCall == null) return;
        if (System.currentTimeMillis() - startedAt > TIMEOUT_MS) {
            finishWithError("Login belum selesai dalam 10 menit. Coba lagi.");
            return;
        }
        String cookieHeader = CookieManager.getInstance().getCookie("https://muse.ai");
        JSArray cookies = parseCookies(cookieHeader);
        if (cookies != null) {
            JSObject result = new JSObject();
            result.put("cookies", cookies);
            PluginCall call = pendingCall;
            cleanup();
            call.resolve(result);
            return;
        }
        handler.postDelayed(pollRunnable, POLL_MS);
    }

    /** Parse header cookie menjadi daftar; null bila hatch_sess belum ada. */
    private JSArray parseCookies(String header) {
        if (header == null || header.isEmpty()) return null;
        JSArray cookies = new JSArray();
        boolean hasSession = false;
        for (String part : header.split(";")) {
            String trimmed = part.trim();
            int eq = trimmed.indexOf('=');
            if (eq <= 0) continue;
            String name = trimmed.substring(0, eq).trim();
            String value = trimmed.substring(eq + 1).trim();
            if (name.isEmpty() || value.isEmpty()) continue;
            if (name.equals("hatch_sess")) hasSession = true;
            JSObject cookie = new JSObject();
            cookie.put("name", name);
            cookie.put("value", value);
            cookie.put("domain", "muse.ai");
            cookie.put("path", "/");
            cookie.put("secure", true);
            cookies.put(cookie);
        }
        return hasSession ? cookies : null;
    }

    private void finishWithError(String message) {
        PluginCall call = pendingCall;
        cleanup();
        if (call != null) call.reject(message);
    }

    private void cleanup() {
        pendingCall = null;
        if (handler != null && pollRunnable != null) handler.removeCallbacks(pollRunnable);
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        if (dialog != null) {
            dialog.dismiss();
            dialog = null;
        }
    }
}
