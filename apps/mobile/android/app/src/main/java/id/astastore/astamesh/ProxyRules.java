package id.astastore.astamesh;

import org.json.JSONObject;

/**
 * Aturan murni proxy login Muse Android (diuji unit): membangun aturan
 * ProxyConfig dari respons engine dan memutuskan tantangan auth mana
 * yang dijawab dengan kredensial proxy. Kredensial tidak pernah masuk
 * aturan proxy (host/port saja); auth dijawab terpisah.
 */
final class ProxyRules {
    static final class ProxyConfigData {
        final String protocol;
        final String host;
        final int port;
        final String username;
        final String password;

        ProxyConfigData(String protocol, String host, int port, String username, String password) {
            this.protocol = protocol;
            this.host = host;
            this.port = port;
            this.username = username;
            this.password = password;
        }

        /** Aturan ProxyConfig AndroidX WebKit: skema://host:port. */
        String rule() {
            return protocol + "://" + host + ":" + port;
        }

        boolean hasCredentials() {
            return username != null && !username.isEmpty();
        }
    }

    private ProxyRules() {}

    /**
     * Parse respons GET /api/muse-accounts/:id/proxy-for-native.
     * Mengembalikan null untuk mode bukan proxy; melempar
     * IllegalStateException bila mode proxy tetapi konfigurasi kosong
     * (fail-closed: login tidak dibuka tanpa proxy).
     */
    static ProxyConfigData parseNativeProxy(String body) throws Exception {
        JSONObject json = new JSONObject(body);
        String mode = json.optString("mode", "");
        if (!"proxy".equals(mode)) return null;
        JSONObject proxy = json.optJSONObject("proxy");
        if (proxy == null) {
            throw new IllegalStateException(
                "Proxy akun belum terkonfigurasi (proxy_unreachable). Atur profil proxy di halaman Agent.");
        }
        String protocol = proxy.optString("protocol", "http");
        if (!"http".equals(protocol) && !"socks5".equals(protocol)) {
            throw new IllegalStateException("Protokol proxy tidak didukung.");
        }
        String host = proxy.optString("host", "");
        int port = proxy.optInt("port", 0);
        if (host.isEmpty() || port < 1 || port > 65535) {
            throw new IllegalStateException("Proxy akun tidak valid (proxy_unreachable).");
        }
        return new ProxyConfigData(
            protocol, host, port,
            proxy.optString("username", ""),
            proxy.optString("password", ""));
    }

    /**
     * Tantangan auth hanya dijawab bila host tantangan adalah host
     * proxy itu sendiri — kredensial proxy tidak pernah diberikan ke
     * server tujuan.
     */
    static boolean shouldAnswerAuth(ProxyConfigData proxy, String challengeHost) {
        return proxy != null && proxy.hasCredentials()
            && challengeHost != null && challengeHost.equalsIgnoreCase(proxy.host);
    }
}
