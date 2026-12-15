package id.astastore.astamesh;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;

/** Aturan proxy login Android: aturan tanpa kredensial, fail-closed. */
public class ProxyRulesTest {

    @Test
    public void modeBukanProxyMengembalikanNull() throws Exception {
        assertNull(ProxyRules.parseNativeProxy("{\"mode\":\"direct\",\"proxy\":null}"));
        assertNull(ProxyRules.parseNativeProxy("{\"mode\":\"vpn\",\"proxy\":null}"));
    }

    @Test
    public void aturanProxyTanpaKredensial() throws Exception {
        ProxyRules.ProxyConfigData p = ProxyRules.parseNativeProxy(
            "{\"mode\":\"proxy\",\"proxy\":{\"protocol\":\"http\",\"host\":\"proxy.contoh.id\","
                + "\"port\":8080,\"username\":\"pengguna\",\"password\":\"rahasia-uji\"}}");
        assertEquals("http://proxy.contoh.id:8080", p.rule());
        assertFalse(p.rule().contains("pengguna"));
        assertFalse(p.rule().contains("rahasia-uji"));
        assertTrue(p.hasCredentials());
    }

    @Test
    public void socks5Diterima() throws Exception {
        ProxyRules.ProxyConfigData p = ProxyRules.parseNativeProxy(
            "{\"mode\":\"proxy\",\"proxy\":{\"protocol\":\"socks5\",\"host\":\"10.0.0.9\",\"port\":1080}}");
        assertEquals("socks5://10.0.0.9:1080", p.rule());
        assertFalse(p.hasCredentials());
    }

    @Test
    public void modeProxyTanpaKonfigurasiFailClosed() {
        try {
            ProxyRules.parseNativeProxy("{\"mode\":\"proxy\",\"proxy\":null}");
            fail("seharusnya melempar IllegalStateException");
        } catch (IllegalStateException expected) {
            assertTrue(expected.getMessage().contains("proxy_unreachable"));
        } catch (Exception e) {
            fail("pengecualian salah: " + e);
        }
    }

    @Test
    public void hostAtauPortTidakValidFailClosed() {
        try {
            ProxyRules.parseNativeProxy(
                "{\"mode\":\"proxy\",\"proxy\":{\"protocol\":\"http\",\"host\":\"\",\"port\":0}}");
            fail("seharusnya melempar IllegalStateException");
        } catch (IllegalStateException expected) {
            // ok
        } catch (Exception e) {
            fail("pengecualian salah: " + e);
        }
    }

    @Test
    public void authHanyaUntukHostProxy() throws Exception {
        ProxyRules.ProxyConfigData p = ProxyRules.parseNativeProxy(
            "{\"mode\":\"proxy\",\"proxy\":{\"protocol\":\"http\",\"host\":\"proxy.contoh.id\","
                + "\"port\":8080,\"username\":\"pengguna\",\"password\":\"rahasia-uji\"}}");
        assertTrue(ProxyRules.shouldAnswerAuth(p, "proxy.contoh.id"));
        assertTrue(ProxyRules.shouldAnswerAuth(p, "PROXY.CONTOH.ID"));
        assertFalse(ProxyRules.shouldAnswerAuth(p, "muse.ai"));
        assertFalse(ProxyRules.shouldAnswerAuth(p, null));
        assertFalse(ProxyRules.shouldAnswerAuth(null, "proxy.contoh.id"));
    }
}
