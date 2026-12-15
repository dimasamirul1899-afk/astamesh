package id.astastore.astamesh;

import android.app.Dialog;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.HttpAuthHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;

import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executor;

/**
 * Login Muse lokal di aplikasi Android: WebView dalam aplikasi membuka
 * muse.ai, plugin membaca cookie sesi lewat CookieManager. Cookie
 * hanya diserahkan ke UI untuk diimpor ke engine — tidak dicatat.
 * Profil WebView Android tidak portabel ke Chromium server, jadi
 * sinkron profil tidak tersedia di Android (UI memakai jendela
 * jarak jauh sebagai cadangan).
 *
 * Proxy: bila UI menyerahkan engineUrl + token + accountId, plugin
 * mengambil konfigurasi proxy akun dari engine (proxy-for-native)
 * sebelum WebView dibuka dan menerapkannya lewat ProxyController
 * (host/port saja; kredensial dijawab pada tantangan auth HTTP).
 * Fail-closed: mode proxy yang tidak bisa diterapkan membatalkan
 * login dengan pesan terbaca — tidak pernah diam-diam direct.
 * Auth SOCKS5 tidak dijamin WebView (onReceivedHttpAuthRequest hanya
 * untuk HTTP); jendela jarak jauh selalu memakai proxy server.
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
    private ProxyRules.ProxyConfigData activeProxy;
    private boolean proxyApplied;

    private final Executor mainExecutor = runnable ->
        new Handler(Looper.getMainLooper()).post(runnable);

    @PluginMethod
    public void login(PluginCall call) {
        String url = call.getString("url", "https://muse.ai/");
        String accountId = call.getString("accountId", "");
        String engineUrl = call.getString("engineUrl", "");
        String token = call.getString("token", "");
        if (accountId.isEmpty() || engineUrl.isEmpty() || token.isEmpty()) {
            // Panggilan lama tanpa serah-terima engine: buka langsung.
            getActivity().runOnUiThread(() -> openLogin(call, url, null));
            return;
        }
        // Ambil konfigurasi proxy dulu (latar), baru buka WebView.
        new Thread(() -> {
            try {
                ProxyRules.ProxyConfigData proxy = fetchProxy(engineUrl, token, accountId);
                getActivity().runOnUiThread(() -> openLogin(call, url, proxy));
            } catch (Exception e) {
                String msg = e.getMessage() != null ? e.getMessage() : "Gagal mengambil konfigurasi proxy dari engine.";
                getActivity().runOnUiThread(() -> call.reject(msg));
            }
        }).start();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            finishWithError("Login Muse dibatalkan.");
            call.resolve();
        });
    }

    /** GET proxy-for-native dari engine milik pengguna sendiri. */
    private ProxyRules.ProxyConfigData fetchProxy(String engineUrl, String token, String accountId) throws Exception {
        String base = engineUrl.endsWith("/") ? engineUrl.substring(0, engineUrl.length() - 1) : engineUrl;
        URL url = new URL(base + "/api/muse-accounts/" + Uri.encode(accountId) + "/proxy-for-native");
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setConnectTimeout(10_000);
        conn.setReadTimeout(10_000);
        conn.setRequestProperty("Authorization", "Bearer " + token);
        int status = conn.getResponseCode();
        StringBuilder body = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                status >= 200 && status < 300 ? conn.getInputStream() : conn.getErrorStream(),
                StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) body.append(line);
        } finally {
            conn.disconnect();
        }
        if (status < 200 || status >= 300) {
            throw new IllegalStateException(
                "Engine menolak permintaan konfigurasi proxy (HTTP " + status + "). Coba lagi atau pakai jendela jarak jauh.");
        }
        return ProxyRules.parseNativeProxy(body.toString());
    }

    private void openLogin(PluginCall call, String url, ProxyRules.ProxyConfigData proxy) {
        if (pendingCall != null) {
            call.reject("Login Muse sedang berjalan.");
            return;
        }
        if (proxy != null) {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE)) {
                call.reject("WebView perangkat ini tidak mendukung proxy (proxy_unreachable). Pakai jendela jarak jauh untuk login lewat proxy.");
                return;
            }
            ProxyConfig config = new ProxyConfig.Builder().addProxyRule(proxy.rule()).build();
            ProxyController.getInstance().setProxyOverride(config, mainExecutor, () -> {
                proxyApplied = true;
                activeProxy = proxy;
                showLogin(call, url);
            });
            return;
        }
        showLogin(call, url);
    }

    private void showLogin(PluginCall call, String url) {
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
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler authHandler, String host, String realm) {
                // Kredensial proxy hanya untuk host proxy itu sendiri.
                if (ProxyRules.shouldAnswerAuth(activeProxy, host)) {
                    authHandler.proceed(activeProxy.username, activeProxy.password);
                } else {
                    super.onReceivedHttpAuthRequest(view, authHandler, host, realm);
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && activeProxy != null) {
                    finishWithError("Gagal memuat muse.ai lewat proxy (proxy_unreachable). Periksa profil proxy atau pakai jendela jarak jauh.");
                }
            }
        });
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
        activeProxy = null;
        if (proxyApplied) {
            proxyApplied = false;
            ProxyController.getInstance().clearProxyOverride(mainExecutor, () -> {});
        }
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
